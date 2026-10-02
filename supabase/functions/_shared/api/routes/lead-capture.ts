// POST /v1/leads/search -- busca de leads no Google Maps pela API.
//
// PARIDADE COM A UI (princípio inegociável do dono: "buscar leads via API deve
// constar como gasto"): a tela de Busca (LeadSearchModal) chama a Edge Function
// `collect-leads`; esta rota chama a MESMA função, em modo interno. Nenhuma
// regra de cota é reimplementada aqui -- tudo vem de lá:
//   - base cheia (leads_storage_cap): 402 antes de reservar cota ou chamar o Google;
//   - cota mensal: `reserve_leads` (atômica, FOR UPDATE, plano primeiro e extras
//     depois) debita ANTES da busca; ao final `release_leads` devolve só o que
//     não foi usado. Duplicados contam como gasto (a consulta ao Google foi feita);
//   - ledger `lead_reservations` + cron `dizpara-reclaim-lead-reservations`
//     (a cada 5 min) devolvem a reserva INTEIRA de qualquer execução que morra
//     sem se assentar, depois de 15 min;
//   - o trigger `_trg_enforce_and_count_leads_insert` recusa (sem erro) a linha
//     que não cabe na base, e aquela linha não consome cota;
//   - `lead_created` (automações do cliente) é disparado pela PRÓPRIA collect-leads
//     para cada lead novo, inclusive em modo interno -- por isso esta rota NÃO
//     chama fireAutomationEvent (duplicaria o disparo). O webhook de saída
//     `lead.created` sai do trigger de banco (migration 572), que também vale
//     para o INSERT feito pela collect-leads.
//
// Colunas/campos que NÃO saem na resposta: api_calls_used, cache_hits,
// queries_tried e auto_expanded (telemetria interna do custo no Google/cache) e
// qualquer dado do lead além do id (use GET /leads/:id).

import { accepted, isUuid, ok } from '../http.ts'
import { s } from '../validate.ts'
import { type ApiContext, type ApiError, type ApiResult, defineRoute, errors, type RouteDef } from '../types.ts'

// Limite de tempo da chamada à collect-leads. A parede real é o roteador de Edge
// Functions deste servidor (volumes/functions/main/index.ts): `workerTimeoutMs =
// 60 s` de relógio POR REQUISIÇÃO -- o worker do api-v1 é morto aos 60 s, e o
// cliente receberia uma resposta do runtime (sem o nosso JSON), deixando a
// Idempotency-Key em andamento (medido no servidor em 2026-10-02; não são os ~150 s
// que o Supabase Cloud daria). 48 s deixa ~12 s pro resto do pipeline do gateway
// (token, assinatura, rate limit, idempotência, auditoria) e garante que a
// resposta 202 "processing" (ver o handler) ainda seja a que chega ao cliente.
// A própria collect-leads também roda sob o mesmo teto de 60 s por worker.
export const COLLECT_LEADS_TIMEOUT_MS = 48_000

// Mesmo teto da UI (zod: max(500)) e do reserve_leads (p_amount <= 500).
const MAX_RESULTS_CEILING = 500
// Mesmo default da collect-leads quando maxResults não vem; enviado explícito
// pra o `requested` do log de auditoria refletir o que de fato foi pedido.
const DEFAULT_MAX_RESULTS = 20
// Nunca passa de maxResults (<= 500); o corte é só defesa contra resposta anômala.
const MAX_RETURNED_LEAD_IDS = MAX_RESULTS_CEILING

// query/location aceitam a mesma lista separada por vírgula da UI ("Dentista,
// Academia" x "Recife, Olinda") -- a collect-leads limita a 10 de cada lado e a
// 30 consultas ao Google por busca. Mínimo de 2 caracteres e location
// obrigatória, igual ao formulário da UI.
const searchSchema = s.object({
  query: s.string({ min: 2, max: 500 }),
  location: s.string({ min: 2, max: 500 }),
  max_results: s.integer({ min: 1, max: MAX_RESULTS_CEILING }).optional(),
})

const STORAGE_MESSAGE =
  'A base de leads está no limite do plano. Libere espaço (exclua leads) ou faça upgrade antes de buscar novos leads.'
const QUOTA_MESSAGE =
  'A cota mensal de captura de leads do plano acabou. Compre um pacote extra ou aguarde a renovação do ciclo.'
const TIMEOUT_MESSAGE =
  'A busca está demorando mais que o limite de espera desta chamada e continua em segundo plano. ' +
  'Não repita o pedido: confira os leads (GET /leads) e a cota restante (GET /me) em alguns minutos -- ' +
  'repetir a mesma busca consome cota de novo, pois resultados duplicados também contam. ' +
  'A cota reservada e não usada é devolvida automaticamente (em até cerca de 15 minutos no pior caso). ' +
  'Para buscas grandes, prefira vários pedidos com max_results menor.'
const UNCONFIRMED_MESSAGE =
  'Não conseguimos confirmar o resultado desta busca (a conexão foi interrompida), mas a cota pode já ter sido usada. ' +
  'Não repita o pedido: confira os leads (GET /leads) e a cota restante (GET /me) em alguns minutos -- ' +
  'repetir a mesma busca consome cota de novo. A cota reservada e não usada é devolvida automaticamente.'
