// Webhook de entrada da API oficial do WhatsApp (Meta Cloud API). Espelha o
// contrato observável de whatsapp-webhook/index.ts (canal Evolution) --
// mesmas linhas em whatsapp_messages, mesmas 3 camadas de opt-out, mesmas
// chamadas ao trigger-processor -- mas o payload/autenticação são
// completamente diferentes (ver extract-meta.ts e _shared/whatsapp/verify-signature.ts).
//
// Autenticação em 2 mecanismos:
//   GET  -- handshake de configuração do webhook no painel da Meta
//           (hub.mode/hub.verify_token/hub.challenge)
//   POST -- toda entrega real de evento, assinada com HMAC-SHA256
//           (X-Hub-Signature-256), corpo inteiro, com o App Secret.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { verifyMetaSignature, timingSafeEqual } from '../_shared/whatsapp/verify-signature.ts'
import { logError } from '../_shared/log-error.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const META_APP_SECRET = Deno.env.get('META_APP_SECRET')
const META_WEBHOOK_VERIFY_TOKEN = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')

// Corpo acima disso é rejeitado ANTES de qualquer processamento -- defesa
// contra amplificação de custo/DoS num endpoint público sem autenticação
// prévia. Achado real da revisão de segurança da Task 6 (Bloco A): um guard
// baseado só no header Content-Length (o padrão originalmente copiado de
// whatsapp-webhook/index.ts:59-62) é contornável via Transfer-Encoding:
// chunked -- mesma classe de bug já encontrada e corrigida 2x neste projeto
// (collect-leads/index.ts, submit-capture-form/index.ts). Por isso o corpo é
// lido em stream contando bytes reais (readBodyLimited abaixo), nunca
// confiando no header declarado pelo cliente.
const MAX_BODY_BYTES = 256_000

// Teto de eventos processados por requisição -- achado real da revisão de
// segurança da Task 6: mesmo dentro de MAX_BODY_BYTES, um payload com muitos
// `changes[]` pequenos gera 1 SELECT + 1 RPC por item, sem limite, num loop
// sequencial. Generoso o bastante pra qualquer lote real que a Meta envia
// (raramente mais de uma dezena de eventos por entrega), mas fecha a
// amplificação antes que a Task 7 torne cada iteração muito mais cara
// (grava em banco, pode chamar Whisper/OpenAI).
const MAX_CHANGES_PER_REQUEST = 200

// Lê o corpo em stream, contando bytes reais, e aborta assim que ultrapassa
// maxBytes -- nunca confia no header Content-Length (ver comentário de
// MAX_BODY_BYTES acima). Mesmo padrão já usado em collect-leads/index.ts e
// submit-capture-form/index.ts.
async function readBodyLimited(req: Request, maxBytes: number): Promise<string> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PAYLOAD_TOO_LARGE')
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

// Shape estável da Meta Cloud API pra qualquer tipo de evento de webhook --
// `field` diz qual sub-shape `value` tem (messages, statuses, account_update,
// message_template_status_update). Ver tabela completa na Task 7.
interface MetaWebhookValue {
  messaging_product?: string
  metadata?: { display_phone_number?: string; phone_number_id?: string }
  contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>
  messages?: unknown[]
  statuses?: unknown[]
  [key: string]: unknown
}
interface MetaWebhookChange {
  value: MetaWebhookValue
  field: string
}
interface MetaWebhookEntry {
  id: string
  changes?: MetaWebhookChange[]
}

