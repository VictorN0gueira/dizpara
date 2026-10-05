// reconcile-subscriptions — Fase C (2026-10-05): rede de segurança para webhook do Stripe perdido.
//
// Chamada pelo pg_cron (migration 596) a cada 30 min, com X-Internal-Token. Para cada assinatura que o banco
// diz "paga" mas cujo período já acabou há mais de 24 h (ou que está bloqueada — para o alerta), consulta o
// Stripe e, se divergir, aplica a decisão de `_shared/subscription-reconcile.ts`:
//   - replay_updated / replay_deleted: reenvia ao stripe-webhook um evento sintético ASSINADO. O handler
//     re-busca o estado no Stripe, então toda a lógica de dinheiro (plano, carência, rebaixamento, e-mails,
//     deduplicação) é a mesma de um evento real — sem tocar no webhook.
//   - alert_only: só registra em platform_error_log (/admin/sistema), com deduplicação de 24 h. NUNCA libera
//     acesso: reembolso e disputa bloqueiam de propósito com a assinatura ativa no Stripe.
// Falha segura: erro de API/rede só registra e segue; nada muda no banco sem decisão explícita.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { logError } from '../_shared/log-error.ts'
import {
  buildSyntheticEvent,
  isReconcileCandidate,
  planReconciliation,
  signStripeEvent,
  type DbSubscriptionView,
  type StripeSubscriptionView,
  type SyntheticEventType,
} from '../_shared/subscription-reconcile.ts'

const MAX_PER_RUN = 50
const ROWS_SCANNED = 500
const ALERT_DEDUP_MS = 24 * 60 * 60 * 1000
const FN = 'reconcile-subscriptions'

interface SubRow extends DbSubscriptionView {
  org_id: string
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Comparação em tempo constante (o token interno é o único portão desta função).
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function fetchStripeView(stripe: Stripe, id: string): Promise<StripeSubscriptionView> {
  try {
    const s = await stripe.subscriptions.retrieve(id)
    return { status: s.status, current_period_end: s.current_period_end }
  } catch (e) {
    const err = e as { code?: string; statusCode?: number }
    if (err?.code === 'resource_missing' || err?.statusCode === 404) return 'missing'
    throw e
  }
}

async function replayToWebhook(
  type: SyntheticEventType,
  subscriptionId: string,
  webhookSecret: string,
  supabaseUrl: string,
  serviceKey: string,
): Promise<{ ok: boolean; status: number; detail: string }> {
  const nowSec = Math.floor(Date.now() / 1000)
  const body = JSON.stringify(buildSyntheticEvent(type, subscriptionId, nowSec))
  const signature = await signStripeEvent(webhookSecret, body, nowSec)
  const res = await fetch(`${supabaseUrl}/functions/v1/stripe-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signature, 'Authorization': `Bearer ${serviceKey}` },
    body,
    signal: AbortSignal.timeout(45_000),
  })
  return { ok: res.ok, status: res.status, detail: (await res.text().catch(() => '')).slice(0, 200) }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const expected = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const provided = req.headers.get('X-Internal-Token') ?? ''
  if (!expected || !safeEqual(provided, expected)) {
    console.warn(`[${FN}] token rejeitado`)
    return json({ error: 'Forbidden — server-to-server only' }, 403)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')
  if (!supabaseUrl || !serviceKey || !stripeKey || !webhookSecret) {
    console.error(`[${FN}] variáveis de ambiente ausentes`)
    return json({ error: 'Server misconfiguration' }, 503)
  }

  const supabase = createClient(supabaseUrl, serviceKey)
  const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })
  const now = new Date()
  const summary = { scanned: 0, candidates: 0, in_sync: 0, replayed: 0, alerts: 0, errors: 0 }

  try {
    const { data, error } = await supabase
      .from('subscriptions')
      .select('org_id, stripe_subscription_id, status, current_period_end, updated_at')
      .like('stripe_subscription_id', 'sub_*')
      .in('status', ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired'])
      .order('updated_at', { ascending: true })
      .limit(ROWS_SCANNED)
    if (error) throw new Error(`leitura de subscriptions falhou: ${error.message}`)

    const rows = (data ?? []) as SubRow[]
    summary.scanned = rows.length
    const candidates = rows.filter(r => isReconcileCandidate(r, now)).slice(0, MAX_PER_RUN)
    summary.candidates = candidates.length

    for (const row of candidates) {
      const subId = row.stripe_subscription_id as string
      try {
        const view = await fetchStripeView(stripe, subId)
        const decision = planReconciliation(row, view)

        if (decision.action === 'none') {
          summary.in_sync++
          continue
        }

        const context = { subscription_id: subId, db_status: row.status, db_period_end: row.current_period_end, stripe: view, action: decision.action }

        if (decision.action === 'alert_only') {
          // Deduplica 24 h por assinatura: o cron roda a cada 30 min e o alerta não pode inundar o painel.
          const since = new Date(now.getTime() - ALERT_DEDUP_MS).toISOString()
          const { data: recent } = await supabase
            .from('platform_error_log')
            .select('id')
            .eq('function_name', FN)
            .eq('severity', 'warning')
            .eq('error_context->>subscription_id', subId)
            .gt('created_at', since)
            .limit(1)
          if (!recent?.length) {
            await logError(supabase, { functionName: FN, error: `ALERTA ${subId}: ${decision.reason}`, orgId: row.org_id, severity: 'warning', context })
          }
          summary.alerts++
          continue
        }

        const type: SyntheticEventType = decision.action === 'replay_deleted' ? 'customer.subscription.deleted' : 'customer.subscription.updated'
        const result = await replayToWebhook(type, subId, webhookSecret, supabaseUrl, serviceKey)
        if (!result.ok) {
          summary.errors++
          await logError(supabase, { functionName: FN, error: `Reenvio de ${type} para ${subId} recusado pelo webhook (HTTP ${result.status}): ${result.detail}`, orgId: row.org_id, severity: 'error', context })
          continue
        }
        summary.replayed++
        // Deixa rastro no painel: divergência corrigida = o webhook real não entregou. Se repetir, o endpoint do Stripe está quebrado.
        await logError(supabase, { functionName: FN, error: `Divergência CORRIGIDA ${subId} (${type}): ${decision.reason}`, orgId: row.org_id, severity: 'warning', context })
      } catch (e) {
        summary.errors++
        console.error(`[${FN}] falha ao reconciliar ${subId}:`, e instanceof Error ? e.message : String(e))
        await logError(supabase, { functionName: FN, error: e, orgId: row.org_id, severity: 'error', context: { subscription_id: subId } })
      }
    }
  } catch (e) {
    console.error(`[${FN}] erro inesperado:`, e instanceof Error ? e.message : String(e))
    await logError(supabase, { functionName: FN, error: e })
    return json({ error: 'Erro ao reconciliar assinaturas', ...summary }, 500)
  }

  console.log(`[${FN}]`, JSON.stringify(summary))
  return json(summary)
})
