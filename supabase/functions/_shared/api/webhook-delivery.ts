// Entrega de UM webhook de saída: assinatura HMAC, guard de SSRF, POST sem
// seguir redirect e classificação do resultado. Sem I/O próprio além do fetch/DNS
// injetáveis -- o loop de claim/registro vive em api-webhook-dispatcher/index.ts.
//
// FORMATO (documentado em docs/api/webhooks.md):
//   POST <url do cliente>
//   Content-Type: application/json
//   User-Agent: DizPara-Webhooks/1.0
//   X-DizPara-Event: lead.created
//   X-DizPara-Delivery: <uuid da entrega -- muda a cada tentativa de REENVIO manual, não nos retries>
//   X-DizPara-Signature: t=<unix segundos>,v1=<hex(HMAC-SHA256(segredo, `${t}.${corpo}`))>
//
// O receptor DEVE conferir a assinatura sobre o corpo BRUTO e recusar `t` muito
// antigo (ex.: > 5 min) -- o timestamp dentro da assinatura é o que impede
// replay de uma captura antiga.

import { classifyWebhookHost, isBlockedWebhookUrl } from './url-guard.ts'

export interface ClaimedDelivery {
  delivery_id: string
  endpoint_id: string
  org_id: string
  event_type: string
  payload: unknown
  attempts: number
  url: string
  /** Segredo HMAC decifrado do Vault (null = secret ausente -- corrupção). */
  secret: string | null
}

export interface DeliveryOutcome {
  success: boolean
  responseCode: number | null
  snippet: string | null
  error: string | null
  /** Falha que repetir não resolve (esgota na hora): URL privada, redirect, segredo ausente. */
  permanent: boolean
}

export interface DeliverDeps {
  fetchImpl?: typeof fetch
  /** true = o host resolve só para IP público (padrão: classifyWebhookHost, a MESMA regra do cadastro). */
  isResolvedPublic?: (url: string) => Promise<boolean>
  nowSeconds?: () => number
  timeoutMs?: number
}