// deno-lint-ignore no-explicit-any
async function routeChange(supabase: any, instanceId: string, orgId: string, phoneNumberId: string, change: MetaWebhookChange): Promise<void> {
  // Implementado na Task 7 (messages/statuses) e Task 11 (account_update/template).
  console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (roteamento pendente)`)
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS })
  }

  // ─── GET: handshake de verificação do webhook (configurado 1x no painel da Meta) ───
  if (req.method === 'GET') {
    const url = new URL(req.url)
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token') ?? ''
    const challenge = url.searchParams.get('hub.challenge') ?? ''

    if (!META_WEBHOOK_VERIFY_TOKEN) {
      console.error('[meta-whatsapp-webhook] META_WEBHOOK_VERIFY_TOKEN não configurado')
      return new Response('Server misconfigured', { status: 500 })
    }
    // timingSafeEqual por consistência com o resto do bloco -- achado da
    // revisão de segurança da Task 5: o raio de explosão real aqui é quase
    // nulo (o verify_token só completa o handshake de configuração no
    // painel da Meta, não assina eventos de produção -- quem faz isso é o
    // META_APP_SECRET, já comparado em tempo constante), mas não custa nada
    // manter o mesmo padrão em toda comparação de segredo deste arquivo.
    if (mode === 'subscribe' && timingSafeEqual(token, META_WEBHOOK_VERIFY_TOKEN)) {
      return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    }
    // Token errado ou mode diferente -- nunca revelar o motivo específico.
    return new Response('Forbidden', { status: 403 })
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }

  if (!META_APP_SECRET) {
    console.error('[meta-whatsapp-webhook] META_APP_SECRET não configurado')
    return new Response('Server misconfigured', { status: 500 })
  }

  // ─── Guard de tamanho ANTES de qualquer outra coisa (lido em stream, ver
  // comentário de MAX_BODY_BYTES acima) -- a assinatura é sobre os bytes
  // exatos recebidos, nunca sobre um JSON re-serializado (reordenar chaves
  // invalida o HMAC).
  let rawBody: string
  try {
    rawBody = await readBodyLimited(req, MAX_BODY_BYTES)
  } catch {
    return new Response('Payload too large', { status: 413 })
  }
  const signatureHeader = req.headers.get('x-hub-signature-256')
  const isValid = await verifyMetaSignature(rawBody, signatureHeader, META_APP_SECRET)
  if (!isValid) {
    // Mesma decisão do webhook Evolution (index.ts:107-126): nunca revelar
    // que a assinatura estava errada -- responde 200 "silencioso" igual ao
    // caso de instância não encontrada, pra não dar sinal a quem só está
    // testando a URL.
    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return new Response(JSON.stringify({ error: 'invalid JSON' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const entries = (payload as { entry?: MetaWebhookEntry[] }).entry ?? []

    // Memoização por requisição -- evita SELECT/RPC repetidos pro mesmo
    // phone_number_id quando o payload traz vários `changes[]` do mesmo
    // número (ex.: uma mensagem + um status na mesma entrega). Achado da
    // revisão de segurança da Task 6, junto com o teto abaixo.
    const instanceCache = new Map<string, { id: string; org_id: string } | null>()
    const rateLimitedInstanceIds = new Set<string>()
    let processedCount = 0

    outer: for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        if (processedCount >= MAX_CHANGES_PER_REQUEST) {
          console.warn(`[meta-whatsapp-webhook] payload excede ${MAX_CHANGES_PER_REQUEST} changes -- restante ignorado nesta requisição`)
          break outer
        }
        processedCount++

        const value = change.value
        const phoneNumberId = value?.metadata?.phone_number_id
        if (!phoneNumberId) continue // account_update e outros campos não têm metadata.phone_number_id -- tratado na Task 11

        let instance = instanceCache.get(phoneNumberId)
        if (instance === undefined) {
          const { data } = await supabase
            .from('whatsapp_instances')
            .select('id, org_id, phone_number_id')
            .eq('phone_number_id', phoneNumberId)
            .eq('provider', 'meta_official')
            .maybeSingle()
          instance = data
          instanceCache.set(phoneNumberId, instance)
        }

        // Instância não encontrada -- nunca revelar isso na resposta (mesmo
        // padrão do webhook Evolution: silencioso, sem indicar existência).
        if (!instance) continue

        // Já rate-limitada nesta mesma requisição -- pula sem chamar a RPC
        // de novo (o resultado não muda dentro da mesma janela de tempo).
        if (rateLimitedInstanceIds.has(instance.id)) continue

        // Rate limit por instância -- reusa check_webhook_rate_limit, mesma
        // RPC do webhook Evolution, bucket próprio pra não competir com
        // Evolution numa instalação híbrida (não deveria colidir de qualquer
        // forma, já que instance_id é diferente, mas o nome do bucket deixa
        // explícito qual canal gerou o tráfego em métricas futuras).
        const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
          p_instance_id: instance.id, p_kind: 'meta_message', p_limit: 120,
        })
        if (rateErr) {
          console.error('[meta-whatsapp-webhook] check_webhook_rate_limit falhou:', rateErr.message)
          return new Response(JSON.stringify({ error: 'rate limit check failed' }), { status: 503, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        if (rateOk === false) {
          rateLimitedInstanceIds.add(instance.id)
          continue // não processa este change, mas responde 200 no final (não aciona retry da Meta)
        }

        await routeChange(supabase, instance.id, instance.org_id, phoneNumberId, change)
      }
    }

    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (err) {
    await reportToSentry(err, { functionName: 'meta-whatsapp-webhook' })
    await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: err })
    return new Response(JSON.stringify({ error: 'internal error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
})