const UPSTREAM_MESSAGE = 'Não foi possível concluir a busca de leads agora. Tente novamente em instantes.'

interface CollectReply {
  status: number
  json: Record<string, unknown> | null
  /** true = nossa espera acabou; a collect-leads segue rodando e assenta a cota sozinha. */
  timedOut?: boolean
  /** true = a conexão caiu sem resposta: não dá para saber se a collect-leads chegou a rodar. */
  ambiguous?: boolean
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function isTimeoutError(e: unknown): boolean {
  return e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')
}

/**
 * Chamada interna à collect-leads: X-Internal-Token + org_id no corpo (sem JWT),
 * o mesmo contrato de run-scheduled-searches e run-radar-scans. O `org_id` vem
 * SEMPRE do token (quem chama passa `ctx.orgId`), nunca do corpo do cliente.
 */
async function invokeCollectLeads(payload: Record<string, unknown>): Promise<CollectReply> {
  const baseUrl = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!baseUrl || !internalToken || !serviceKey) {
    console.error('[api-v1] POST /leads/search: SUPABASE_URL, INTERNAL_FUNCTION_TOKEN ou SUPABASE_SERVICE_ROLE_KEY ausentes')
    throw errors.upstream(UPSTREAM_MESSAGE)
  }
  try {
    const res = await fetch(`${baseUrl}/functions/v1/collect-leads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': internalToken,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(COLLECT_LEADS_TIMEOUT_MS),
    })
    return { status: res.status, json: parseJsonObject(await res.text()) }
  } catch (e) {
    if (isTimeoutError(e)) return { status: 0, json: null, timedOut: true }
    console.error('[api-v1] POST /leads/search: falha de rede ao chamar collect-leads:', e instanceof Error ? e.message : e)
    return { status: 0, json: null, ambiguous: true }
  }
}

/**
 * A resposta não diz se a collect-leads rodou (conexão caída, 5xx do Kong/runtime
 * sem o `{error}` dela). O ledger responde: se uma reserva de cota foi aberta
 * desde o início da chamada, a busca está rodando/rodou e a cota pode ter sido
 * cobrada -- liberar a Idempotency-Key aqui faria o retry pagar de novo. Na
 * dúvida (erro ao ler o ledger) trata como aberta: errar pra esse lado só custa
 * uma resposta 202 a mais; errar pro outro custa cota em dobro.
 */
async function reservationOpenedSince(ctx: ApiContext, sinceIso: string): Promise<boolean> {
  const { data, error } = await ctx.sb.from('lead_reservations').select('id')
    .eq('org_id', ctx.orgId).gte('reserved_at', sinceIso).limit(1)
  if (error) {
    console.error('[api-v1] POST /leads/search: ledger lead_reservations ilegível:', error.message)
    return true
  }
  return Array.isArray(data) && data.length > 0
}

/** 5xx que NÃO veio da collect-leads (ela sempre responde `{error: string}` e já estorna a reserva). */
function isGatewayFailure(reply: CollectReply): boolean {
  return reply.ambiguous === true || (reply.status >= 500 && typeof reply.json?.error !== 'string')
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Só números da cota entram nos detalhes do erro -- nunca o texto cru da collect-leads. */
function quotaDetails(json: Record<string, unknown> | null): Record<string, unknown> {
  const pick = (key: string) => finiteNumber(json?.[key])
  return {
    reason: 'monthly_quota_exhausted',
    quota_remaining: pick('quota_remaining'),
    plan_remaining: pick('plan_remaining'),
    extras_remaining: pick('extras_remaining'),
    reset_in_days: pick('reset_in_days'),
  }
}

/**
 * Traduz uma resposta não-2xx da collect-leads. O texto de `error` dela NÃO é
 * repassado: 402 vira mensagem nossa (com os números da cota), 400 vira "parâmetros
 * inválidos" e todo o resto (401/403/404/413/5xx -- falha de configuração ou
 * erro interno) vira 502 genérico, com o detalhe só no log do servidor.
 */
function mapCollectFailure(reply: CollectReply): ApiError {
  if (reply.status === 402) {
    return reply.json?.storage_exhausted === true
      ? errors.planLimit(STORAGE_MESSAGE, { reason: 'storage_exhausted' })
      : errors.quotaExceeded(QUOTA_MESSAGE, quotaDetails(reply.json))
  }
  if (reply.status === 400) {
    return errors.invalid('A busca foi recusada por parâmetros inválidos. Revise query, location e max_results.')
  }
  const detail = typeof reply.json?.error === 'string' ? reply.json.error.slice(0, 200) : '(sem corpo JSON)'
  console.error(`[api-v1] POST /leads/search: collect-leads respondeu ${reply.status}: ${detail}`)
  return errors.upstream(UPSTREAM_MESSAGE)
}

interface SearchSummary {
  inserted: number
  duplicates: number
  consumed: number
  remaining: number
  leadIds: string[]
  degraded: boolean
}

function nonNegativeInt(value: unknown): number | undefined {
  const n = finiteNumber(value)
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined
}

/** Valida e reduz o 200 da collect-leads ao que a API expõe; undefined = resposta malformada. */
function summarize(json: Record<string, unknown>): SearchSummary | undefined {
  const inserted = nonNegativeInt(json.inserted)
  const duplicates = nonNegativeInt(json.skipped)
  const consumed = nonNegativeInt(json.consumed_slots)
  const remaining = nonNegativeInt(json.quota_remaining)
  if (inserted === undefined || duplicates === undefined || consumed === undefined || remaining === undefined) {
    return undefined
  }
  const rawIds: unknown[] = Array.isArray(json.inserted_ids) ? json.inserted_ids : []
  const leadIds = rawIds
    .filter((id): id is string => typeof id === 'string' && isUuid(id))
    .slice(0, MAX_RETURNED_LEAD_IDS)
  return { inserted, duplicates, consumed, remaining, leadIds, degraded: json.google_api_degraded === true }
}

function processingResponse(
  ctx: ApiContext,
  body: { query: string; location: string },
  requested: number,
  auditFlag: Record<string, boolean>,
  message: string,
): ApiResult {
  ctx.audit({
    action: 'lead_search_executed',
    entityName: body.query,
    metadata: { location: body.location, requested, ...auditFlag },
  })
  return accepted({
    status: 'processing',
    query: body.query,
    location: body.location,
    max_results: requested,
    message,
  })
}

export const leadCaptureRoutes: RouteDef[] = [
  defineRoute({
    method: 'POST',
    path: '/leads/search',
    scope: 'leads:capture',
    rateClass: 'send',
    idempotency: 'required',
    summary: 'Busca leads no Google Maps e os salva na base (consome a cota mensal de captura, igual à tela de Busca)',
    handler: async (ctx) => {
      const body = searchSchema.parse(await ctx.body())
      const requested = body.max_results ?? DEFAULT_MAX_RESULTS

      // Campos do corpo do cliente NUNCA são espalhados (`...body`): só os três
      // validados acima + o org_id do token. radius e radar_monitor_id ficam de
      // fora de propósito -- o modo Radar não cobra duplicados e entra em triagem,
      // o que burlaria o custo de uma busca manual.
      // 2 s de folga pro relógio: a reserva é gravada pelo banco, a chamada parte daqui.
      const startedAtIso = new Date(Date.now() - 2_000).toISOString()
      const reply = await invokeCollectLeads({
        query: body.query,
        location: body.location,
        maxResults: requested,
        org_id: ctx.orgId,
      })

      // Responder 202 (e NÃO erro) é deliberado em todo caso em que a cota pode já
      // ter sido cobrada: o gateway só guarda a Idempotency-Key de respostas 2xx e
      // libera a chave em erro. Se fosse erro, um cliente que repete (N8N/Make
      // repetem sozinhos em 5xx) rodaria a busca de novo -- e a 2ª busca acha tudo
      // em cache/na base: 0 leads novos, mas todos viram "duplicados", que consomem
      // cota. Cobrança em dobro pela mesma busca. Com o 202 gravado, o replay devolve
      // esta mesma resposta sem executar nada. É verdade: a collect-leads não observa
      // o abort e continua até assentar (consome inserted+skipped, libera o resto).
      if (reply.timedOut) return processingResponse(ctx, body, requested, { timed_out: true }, TIMEOUT_MESSAGE)
      if (isGatewayFailure(reply) && await reservationOpenedSince(ctx, startedAtIso)) {
        return processingResponse(ctx, body, requested, { unconfirmed: true }, UNCONFIRMED_MESSAGE)
      }
      if (reply.ambiguous) throw errors.upstream(UPSTREAM_MESSAGE) // nenhuma reserva aberta: o retry é seguro
      if (reply.status < 200 || reply.status >= 300) throw mapCollectFailure(reply)

      const summary = reply.json ? summarize(reply.json) : undefined
      if (!summary) {
        // 2xx = a collect-leads terminou e já cobrou; só não conseguimos ler o resumo.
        console.error('[api-v1] POST /leads/search: resposta 2xx malformada da collect-leads')
        return processingResponse(ctx, body, requested, { unconfirmed: true }, UNCONFIRMED_MESSAGE)
      }

      ctx.audit({
        action: 'lead_search_executed',
        entityName: body.query,
        metadata: {
          location: body.location,
          requested,
          inserted: summary.inserted,
          duplicates: summary.duplicates,
          quota_consumed: summary.consumed,
        },
      })

      return ok({
        query: body.query,
        location: body.location,
        max_results: requested,
        inserted: summary.inserted,
        duplicates: summary.duplicates,
        lead_ids: summary.leadIds,
        quota_consumed: summary.consumed,
        // Estimativa lida no início da busca (descontado o consumo desta chamada);
        // GET /me traz o saldo exato a qualquer momento.
        quota_remaining: summary.remaining,
        google_api_degraded: summary.degraded,
      })
    },
  }),
]
