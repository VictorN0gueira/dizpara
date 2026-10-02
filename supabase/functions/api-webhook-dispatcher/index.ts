// Edge Function: api-webhook-dispatcher -- entrega os webhooks de saída da API
// pública. Acordada a cada 30 s pelo pg_cron (dispatch_api_webhooks, migration
// 570) -- que só chama quando há entrega vencida --, autenticada por
// X-Internal-Token (fail-closed: sem INTERNAL_FUNCTION_TOKEN no ambiente, nega).
//
// Ciclo: claim atômico (FOR UPDATE SKIP LOCKED -- duas instâncias simultâneas
// nunca pegam a mesma entrega) -> deliverOne (HMAC + guard de SSRF + POST sem
// redirect) -> record_webhook_delivery_result (backoff 30s×4^n até 6h, esgota
// após 6 tentativas, auto-desativa o endpoint após 30 falhas seguidas).
//
// Orçamento de tempo: o roteador de Edge Functions deste servidor mata o worker
// aos 60 s (workerTimeoutMs, volumes/functions/main/index.ts). O loop para de
// reclamar lotes aos LOOP_BUDGET_MS (25 s); como CONCURRENCY >= BATCH_SIZE, um
// lote inteiro roda em paralelo e leva no máximo o timeout de UMA entrega (10 s)
// -> ~35 s no pior caso, com folga pro registro dos resultados. Entregas
// reclamadas e não concluídas (worker morto) voltam à fila em 5 min
// (claim_webhook_deliveries).
//
// Justiça: o claim é ROUND-ROBIN por org (migration 577) -- uma org com milhares
// de entregas na fila não atrasa as outras, e uma org sozinha ainda leva o lote
// inteiro. Por isso o loop só para quando o claim volta VAZIO (ou o orçamento
// acaba): um lote menor que BATCH_SIZE não significa fila vazia.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { constantTimeEqual } from '../_shared/api/auth.ts'
import { logError } from '../_shared/log-error.ts'
import { type ClaimedDelivery, type DeliveryOutcome, deliverOne } from '../_shared/api/webhook-delivery.ts'

const BATCH_SIZE = 20
const CONCURRENCY = 20
const LOOP_BUDGET_MS = 25_000
// Rede de segurança contra loop infinito se o claim passar a devolver sempre algo.
const MAX_BATCHES = 500

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** Processa `items` com no máximo `limit` execuções simultâneas. */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

async function recordResult(delivery: ClaimedDelivery, outcome: DeliveryOutcome): Promise<void> {
  const { error } = await sb.rpc('record_webhook_delivery_result', {
    p_delivery_id: delivery.delivery_id,
    p_success: outcome.success,
    p_response_code: outcome.responseCode,
    p_response_snippet: outcome.snippet,
    p_error: outcome.error,
    p_permanent: outcome.permanent,
  })
  if (error) {
    // A entrega fica em 'delivering' e é reclamada de novo em 5 min (claim_webhook_deliveries).
    console.error(`[api-webhook-dispatcher] record_webhook_delivery_result falhou (${delivery.delivery_id}):`, error.message)
  }
}

async function processDelivery(delivery: ClaimedDelivery): Promise<DeliveryOutcome> {
  let outcome: DeliveryOutcome
  try {
    outcome = await deliverOne(delivery)
  } catch (e) {
    // deliverOne não deveria lançar; se lançar, é falha desta tentativa (retry), nunca perda.
    console.error('[api-webhook-dispatcher] erro inesperado em deliverOne:', e instanceof Error ? e.message : e)
    outcome = { success: false, responseCode: null, snippet: null, error: 'Erro interno ao preparar a entrega.', permanent: false }
  }
  await recordResult(delivery, outcome)
  return outcome
}

Deno.serve(async (req: Request): Promise<Response> => {
  const expected = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const provided = req.headers.get('x-internal-token') ?? ''
  if (!expected || !constantTimeEqual(provided, expected)) {
    return json({ error: 'Unauthorized' }, 401)
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const startedAt = Date.now()
  let claimed = 0
  let delivered = 0
  let failed = 0

  try {
    for (let batch = 0; batch < MAX_BATCHES && Date.now() - startedAt < LOOP_BUDGET_MS; batch++) {
      const { data, error } = await sb.rpc('claim_webhook_deliveries', { p_limit: BATCH_SIZE })
      if (error) {
        console.error('[api-webhook-dispatcher] claim_webhook_deliveries falhou:', error.message)
        await logError(sb, { functionName: 'api-webhook-dispatcher', error: new Error(error.message), context: { step: 'claim' } })
        return json({ error: 'claim_failed', claimed, delivered, failed }, 500)
      }
      const deliveries = (data ?? []) as ClaimedDelivery[]
      if (deliveries.length === 0) break
      claimed += deliveries.length

      await runPool(deliveries, CONCURRENCY, async (delivery) => {
        const outcome = await processDelivery(delivery)
        if (outcome.success) delivered++
        else failed++
      })
    }
  } catch (e) {
    console.error('[api-webhook-dispatcher] erro inesperado:', e instanceof Error ? e.message : e)
    await logError(sb, { functionName: 'api-webhook-dispatcher', error: e, context: { claimed, delivered, failed } })
    return json({ error: 'internal_error', claimed, delivered, failed }, 500)
  }

  return json({ ok: true, claimed, delivered, failed, ms: Date.now() - startedAt })
})