export const DELIVERY_TIMEOUT_MS = 10_000
const SNIPPET_MAX = 1000
const ERROR_MAX = 300
// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** HMAC-SHA256 (hex) de `${timestamp}.${rawBody}` com o segredo do endpoint. */
export async function signPayload(secret: string, timestamp: number, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`))
  return toHex(sig)
}

export function signatureHeader(timestamp: number, hexSignature: string): string {
  return `t=${timestamp},v1=${hexSignature}`
}

/** NUL e controles derrubam INSERT em coluna text -- o texto vem de um servidor que NÃO controlamos. */
function clean(text: string, max: number): string {
  const cut = text.replace(CONTROL_CHARS, ' ').slice(0, max)
  // `.slice` por unidades UTF-16 pode partir um emoji ao meio: sobra um substituto ALTO solto no fim, que o Postgres recusa
  // (22P05) e derruba o registro do resultado -- a entrega ficaria em `delivering` e seria repostada ao cliente (revisão 2026-10-03).
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

async function readSnippet(res: Response): Promise<string> {
  try {
    const reader = res.body?.getReader()
    if (!reader) return ''
    const decoder = new TextDecoder()
    let text = ''
    while (text.length < SNIPPET_MAX) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    await reader.cancel().catch(() => {})
    return clean(text, SNIPPET_MAX)
  } catch {
    return ''
  }
}

function failure(error: string, extra: Partial<DeliveryOutcome> = {}): DeliveryOutcome {
  return { success: false, responseCode: null, snippet: null, error: clean(error, ERROR_MAX), permanent: false, ...extra }
}

export async function deliverOne(d: ClaimedDelivery, deps: DeliverDeps = {}): Promise<DeliveryOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const isResolvedPublic = deps.isResolvedPublic ?? (async (url: string) => (await classifyWebhookHost(url)) === 'public')
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000))

  if (!d.secret) {
    return failure('Segredo de assinatura indisponível para este endpoint.', { permanent: true })
  }

  // O endpoint só aceita https (CHECK + RPC), mas o dado poderia ter sido
  // alterado por fora -- a defesa é refeita AQUI, a cada entrega.
  // Dois guards: o de evolution.ts (compartilhado, injetável) e o url-guard.ts,
  // com CIDR completo (CGNAT, link-local inteiro, multicast, ULA, 6to4, nomes internos).
  // (O guard de PREFIXO de evolution.ts foi retirado daqui: aplicado ao hostname inteiro, dava falha permanente em
  // domínios legítimos como 10.empresa.com.br; o IP RESOLVIDO é conferido abaixo com o mesmo CIDR completo.)
  if (!d.url.toLowerCase().startsWith('https://') || isBlockedWebhookUrl(d.url)) {
    return failure('URL do endpoint aponta para um endereço não público ou não-https; entrega bloqueada.', { permanent: true })
  }
  // DNS: resolve e confere cada IP imediatamente antes do fetch (rebinding). Falha
  // de resolução pode ser transitória do lado do cliente -- não é permanente.
  if (!(await isResolvedPublic(d.url))) {
    return failure('O host do endpoint não resolve para um endereço IP público no momento.')
  }

  const rawBody = JSON.stringify(d.payload)
  const timestamp = nowSeconds()
  const signature = await signPayload(d.secret, timestamp, rawBody)
  const eventType = clean(d.event_type, 64)

  try {
    const res = await fetchImpl(d.url, {
      method: 'POST',
      // redirect manual: seguir 30x poderia levar a um host interno que o guard
      // acima nunca validou (SSRF por redirect).
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'DizPara-Webhooks/1.0',
        'X-DizPara-Event': eventType,
        'X-DizPara-Delivery': d.delivery_id,
        'X-DizPara-Signature': signatureHeader(timestamp, signature),
      },
      body: rawBody,
      signal: AbortSignal.timeout(deps.timeoutMs ?? DELIVERY_TIMEOUT_MS),
    })

    const snippet = await readSnippet(res)
    if (res.status >= 200 && res.status < 300) {
      return { success: true, responseCode: res.status, snippet, error: null, permanent: false }
    }
    if (res.status >= 300 && res.status < 400) {
      return failure(`O endpoint respondeu com redirecionamento (HTTP ${res.status}); redirecionamentos não são seguidos. Informe a URL final.`, {
        responseCode: res.status, snippet, permanent: true,
      })
    }
    return failure(`O endpoint respondeu HTTP ${res.status}.`, { responseCode: res.status, snippet })
  } catch (e) {
    const name = e instanceof DOMException ? e.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      return failure(`O endpoint não respondeu em ${Math.round((deps.timeoutMs ?? DELIVERY_TIMEOUT_MS) / 1000)}s.`)
    }
    return failure(connectionFailureMessage(e))
  }
}

/**
 * Mensagem por CATEGORIA, nunca o texto cru do erro: ele pode trazer IP/porta
 * internos (ex.: "Connection refused 10.0.0.5:5432") e o cliente lê isso em
 * GET /webhooks/endpoints/:id/deliveries -- um oráculo de port-scan. As
 * categorias úteis pra quem depura (certificado, DNS, recusa) continuam.
 */
function connectionFailureMessage(e: unknown): string {
  const raw = (e instanceof Error ? e.message : '').toLowerCase()
  if (/certificate|\btls\b|\bssl\b|handshake/.test(raw)) {
    return 'Falha de conexão: o certificado HTTPS do endpoint é inválido, expirado ou não confiável.'
  }
  if (/dns|lookup|getaddrinfo|name or service not known|no such host/.test(raw)) {
    return 'Falha de conexão: não foi possível resolver o endereço (DNS) do endpoint.'
  }
  if (/refused|unreachable|no route/.test(raw)) {
    return 'Falha de conexão: o endpoint recusou ou não está acessível pela internet.'
  }
  return 'Falha de conexão com o endpoint.'
}
