// Orquestração da reconciliação de assinatura (Fase C): o FLUXO do cron, com as dependências injetadas para ser
// testável sem rede. A decisão pura vive em subscription-reconcile.ts; a Edge Function `reconcile-subscriptions`
// só liga as dependências reais (Supabase, Stripe, webhook) e chama `runReconciliation`.
//
// Achados da revisão independente (2026-10-05) tratados aqui:
//  - STARVATION: as pagas com período vencido (o alvo do controle) vêm ANTES das bloqueadas, e as bloqueadas só
//    entram em parte das execuções (`includeBlocked`) — linhas bloqueadas em sincronia nunca são reescritas e
//    voltariam a ocupar o teto a cada 30 min.
//  - "CORRIGIDA" SEM VERIFICAR: o webhook responde 200 até quando não faz nada (price desconhecido, linha ausente).
//    Depois do reenvio a linha é RELIDA e a decisão refeita; só se convergiu vira "corrigida". Senão vira falha, e
//    uma falha recente (24 h) impede novo reenvio (sem loop a cada 30 min).
//  - ORÇAMENTO DE TEMPO: o runtime mata a função aos 60 s sem log; para ANTES de cada linha se o orçamento acabou.
//  - ISOLAMENTO: erro numa assinatura não derruba as demais; erro TRANSITÓRIO (Stripe fora do ar) usa o tipo
//    'error', que não trava reenvios futuros (diferente de 'failure').

import {
  graceAfterPastDueReplay,
  isReconcileCandidate,
  planReconciliation,
  type DbSubscriptionView,
  type StripeSubscriptionView,
  type SyntheticEventType,
} from './subscription-reconcile.ts'

export interface ReconcileRow extends DbSubscriptionView {
  org_id: string
}

/** 'alert' = banco bloqueado × Stripe ativo (1/dia); 'failure' = reenvio sem convergir (trava reenvio 24 h);
 *  'error' = falha transitória (só registro); 'corrected' = divergência corrigida (rastro de webhook perdido). */
export type LogKind = 'alert' | 'failure' | 'error' | 'corrected'

export interface LogEntry {
  message: string
  orgId: string | null
  severity: 'warning' | 'error'
  context: Record<string, unknown> & { kind: LogKind; subscription_id: string }
}

export interface ReconcileDeps {
  fetchStripeView(subId: string): Promise<StripeSubscriptionView>
  replay(type: SyntheticEventType, subId: string): Promise<{ ok: boolean; status: number; detail: string }>
  /** Relê a linha DEPOIS do reenvio (null = sumiu). */
  reloadRow(subId: string): Promise<DbSubscriptionView | null>
  /** Grava a carência SÓ se a linha ainda estiver past_due e sem carência. */
  applyGrace(subId: string, graceIso: string): Promise<void>
  /** Já houve log desse tipo para a assinatura nas últimas 24 h? Pode lançar (tratado por quem chama). */
  hasRecentLog(subId: string, kind: 'alert' | 'failure'): Promise<boolean>
  log(entry: LogEntry): Promise<void>
  nowMs(): number
}

export interface ReconcileRunOptions {
  maxPerRun: number
  budgetMs: number
  includeBlocked: boolean
}

export interface ReconcileSummary {
  candidates: number
  in_sync: number
  replayed: number
  alerts: number
  skipped_recent: number
  not_converged: number
  errors: number
  truncated: boolean
}

const PAID: ReadonlySet<string> = new Set(['active', 'trialing'])

function ms(iso: string | null): number {
  return iso ? new Date(iso).getTime() : 0
}

/** Pagas vencidas (mais antigas primeiro) ANTES das bloqueadas (mais antigas primeiro). */
function prioritize(rows: ReconcileRow[], includeBlocked: boolean, now: Date): ReconcileRow[] {
  const candidates = rows.filter(r => isReconcileCandidate(r, now))
  const paid = candidates.filter(r => PAID.has(r.status)).sort((a, b) => ms(a.current_period_end) - ms(b.current_period_end))
  if (!includeBlocked) return paid
  const blocked = candidates.filter(r => !PAID.has(r.status)).sort((a, b) => ms(a.updated_at) - ms(b.updated_at))
  return [...paid, ...blocked]
}

