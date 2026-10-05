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
//
// Achados da 2ª revisão independente (2026-10-05):
//  - CORRIDA: a decisão sai de uma linha lida no começo da execução, e o `updated` do webhook grava status e zera a
//    carência SEM condição. Se um reembolso (`unpaid`) ou uma disputa (`past_due` sem carência) bloqueou a linha
//    nesse intervalo, reenviar desfaria o bloqueio de propósito. A linha é RELIDA logo antes do reenvio e a decisão
//    refeita; qualquer mudança aborta o reenvio (a próxima execução reavalia).
//  - TRAVA POR AÇÃO E POR TIPO DE FALHA: erro determinístico (4xx, não convergiu) trava o reenvio por 24 h; erro
//    transitório do webhook (5xx/429/408) usa o kind 'transient' (trava curta, definida por quem implementa
//    `hasRecentLog`) — senão uma assinatura cancelada no Stripe seguiria com acesso grátis por 24 h por causa de um
//    500 passageiro. A dedup considera a ação: falha de `updated` não segura um `deleted` novo.
//  - ORÇAMENTO COM PIOR CASO: uma linha pode gastar Stripe + reenvio (30 s); só começa linha nova se couber.
//  - DISJUNTOR: 3 erros seguidos (Stripe fora do ar, chave revogada) abortam a execução, em vez de gravar 1 linha de
//    erro por assinatura (até 50 por execução) numa tabela sem expiração.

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

/** 'alert' = banco bloqueado × Stripe ativo (1/dia); 'failure' = reenvio recusado (4xx) ou sem convergir (trava
 *  reenvio 24 h); 'transient' = reenvio recusado com 5xx/429/408 (trava curta); 'error' = exceção na linha (só
 *  registro, não trava); 'corrected' = divergência corrigida (rastro de webhook perdido). */
export type LogKind = 'alert' | 'failure' | 'transient' | 'error' | 'corrected'

/** Kinds que `hasRecentLog` sabe consultar (os que travam alguma coisa). */
export type DedupKind = 'alert' | 'failure' | 'transient'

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
  /** Já houve log desse tipo para a assinatura dentro da janela do tipo (quem implementa decide a janela)? Com
   *  `action`, só conta o log feito para aquela ação. Pode lançar (tratado por quem chama). */
  hasRecentLog(subId: string, kind: DedupKind, action?: string): Promise<boolean>
  log(entry: LogEntry): Promise<void>
  nowMs(): number
}

export interface ReconcileRunOptions {
  maxPerRun: number
  budgetMs: number
  includeBlocked: boolean
  /** Pior caso de UMA linha (Stripe + reenvio, com os timeouts). Só começa linha nova se `decorrido + isto <= budgetMs`. */
  rowWorstCaseMs?: number
}

export interface ReconcileSummary {
  candidates: number
  in_sync: number
  replayed: number
  alerts: number
  skipped_recent: number
  /** A linha mudou entre a leitura e o reenvio (reembolso, disputa, webhook real): nada foi reenviado. */
  changed_meanwhile: number
  not_converged: number
  errors: number
  truncated: boolean
  /** Parou depois de `MAX_CONSECUTIVE_ERRORS` erros seguidos (Stripe fora do ar, chave revogada). */
  aborted_after_errors: boolean
}

const PAID: ReadonlySet<string> = new Set(['active', 'trialing'])
const MAX_CONSECUTIVE_ERRORS = 3
// Status do webhook que podem passar sozinhos: não travam o reenvio por 24 h.
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 429])

