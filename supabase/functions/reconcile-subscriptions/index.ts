// reconcile-subscriptions — Fase C (2026-10-05): rede de segurança para webhook do Stripe perdido.
//
// Chamada pelo pg_cron (migration 596) a cada 30 min, com X-Internal-Token. Esta função só LIGA as dependências
// reais; o fluxo (prioridade, convergência, orçamento, deduplicação) está em
// `_shared/subscription-reconcile-run.ts` e a decisão pura em `_shared/subscription-reconcile.ts`, ambos testados.
//   - replay_updated / replay_deleted: reenvia ao stripe-webhook um evento sintético ASSINADO; o handler re-busca o
//     estado no Stripe. Depois do reenvio a linha é RELIDA: só "corrigida" se convergiu.
//   - alert_only: só registra em platform_error_log (/admin/sistema). NUNCA libera acesso: reembolso e disputa
//     bloqueiam de propósito com a assinatura ativa no Stripe.
// Falha segura: erro de API/rede só registra e segue; nada muda no banco sem decisão explícita.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { logError } from '../_shared/log-error.ts'
import {
  buildSyntheticEvent,
  signStripeEvent,
  type StripeSubscriptionView,
  type SyntheticEventType,
} from '../_shared/subscription-reconcile.ts'
import { runReconciliation, type DedupKind, type ReconcileDeps, type ReconcileRow } from '../_shared/subscription-reconcile-run.ts'

