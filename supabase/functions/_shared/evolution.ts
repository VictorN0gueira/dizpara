// Cliente HTTP compartilhado para a Evolution API — nasce do caminho de
// mensagens interativas (Fase 2 do plano de "Mensagens Interativas do
// WhatsApp"), NÃO de um refactor dos 21 fetch() crus que já existem em 11
// Edge Functions (send-whatsapp, trigger-processor, flow-processor,
// connect-whatsapp, check-whatsapp-status, manage-whatsapp-instance,
// validate-whatsapp-numbers, fetch-whatsapp-groups,
// fetch-whatsapp-group-invite, whatsapp-webhook, admin-actions).
//
// Nenhum desses call-sites foi tocado por este arquivo. A migração deles é
// posterior e feita um por vez, em ondas de risco crescente — unificar tudo
// de uma vez seria arriscado: send-whatsapp resolve URL/key só via env global
// (nunca chama get_evolution_key), enquanto trigger-processor e
// flow-processor resolvem por instância + Vault. Escolher uma estratégia
// única quebraria um dos dois grupos de campanhas em produção.
//
// Contrato inegociável do evoFetch: em erro HTTP, `rawError` é o corpo de
// resposta CRU (`await res.text()`), verbatim, sem prefixo de status.
// `_shared/send-errors.ts` classifica erros em cima dessa string exata, e a
// classificação decide se a mensagem é reenviada automaticamente
// (`_shared/retry-policy.ts`) — mudar o formato aqui muda esse comportamento
// em produção sem ninguém perceber.

import { classifyWebhookHost, type DnsResolver, isBlockedWebhookHost } from './api/url-guard.ts'

export const DEFAULT_EVO_URL = 'https://api-evolution-api.d1bqam.easypanel.host'

export function getEvoEnvUrl(): string {
  return (Deno.env.get('EVOLUTION_API_URL') ?? DEFAULT_EVO_URL).replace(/\/$/, '')
}

export function getEvoEnvKey(): string {
  return Deno.env.get('EVOLUTION_API_KEY') ?? ''
}

/**
 * Garante que `url` aponta pro mesmo host de `allowedHostname`. Substitui as 5
 * cópias idênticas de `validateEvoUrl` espalhadas pelo projeto
 * (check-whatsapp-status, manage-whatsapp-instance, fetch-whatsapp-groups,
 * fetch-whatsapp-group-invite, validate-whatsapp-numbers) — diffadas nesta
 * sessão e confirmadas byte-a-byte idênticas na lógica (só o texto do erro
 * divergia entre "Host não autorizado" e "Host evolution não autorizado").
 * Parametrizada (não lê `Deno.env` internamente) pra ser pura e testável —
 * o chamador passa o hostname já resolvido do seu próprio ambiente.
 * `allowedHostname` vazio desativa o check (mesma semântica das 5 cópias).
 */
export function assertEvoHost(url: string, allowedHostname: string): string {
  const parsed = new URL(url)
  if (allowedHostname && parsed.hostname !== allowedHostname) {
    throw new Error(`Host não autorizado: ${parsed.hostname}`)
  }
  return url.replace(/\/$/, '')
}

/**
 * SSRF guard para URLs arbitrárias que a própria Evolution vai baixar por
 * conta própria (mídia de campanha, `imageUrl` de card de carrossel etc.) —
 * diferente de `assertEvoHost`, que valida o host da Evolution em si. Baseado
 * no guard inline em `send-whatsapp/index.ts` (~:705-726), com uma correção:
 * `URL.hostname` bracketa endereços IPv6 (`new URL('http://[::1]/').hostname
 * === '[::1]'`, não `'::1'`), então os testes de `::1`/`fe80:`/`fc00:`/`::ffff:`
 * do original NUNCA batiam — bug pré-existente e latente, achado ao escrever o
 * teste desta função. Removidos os colchetes antes de comparar; a versão
 * original em send-whatsapp fica intocada até a migração da Onda D.
 *
 * A regra literal agora é a MESMA do cadastro de webhooks (`isBlockedWebhookHost`,
 * url-guard.ts). O regex por prefixo que existia aqui deixava passar nome de
 * serviço da stack (`kong`, `meta`), `[::]`, 100.64/10, 169.254.x fora do
 * endereço de metadados, 198.18/15 e `0.x`, e recusava `10.empresa.com.br`.
 * Esta versão NÃO resolve DNS: um nome COM ponto que resolve para IP interno só
 * é pego por `isPublicHttpUrlResolved` (abaixo), que deve ser preferida quando
 * este processo é quem faz o `fetch`.
 */
export function isPublicHttpUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && !isBlockedWebhookHost(u.hostname)
  } catch {
    return false
  }
}