function isTransientStatus(status: number): boolean {
  return status >= 500 || TRANSIENT_STATUSES.has(status)
}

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
    candidates: 0, in_sync: 0, replayed: 0, alerts: 0, skipped_recent: 0, changed_meanwhile: 0, not_converged: 0,
    errors: 0, truncated: false, aborted_after_errors: false,
  }
  const queue = prioritize(rows, opts.includeBlocked, now).slice(0, opts.maxPerRun)
  summary.candidates = queue.length
  const t0 = deps.nowMs()
  const rowWorstCaseMs = opts.rowWorstCaseMs ?? 0
  let consecutiveErrors = 0

  for (const row of queue) {
    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      summary.aborted_after_errors = true
      break
    }
    if (deps.nowMs() - t0 + rowWorstCaseMs > opts.budgetMs) {
      summary.truncated = true
      break
    }
    const subId = row.stripe_subscription_id as string
    const blocked = !PAID.has(row.status)
    let rowFailed = false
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

      // Reenvio: uma falha recente DESTA ação impede de repetir (e erro ao consultar a dedup conta como "recente").
      const action = decision.action
      if (await recent(deps, subId, 'failure', true, action) || await recent(deps, subId, 'transient', true, action)) {
        summary.skipped_recent++
        continue
      }

      // A decisão saiu de uma linha lida no começo da execução; o `updated` do webhook grava status e zera a
      // carência sem condição. Relê e refaz a decisão: reembolso/disputa/webhook real no intervalo => não reenvia.
      const current = await deps.reloadRow(subId)
      if (
        !current
        || current.status !== row.status
        || !isReconcileCandidate(current, now)
        || planReconciliation(current, view).action !== action
      ) {
        summary.changed_meanwhile++
        continue
      }

      const type: SyntheticEventType = action === 'replay_deleted' ? 'customer.subscription.deleted' : 'customer.subscription.updated'
      const result = await deps.replay(type, subId)
      if (!result.ok) {
        summary.errors++
        const kind: LogKind = isTransientStatus(result.status) ? 'transient' : 'failure'
        await deps.log({ message: `Reenvio de ${type} para ${subId} recusado pelo webhook (HTTP ${result.status}): ${result.detail}`, orgId: row.org_id, severity: 'error', context: { ...base, kind } })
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
      // Falhar aqui NÃO pode esconder a correção (que já aconteceu): o log "corrected" sai com o erro da carência.
      let graceNote: Record<string, unknown> = {}
      let graceFailed = false
      if (action === 'replay_updated' && typeof view === 'object' && view.status === 'past_due') {
        const grace = graceAfterPastDueReplay(row.current_period_end, now)
        if (grace) {
          try {
            await deps.applyGrace(subId, grace)
            graceNote = { grace_applied: true, grace_until: grace }
          } catch (e) {
            graceFailed = true
            summary.errors++
            graceNote = { grace_applied: false, grace_error: e instanceof Error ? e.message : String(e) }
          }
        }
      }
      const graceWarning = graceFailed ? ' — MAS gravar a carência falhou: a linha ficou past_due SEM carência' : ''
      await deps.log({
        message: `Divergência CORRIGIDA ${subId} (${type}): ${decision.reason}${graceWarning}`,
        orgId: row.org_id,
        severity: graceFailed ? 'error' : 'warning',
        context: { ...base, ...graceNote, kind: 'corrected' },
      })
    } catch (e) {
      rowFailed = true
      summary.errors++
      const message = e instanceof Error ? e.message : String(e)
      await deps.log({ message: `Falha ao reconciliar ${subId}: ${message}`, orgId: row.org_id, severity: 'error', context: { subscription_id: subId, kind: 'error' } })
    } finally {
      // Roda também nos `continue`: só uma linha que terminou SEM exceção zera a sequência de erros.
      consecutiveErrors = rowFailed ? consecutiveErrors + 1 : 0
    }
  }
  return summary
}

/** `onError` = valor devolvido se a consulta de dedup falhar (reenvio: true = nunca arrisca um loop; alerta: false). */
async function recent(deps: ReconcileDeps, subId: string, kind: DedupKind, onError: boolean, action?: string): Promise<boolean> {
  try {
    return await deps.hasRecentLog(subId, kind, action)
  } catch {
    return onError
  }
}