const FN = 'reconcile-subscriptions'
const MAX_PER_RUN = 50
const ROWS_PER_QUERY = 500
const REPLAY_TIMEOUT_MS = 20_000
const STRIPE_TIMEOUT_MS = 10_000
// O runtime mata a função aos 60 s (e o pg_net desiste aos 55 s). Uma linha pode gastar Stripe + reenvio, então
// o loop só começa linha nova se couber o PIOR caso dela dentro deste orçamento (50 s − 30 s ⇒ linhas novas só
// até os 20 s; uma linha normal leva <1 s).
const BUDGET_MS = 50_000
const ROW_WORST_CASE_MS = STRIPE_TIMEOUT_MS + REPLAY_TIMEOUT_MS
const PERIOD_STALE_MS = 24 * 60 * 60 * 1000   // mesmo limiar de isReconcileCandidate (a decisão final é dela)
// Janela de dedup por kind: alerta e falha determinística 24 h; falha transitória do webhook (5xx/429) só 2 h.
const RECENT_LOG_MS: Record<DedupKind, number> = {
  alert: 24 * 60 * 60 * 1000,
  failure: 24 * 60 * 60 * 1000,
  transient: 2 * 60 * 60 * 1000,
}
// Heartbeat lido pelo watchdog check_reconcile_subscriptions_cron_health() (migration 598).
const HEARTBEAT_JOB_NAME = 'reconcile-subscriptions'
const BLOCKED_STATUSES = ['past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired']
// Assinaturas BLOQUEADAS só são consultadas em parte das execuções (00:00, 06:00, 12:00, 18:00 UTC): linhas
// bloqueadas em sincronia nunca são reescritas e custariam uma chamada ao Stripe a cada 30 min, para sempre.
const BLOCKED_CHECK_EVERY_HOURS = 6
const COLUMNS = 'org_id, stripe_subscription_id, status, current_period_end, updated_at'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Best-effort: gravar o heartbeat nunca derruba a resposta real do cron. Quem LÊ é o watchdog em SQL (migration
// 598): ele alerta quando passa de 2 h sem `last_success_at`. Os caminhos que nem chegam a rodar (403 de token que
// divergiu do Vault, 503 de env ausente, 429) NÃO gravam nada de propósito — a AUSÊNCIA de sucesso é o sinal, e é
// o único que cobre justamente o caso em que a função não consegue nem se autenticar.
// deno-lint-ignore no-explicit-any
async function recordHeartbeat(supabase: any, patch: Record<string, unknown>): Promise<void> {
  try {
    const { error } = await supabase
      .from('cron_job_heartbeats')
      .upsert({ job_name: HEARTBEAT_JOB_NAME, ...patch }, { onConflict: 'job_name' })
    if (error) console.error(`[${FN}] falha ao gravar heartbeat:`, error.message)
  } catch (e) {
    console.error(`[${FN}] erro inesperado ao gravar heartbeat:`, e instanceof Error ? e.message : String(e))
  }
}

// Comparação em tempo constante (o token interno é o portão desta função).
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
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

  // O token interno é estático e compartilhado: um limite de chamadas segura quem o vazar (o cron faz 2/h).
  // Falha FECHADA: se o limitador não responde, não roda.
  const { data: rateOk } = await supabase.rpc('check_rate_limit', { p_key: FN, p_max: 6, p_window_seconds: 3600 })
  if (rateOk !== true) return json({ error: 'Muitas chamadas. Tente de novo mais tarde.' }, 429)

  const body = await req.json().catch(() => ({})) as { include_blocked?: boolean }
  const now = new Date()
  const includeBlocked = body?.include_blocked === true
    || (now.getUTCHours() % BLOCKED_CHECK_EVERY_HOURS === 0 && now.getUTCMinutes() < 30)

  // timeout curto e sem retry automático: o orçamento de tempo é nosso, não do SDK.
  const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia', timeout: STRIPE_TIMEOUT_MS, maxNetworkRetries: 0 })

  const deps: ReconcileDeps = {
    async fetchStripeView(subId): Promise<StripeSubscriptionView> {
      try {
        const s = await stripe.subscriptions.retrieve(subId)
        return { status: s.status, current_period_end: s.current_period_end }
      } catch (e) {
        const err = e as { code?: string; statusCode?: number }
        if (err?.code === 'resource_missing' || err?.statusCode === 404) return 'missing'
        throw e
      }
    },
    async replay(type: SyntheticEventType, subId) {
      const nowSec = Math.floor(Date.now() / 1000)
      const payload = JSON.stringify(buildSyntheticEvent(type, subId, nowSec))
      const signature = await signStripeEvent(webhookSecret, payload, nowSec)
      const res = await fetch(`${supabaseUrl}/functions/v1/stripe-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signature, 'Authorization': `Bearer ${serviceKey}` },
        body: payload,
        signal: AbortSignal.timeout(REPLAY_TIMEOUT_MS),
      })
      return { ok: res.ok, status: res.status, detail: (await res.text().catch(() => '')).slice(0, 200) }
    },
    async reloadRow(subId) {
      const { data, error } = await supabase.from('subscriptions').select(COLUMNS).eq('stripe_subscription_id', subId).maybeSingle()
      if (error) throw new Error(`releitura de ${subId} falhou: ${error.message}`)
      return data as ReconcileRow | null
    },
    async applyGrace(subId, graceIso) {
      // Só se continuar past_due e sem carência: nunca sobrescreve uma carência que o webhook/admin já definiu.
      const { error } = await supabase.from('subscriptions')
        .update({ grace_period_end: graceIso })
        .eq('stripe_subscription_id', subId)
        .eq('status', 'past_due')
        .is('grace_period_end', null)
      if (error) throw new Error(`gravar carência de ${subId} falhou: ${error.message}`)
    },
    async hasRecentLog(subId, kind, action) {
      const since = new Date(Date.now() - RECENT_LOG_MS[kind]).toISOString()
      let query = supabase
        .from('platform_error_log')
        .select('id')
        .eq('function_name', FN)
        .eq('error_context->>subscription_id', subId)
        .eq('error_context->>kind', kind)
        .gt('created_at', since)
      // A trava de falha é por AÇÃO: falha antiga de `updated` não segura um `deleted` novo.
      if (action) query = query.eq('error_context->>action', action)
      const { data, error } = await query.limit(1)
      if (error) throw new Error(`consulta de dedup falhou: ${error.message}`)
      return (data?.length ?? 0) > 0
    },
    log: (entry) => logError(supabase, { functionName: FN, error: entry.message, orgId: entry.orgId, severity: entry.severity, context: entry.context }),
    nowMs: () => Date.now(),
  }

  try {
    // Pagas com o período vencido (filtro no SQL: assinaturas anuais saudáveis nem entram) — o alvo do controle.
    const cutoff = new Date(now.getTime() - PERIOD_STALE_MS).toISOString()
    const paid = await supabase
      .from('subscriptions')
      .select(COLUMNS)
      .like('stripe_subscription_id', 'sub_*')
      .in('status', ['active', 'trialing'])
      .or(`current_period_end.is.null,current_period_end.lt.${cutoff}`)
      .order('current_period_end', { ascending: true, nullsFirst: true })
      .limit(ROWS_PER_QUERY)
    if (paid.error) throw new Error(`leitura das assinaturas pagas falhou: ${paid.error.message}`)

    let blocked: ReconcileRow[] = []
    if (includeBlocked) {
      const res = await supabase
        .from('subscriptions')
        .select(COLUMNS)
        .like('stripe_subscription_id', 'sub_*')
        .in('status', BLOCKED_STATUSES)
        .order('updated_at', { ascending: true })
        .limit(ROWS_PER_QUERY)
      if (res.error) throw new Error(`leitura das assinaturas bloqueadas falhou: ${res.error.message}`)
      blocked = (res.data ?? []) as ReconcileRow[]
    }

    const rows = [...((paid.data ?? []) as ReconcileRow[]), ...blocked]
    const summary = await runReconciliation(deps, rows, now, {
      maxPerRun: MAX_PER_RUN, budgetMs: BUDGET_MS, includeBlocked, rowWorstCaseMs: ROW_WORST_CASE_MS,
    })
    const out = { scanned: rows.length, include_blocked: includeBlocked, ...summary }
    console.log(`[${FN}]`, JSON.stringify(out))
    // "Sucesso" do cron = a rotina rodou e o Stripe respondeu. Execução abortada pelo disjuntor (Stripe fora do ar,
    // chave revogada) NÃO conta: a rede de segurança não está funcionando e o watchdog tem que perceber.
    const nowIso = new Date().toISOString()
    await recordHeartbeat(supabase, summary.aborted_after_errors
      ? { last_run_at: nowIso, last_error: 'execução abortada após 3 erros seguidos (Stripe fora do ar ou chave inválida?)', last_run_summary: out }
      : { last_run_at: nowIso, last_success_at: nowIso, last_error: null, last_run_summary: out })
    return json(out)
  } catch (e) {
    console.error(`[${FN}] erro inesperado:`, e instanceof Error ? e.message : String(e))
    await logError(supabase, { functionName: FN, error: e })
    await recordHeartbeat(supabase, { last_run_at: new Date().toISOString(), last_error: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500) })
    return json({ error: 'Erro ao reconciliar assinaturas' }, 500)
  }
})