export async function runReconciliation(
  deps: ReconcileDeps,
  rows: ReconcileRow[],
  now: Date,
  opts: ReconcileRunOptions,
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    candidates: 0, in_sync: 0, replayed: 0, alerts: 0, skipped_recent: 0, not_converged: 0, errors: 0, truncated: false,
  }
  const queue = prioritize(rows, opts.includeBlocked, now).slice(0, opts.maxPerRun)
  summary.candidates = queue.length
  const t0 = deps.nowMs()

  for (const row of queue) {
    if (deps.nowMs() - t0 > opts.budgetMs) {
      summary.truncated = true
      break
    }
    const subId = row.stripe_subscription_id as string
    const blocked = !PAID.has(row.status)
    try {
      // Bloqueada com alerta recente: nem gasta uma chamada ao Stripe (o alerta é 1 por dia).
      if (blocked && await recent(deps, subId, 'alert', false)) {
        summary.skipped_recent++
        continue
      }

      const view = await deps.fetchStripeView(subId)
      const decision = planReconciliation(row, view)

      if (decision.action === 'none') {
        summary.in_sync++
        continue
      }

      const base = { subscription_id: subId, db_status: row.status, db_period_end: row.current_period_end, stripe: view, action: decision.action }

      if (decision.action === 'alert_only') {
        if (await recent(deps, subId, 'alert', false)) {
          summary.skipped_recent++
        } else {
          await deps.log({ message: `ALERTA ${subId}: ${decision.reason}`, orgId: row.org_id, severity: 'warning', context: { ...base, kind: 'alert' } })
          summary.alerts++
        }
        continue
      }

      // Reenvio: uma falha recente impede de repetir (e erro ao consultar a dedup conta como "recente").
      if (await recent(deps, subId, 'failure', true)) {
        summary.skipped_recent++
        continue
      }

      const type: SyntheticEventType = decision.action === 'replay_deleted' ? 'customer.subscription.deleted' : 'customer.subscription.updated'
      const result = await deps.replay(type, subId)
      if (!result.ok) {
        summary.errors++
        await deps.log({ message: `Reenvio de ${type} para ${subId} recusado pelo webhook (HTTP ${result.status}): ${result.detail}`, orgId: row.org_id, severity: 'error', context: { ...base, kind: 'failure' } })
        continue
      }

      // O webhook responde 200 mesmo sem fazer nada: só vale se a linha convergiu.
      const fresh = await deps.reloadRow(subId)
      const converged = fresh !== null && planReconciliation(fresh, view).action === 'none'
      if (!converged) {
        summary.not_converged++
        await deps.log({ message: `Reenvio de ${type} para ${subId} aceito (HTTP ${result.status}) mas a linha NÃO convergiu: ${decision.reason}`, orgId: row.org_id, severity: 'error', context: { ...base, kind: 'failure' } })
        continue
      }

      summary.replayed++
      // O `updated` reenviado grava past_due SEM carência: devolve a carência normal (período antigo + 3 dias).
      if (decision.action === 'replay_updated' && typeof view === 'object' && view.status === 'past_due') {
        const grace = graceAfterPastDueReplay(row.current_period_end, now)
        if (grace) await deps.applyGrace(subId, grace)
      }
      await deps.log({ message: `Divergência CORRIGIDA ${subId} (${type}): ${decision.reason}`, orgId: row.org_id, severity: 'warning', context: { ...base, kind: 'corrected' } })
    } catch (e) {
      summary.errors++
      const message = e instanceof Error ? e.message : String(e)
      await deps.log({ message: `Falha ao reconciliar ${subId}: ${message}`, orgId: row.org_id, severity: 'error', context: { subscription_id: subId, kind: 'error' } })
    }
  }
  return summary
}

/** `onError` = valor devolvido se a consulta de dedup falhar (reenvio: true = nunca arrisca um loop; alerta: false). */
async function recent(deps: ReconcileDeps, subId: string, kind: 'alert' | 'failure', onError: boolean): Promise<boolean> {
  try {
    return await deps.hasRecentLog(subId, kind)
  } catch {
    return onError
  }
}