/**
 * Fase 4a da mega-auditoria (ALTO, estrutural): isPublicHttpUrl (acima) só
 * olha o hostname LITERAL — cego a um domínio que RESOLVE para IP interno.
 * Resolve o hostname pros IPs reais (Deno.resolveDns já funciona neste
 * runtime self-hosted, confirmado em test-smtp) e exige que TODOS sejam
 * públicos. Falha de resolução = bloqueado (fail-closed): se o DNS não
 * resolve, o fetch real falharia de qualquer forma.
 *
 * A regra é a MESMA que o cadastro aplica (classifyWebhookHost, url-guard.ts):
 * o regex por prefixo de hostname que existia aqui recusava `10.empresa.com.br`
 * (domínio legítimo) e deixava passar 100.64/10, 169.254.x fora do endereço de
 * metadados, 198.18/15, `::` e `0.x`, então a API/MCP criava automação que
 * nascia morta e o despacho era mais fraco que o cadastro. O protocolo
 * (http/https) continua conferido aqui porque o classificador não o confere.
 *
 * Chamar IMEDIATAMENTE antes do fetch real (não só no cadastro). Isso reduz a
 * janela de DNS rebinding mas NÃO a elimina: o fetch resolve o nome de novo, e
 * um DNS que alterna entre a checagem e a conexão ainda pode passar.
 *
 * `resolve` é injetável para teste (sem ele, a consulta DNS é de verdade).
 */
export async function isPublicHttpUrlResolved(url: string, resolve?: DnsResolver): Promise<boolean> {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return false
  }
  if (protocol !== 'http:' && protocol !== 'https:') return false
  return (await classifyWebhookHost(url, resolve)) === 'public'
}

export interface EvoTarget {
  baseUrl: string
  apiKey: string
  /** Nome da instância na Evolution — o chamador embute no `path` de `evoFetch`;
   * fica aqui só como referência/log, não é usado pra montar URL automaticamente
   * (os endpoints da Evolution não são uniformes o bastante pra isso). */
  instanceName: string
}

export type EvoResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; rawError: string }

export interface EvoFetchOptions {
  method?: string
  timeoutMs?: number
  /** Injetável pra teste — sem isso não dá pra testar evoFetch sem rede real. */
  fetchImpl?: typeof fetch
}

/**
 * Transporte HTTP genérico pra Evolution API. Nunca lança em erro HTTP — só
 * em erro de programação antes do fetch (ex.: URL inválida via
 * `new URL()` dentro do próprio `fetch`, que rejeita a Promise e cai no catch
 * normalmente). `status: 0` sinaliza que o `fetch` nem completou (timeout,
 * rede); `rawError` é sempre o texto cru da resposta OU a mensagem do erro
 * lançado, nunca prefixado — ver contrato no topo do arquivo.
 *
 * `path` é o caminho completo já com a instância embutida pelo chamador (ex.:
 * `/message/sendButtons/minhaInstancia`), do mesmo jeito que os 21 call-sites
 * hoje montam a URL na mão — sem gerar o path automaticamente, porque os
 * endpoints da Evolution não seguem um padrão uniforme (alguns têm querystring,
 * alguns são GET, a posição do nome da instância varia).
 */
export async function evoFetch<T = unknown>(
  target: Pick<EvoTarget, 'baseUrl' | 'apiKey'>,
  path: string,
  body: unknown,
  opts: EvoFetchOptions = {},
): Promise<EvoResult<T>> {
  const doFetch = opts.fetchImpl ?? fetch
  const url = `${target.baseUrl}${path.startsWith('/') ? path : `/${path}`}`
  try {
    const res = await doFetch(url, {
      method: opts.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', apikey: target.apiKey },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    })
    if (!res.ok) {
      const rawError = await res.text()
      return { ok: false, status: res.status, rawError }
    }
    const data = (await res.json()) as T
    return { ok: true, status: res.status, data }
  } catch (err) {
    const rawError = err instanceof Error ? err.message : String(err)
    return { ok: false, status: 0, rawError }
  }
}

/**
 * Extrai o valor de um EvoResult de sucesso, ou lança com o `rawError`
 * verbatim — mesmo formato de `new Error(await res.text())` já usado hoje em
 * send-whatsapp, pra `_shared/send-errors.ts` continuar classificando sem
 * mudança de comportamento.
 */
export function unwrapEvo<T>(result: EvoResult<T>): T {
  if (result.ok) return result.data
  throw new Error(result.rawError)
}

/**
 * Extrai o id da mensagem (pra correlacionar com o recibo de entrega/leitura
 * via MESSAGES_UPDATE, Fase 2 do plano Anti-ban v3) do corpo de resposta de
 * um envio bem-sucedido (`/message/sendText`, `/message/sendMedia`, etc).
 *
 * Aceita duas formas confirmadas lendo o main.js REAL do container Evolution
 * 2.4.0-rc2 em produção (2026-07-30) — não é suposição:
 *   - `key.id` — formato nativo do objeto WAMessage do Baileys, usado no
 *     retorno direto do controller de envio.
 *   - `keyId` — formato achatado que a Evolution usa especificamente pro
 *     payload do webhook `messages.update` (ver extract.ts).
 * Nunca lança — retorna null se nenhuma das duas formas casar, o que só
 * significa que o rastreamento de entrega fica sem dado pra esta mensagem
 * específica (degradação segura, nunca quebra o envio).
 */
export function extractWaMessageId(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  const key = d.key as Record<string, unknown> | undefined
  const id = key?.id ?? d.keyId ?? d.messageId
  return typeof id === 'string' ? id : null
}
