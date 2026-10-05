import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  runReconciliation,
  type LogEntry,
  type ReconcileDeps,
  type ReconcileRow,
} from './subscription-reconcile-run.ts'
import type { StripeSubscriptionView, SyntheticEventType } from './subscription-reconcile.ts'

// Orquestração do cron (Fase C). A decisão pura já é testada em subscription-reconcile.test.ts; aqui ficam os
// achados da revisão que só aparecem no FLUXO: starvation, "corrigida" sem verificar, orçamento de tempo,
// isolamento por linha e a carência do past_due.

const NOW = new Date('2026-10-10T12:00:00.000Z')
const SEC = (iso: string) => Math.floor(new Date(iso).getTime() / 1000)
const OLD = '2026-10-04T12:00:00.000Z'   // 6 dias antes de NOW
const OLD2 = '2026-10-09T11:00:00.000Z'  // 25 h antes de NOW (o limiar é "mais de 24 h")
const NEXT = '2026-11-04T12:00:00.000Z'

function row(over: Partial<ReconcileRow> = {}): ReconcileRow {
  return {
    org_id: 'org-1',
    stripe_subscription_id: 'sub_A',
    status: 'active',
    current_period_end: OLD,
    updated_at: '2026-10-04T12:00:00.000Z',
    ...over,
  }
}

interface Harness {
  deps: ReconcileDeps
  stripeCalls: string[]
  replays: { type: SyntheticEventType; subId: string }[]
  graces: { subId: string; grace: string }[]
  logs: LogEntry[]
  seed: (rows: ReconcileRow[]) => ReconcileRow[]
}

// `after` = o que o banco passa a ter DEPOIS do reenvio (null = o webhook respondeu 200 mas não mudou nada).
// `mid`   = o que o banco passa a ter ENTRE a decisão e o reenvio (um reembolso/disputa/webhook real que chegou
//           nesse intervalo); null/ausente = nada mudou, a releitura devolve a linha como foi carregada.
function harness(opts: {
  stripe: Record<string, StripeSubscriptionView | Error>
  after?: Record<string, Partial<ReconcileRow> | null>
  mid?: Record<string, Partial<ReconcileRow> | null>
  replayResult?: { ok: boolean; status: number; detail: string }
  // `${subId}:${kind}` (qualquer ação) ou `${subId}:${kind}:${action}` (só aquela ação) -> já logado na janela do kind?
  recent?: Record<string, boolean | Error>
  stepMs?: number                                  // quanto o relógio anda a cada chamada ao Stripe
  graceError?: Error                               // applyGrace rejeita com isto
}): Harness {
  const stripeCalls: string[] = []
  const replays: Harness['replays'] = []
  const graces: Harness['graces'] = []
  const logs: LogEntry[] = []
  const clock = { ms: 0 }
  const rowsById = new Map<string, ReconcileRow>()
  const replayed = new Set<string>()
  const deps: ReconcileDeps = {
    fetchStripeView: (subId) => {
      stripeCalls.push(subId)
      clock.ms += opts.stepMs ?? 0
      const r = opts.stripe[subId]
      if (r instanceof Error) return Promise.reject(r)
      return Promise.resolve(r ?? 'missing')
    },
    replay: (type, subId) => {
      replays.push({ type, subId })
      replayed.add(subId)
      return Promise.resolve(opts.replayResult ?? { ok: true, status: 200, detail: '{"received":true}' })
    },
    reloadRow: (subId) => {
      const before = rowsById.get(subId)
      if (!before) return Promise.resolve(null)
      const patch = replayed.has(subId) ? opts.after?.[subId] : opts.mid?.[subId]
      return Promise.resolve(patch === null || patch === undefined ? before : { ...before, ...patch })
    },
    applyGrace: (subId, grace) => {
      if (opts.graceError) return Promise.reject(opts.graceError)
      graces.push({ subId, grace })
      return Promise.resolve()
    },
    hasRecentLog: (subId, kind, action) => {
      const v = (action !== undefined ? opts.recent?.[`${subId}:${kind}:${action}`] : undefined) ?? opts.recent?.[`${subId}:${kind}`]
      if (v instanceof Error) return Promise.reject(v)
      return Promise.resolve(v ?? false)
    },
    log: (entry) => {
      logs.push(entry)
      return Promise.resolve()
    },
    nowMs: () => clock.ms,
  }
  return {
    deps, stripeCalls, replays, graces, logs,
    seed: (rs) => { rs.forEach(r => rowsById.set(r.stripe_subscription_id as string, r)); return rs },
  }
}

const OPTS = { maxPerRun: 50, budgetMs: 40_000, includeBlocked: true }
const active = (iso: string): StripeSubscriptionView => ({ status: 'active', current_period_end: SEC(iso) })

// ── convergência ─────────────────────────────────────────────────────────────────────────────
Deno.test('run - divergência corrigida de verdade: reenvia, relê, converge e registra "corrigida"', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: { status: 'past_due', current_period_end: NEXT } },
  })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.replayed, 1)
  assertEquals(s.not_converged, 0)
  assertEquals(h.replays.length, 1)
  assertEquals(h.replays[0].type, 'customer.subscription.updated')
  assertEquals(h.logs.length, 1)
  assertEquals(h.logs[0].context.kind, 'corrected')
  assertEquals(h.logs[0].severity, 'warning')
})

Deno.test('run - webhook responde 200 mas NÃO mudou nada (price desconhecido, linha ausente): NÃO diz "corrigida", loga falha', async () => {
  const h = harness({ stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } }, after: { sub_A: null } })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.replayed, 0)
  assertEquals(s.not_converged, 1)
  assertEquals(h.logs.length, 1)
  assertEquals(h.logs[0].context.kind, 'failure')
  assertEquals(h.logs[0].severity, 'error')
})

Deno.test('run - falha recente de não convergência bloqueia novo reenvio por 24 h (sem loop a cada 30 min)', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: null },
    recent: { 'sub_A:failure': true },
  })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.skipped_recent, 1)
  assertEquals(h.logs.length, 0)
})

Deno.test('run - erro ao consultar a dedup de falha é tratado como "recente" (nunca arrisca um loop de reenvio)', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    recent: { 'sub_A:failure': new Error('db fora') },
  })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.skipped_recent, 1)
})

Deno.test('run - webhook recusa o reenvio por erro DETERMINÍSTICO (HTTP 400, ex.: segredo da assinatura errado): falha com trava de 24 h', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    replayResult: { ok: false, status: 400, detail: 'Webhook Error' },
  })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.errors, 1)
  assertEquals(h.logs[0].context.kind, 'failure')
})

Deno.test('run - webhook recusa o reenvio por erro TRANSITÓRIO (HTTP 500/503/429): kind "transient" (trava curta), não "failure" de 24 h', async () => {
  for (const status of [500, 503, 429, 408]) {
    const h = harness({
      stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
      replayResult: { ok: false, status, detail: 'indisponivel' },
    })
    const rows = h.seed([row()])
    const s = await runReconciliation(h.deps, rows, NOW, OPTS)
    assertEquals(s.errors, 1, `HTTP ${status}`)
    assertEquals(h.logs[0].context.kind, 'transient', `HTTP ${status}`)
    assertEquals(h.logs[0].severity, 'error')
  }
})

Deno.test('run - falha transitória recente (2 h) impede o reenvio na mesma ação; sem ela o reenvio volta a acontecer', async () => {
  const stripe = { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } } as const
  const locked = harness({ stripe: { ...stripe }, after: { sub_A: { status: 'past_due', current_period_end: NEXT } }, recent: { 'sub_A:transient': true } })
  const s1 = await runReconciliation(locked.deps, locked.seed([row()]), NOW, OPTS)
  assertEquals(locked.replays.length, 0)
  assertEquals(s1.skipped_recent, 1)

  const free = harness({ stripe: { ...stripe }, after: { sub_A: { status: 'past_due', current_period_end: NEXT } } })
  const s2 = await runReconciliation(free.deps, free.seed([row()]), NOW, OPTS)
  assertEquals(free.replays.length, 1)
  assertEquals(s2.replayed, 1)
})

Deno.test('run - a trava de falha é POR AÇÃO: falha antiga de replay_updated não segura um replay_deleted novo', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'canceled', current_period_end: SEC(OLD) } },
    after: { sub_A: { status: 'canceled' } },
    recent: { 'sub_A:failure:replay_updated': true },
  })
  const s = await runReconciliation(h.deps, h.seed([row()]), NOW, OPTS)
  assertEquals(h.replays.length, 1)
  assertEquals(h.replays[0].type, 'customer.subscription.deleted')
  assertEquals(s.replayed, 1)
})

Deno.test('run - a trava de falha vale para a MESMA ação (replay_updated)', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    recent: { 'sub_A:failure:replay_updated': true },
  })
  const s = await runReconciliation(h.deps, h.seed([row()]), NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.skipped_recent, 1)
})

// ── corrida entre a decisão e o reenvio ──────────────────────────────────────────────────────
// O `updated` do webhook grava status e zera a carência SEM condição: se um reembolso (unpaid) ou uma disputa
// (past_due sem carência) bloqueou a linha depois de ela ter sido lida, reenviar desfaria o bloqueio de propósito.
Deno.test('run - reembolso/disputa bloqueou a linha ENTRE a leitura e o reenvio: NÃO reenvia (não desfaz o bloqueio)', async () => {
  const h = harness({
    stripe: { sub_A: active(NEXT) },
    mid: { sub_A: { status: 'unpaid' } },
  })
  const s = await runReconciliation(h.deps, h.seed([row()]), NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.changed_meanwhile, 1)
  assertEquals(s.replayed, 0)
  assertEquals(h.logs.length, 0)
})

Deno.test('run - webhook real chegou no intervalo (linha já convergiu): não reenvia', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    mid: { sub_A: { status: 'past_due', current_period_end: NEXT } },
  })
  const s = await runReconciliation(h.deps, h.seed([row()]), NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.changed_meanwhile, 1)
})

Deno.test('run - linha mexida há menos de 10 min no intervalo (webhook em andamento): não reenvia', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    mid: { sub_A: { updated_at: '2026-10-10T11:55:00.000Z' } }, // 5 min antes de NOW
  })
  const s = await runReconciliation(h.deps, h.seed([row()]), NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.changed_meanwhile, 1)
})

Deno.test('run - linha sumiu no intervalo: não reenvia', async () => {
  const h = harness({ stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } } })
  const rows = [row()] // não semeada: a releitura devolve null
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.changed_meanwhile, 1)
})

Deno.test('run - a releitura pré-reenvio falhar vira erro da linha (kind "error"), sem reenviar', async () => {
  const h = harness({ stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } } })
  const rows = h.seed([row()])
  const deps = { ...h.deps, reloadRow: () => Promise.reject(new Error('db fora')) }
  const s = await runReconciliation(deps, rows, NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.errors, 1)
  assertEquals(h.logs[0].context.kind, 'error')
})

// ── só no sentido seguro ─────────────────────────────────────────────────────────────────────
Deno.test('run - banco bloqueado + Stripe ativo: SÓ alerta, nunca reenvia nada', async () => {
  const h = harness({ stripe: { sub_B: active(NEXT) } })
  const rows = h.seed([row({ stripe_subscription_id: 'sub_B', status: 'unpaid', current_period_end: NEXT })])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.replays.length, 0)
  assertEquals(s.alerts, 1)
  assertEquals(h.logs[0].context.kind, 'alert')
})

Deno.test('run - alerta recente: não consulta o Stripe de novo nem repete o alerta (1 por dia por assinatura)', async () => {
  const h = harness({ stripe: { sub_B: active(NEXT) }, recent: { 'sub_B:alert': true } })
  const rows = h.seed([row({ stripe_subscription_id: 'sub_B', status: 'unpaid', current_period_end: NEXT })])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.stripeCalls.length, 0)
  assertEquals(s.skipped_recent, 1)
  assertEquals(h.logs.length, 0)
})

Deno.test('run - erro na dedup do ALERTA não impede o alerta (ruído é melhor que silêncio)', async () => {
  const h = harness({ stripe: { sub_B: active(NEXT) }, recent: { 'sub_B:alert': new Error('db fora') } })
  const rows = h.seed([row({ stripe_subscription_id: 'sub_B', status: 'unpaid', current_period_end: NEXT })])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.alerts, 1)
})

Deno.test('run - Stripe cancelou: reenvia subscription.deleted e confere que o banco ficou canceled', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'canceled', current_period_end: SEC(OLD) } },
    after: { sub_A: { status: 'canceled' } },
  })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.replays[0].type, 'customer.subscription.deleted')
  assertEquals(s.replayed, 1)
})

// ── prioridade e orçamento ───────────────────────────────────────────────────────────────────
Deno.test('run - ordem: pagas vencidas ANTES das bloqueadas, mesmo com a bloqueada mais antiga e teto de 1 (sem starvation)', async () => {
  const h = harness({ stripe: { sub_PAID: active(NEXT), sub_BLOCKED: active(NEXT) } })
  const rows = h.seed([
    row({ stripe_subscription_id: 'sub_BLOCKED', status: 'past_due', updated_at: '2026-09-01T00:00:00.000Z' }),
    row({ stripe_subscription_id: 'sub_PAID', status: 'active', current_period_end: OLD, updated_at: '2026-10-05T00:00:00.000Z' }),
  ])
  await runReconciliation(h.deps, rows, NOW, { ...OPTS, maxPerRun: 1 })
  assertEquals(h.stripeCalls, ['sub_PAID'])
})

Deno.test('run - pagas vencidas há mais tempo primeiro', async () => {
  const h = harness({ stripe: { sub_1: active(NEXT), sub_2: active(NEXT) } })
  const rows = h.seed([
    row({ stripe_subscription_id: 'sub_2', current_period_end: OLD2 }),
    row({ stripe_subscription_id: 'sub_1', current_period_end: OLD }),
  ])
  await runReconciliation(h.deps, rows, NOW, { ...OPTS, maxPerRun: 5 })
  assertEquals(h.stripeCalls[0], 'sub_1')
})

Deno.test('run - includeBlocked=false pula as bloqueadas (cadência de poucas vezes por dia) e nem chama o Stripe', async () => {
  const h = harness({ stripe: { sub_B: active(NEXT) } })
  const rows = h.seed([row({ stripe_subscription_id: 'sub_B', status: 'past_due' })])
  const s = await runReconciliation(h.deps, rows, NOW, { ...OPTS, includeBlocked: false })
  assertEquals(h.stripeCalls.length, 0)
  assertEquals(s.candidates, 0)
})

Deno.test('run - orçamento de tempo estourado: para ANTES da próxima linha e devolve o resumo (nada de worker morto sem log)', async () => {
  const h = harness({ stripe: { sub_1: active(NEXT), sub_2: active(NEXT), sub_3: active(NEXT) }, stepMs: 25_000 })
  const rows = h.seed([
    row({ stripe_subscription_id: 'sub_1', current_period_end: '2026-10-01T00:00:00.000Z' }),
    row({ stripe_subscription_id: 'sub_2', current_period_end: '2026-10-02T00:00:00.000Z' }),
    row({ stripe_subscription_id: 'sub_3', current_period_end: '2026-10-03T00:00:00.000Z' }),
  ])
  const s = await runReconciliation(h.deps, rows, NOW, { ...OPTS, budgetMs: 40_000 })
  assertEquals(s.truncated, true)
  assertEquals(h.stripeCalls, ['sub_1', 'sub_2']) // a 3ª não começa: já passaram 50 s > 40 s
})

Deno.test('run - dentro do orçamento nada é truncado', async () => {
  const h = harness({ stripe: { sub_1: active(NEXT), sub_2: active(NEXT) }, stepMs: 5_000 })
  const rows = h.seed([
    row({ stripe_subscription_id: 'sub_1', current_period_end: '2026-10-01T00:00:00.000Z' }),
    row({ stripe_subscription_id: 'sub_2', current_period_end: '2026-10-02T00:00:00.000Z' }),
  ])
  const s = await runReconciliation(h.deps, rows, NOW, { ...OPTS, budgetMs: 40_000 })
  assertEquals(s.truncated, false)
  assertEquals(h.stripeCalls.length, 2)
})

// ── isolamento ───────────────────────────────────────────────────────────────────────────────
Deno.test('run - erro numa assinatura (Stripe fora do ar) não derruba as demais e não bloqueia reenvios futuros', async () => {
  const h = harness({
    stripe: { sub_1: new Error('stripe 500'), sub_2: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_2: { status: 'past_due', current_period_end: NEXT } },
  })
  const rows = h.seed([
    row({ stripe_subscription_id: 'sub_1', current_period_end: '2026-10-01T00:00:00.000Z' }),
    row({ stripe_subscription_id: 'sub_2', current_period_end: '2026-10-02T00:00:00.000Z' }),
  ])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.errors, 1)
  assertEquals(s.replayed, 1)
  const errLog = h.logs.find(l => l.context.subscription_id === 'sub_1')
  assertEquals(errLog?.context.kind, 'error') // 'error' NÃO é 'failure': não trava o reenvio quando o Stripe voltar
})

// ── carência do past_due ─────────────────────────────────────────────────────────────────────
Deno.test('run - Stripe past_due com o banco ativo: após o reenvio devolve a carência normal (período antigo + 3 dias)', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: { status: 'past_due', current_period_end: NEXT } },
  })
  const rows = h.seed([row({ current_period_end: OLD2 })]) // 09/10 11:00 → carência até 12/10 11:00
  await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.graces, [{ subId: 'sub_A', grace: '2026-10-12T11:00:00.000Z' }])
})

Deno.test('run - past_due com o período antigo velho demais: sem carência (fica bloqueado, como no fluxo normal)', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: { status: 'past_due', current_period_end: NEXT } },
  })
  const rows = h.seed([row({ current_period_end: OLD })]) // 04/10 + 3 dias = 07/10: passou
  await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.graces.length, 0)
})

Deno.test('run - carência só no past_due: outros reenvios (período novo, cancelado) nunca mexem na carência', async () => {
  const h = harness({
    stripe: { sub_A: active(NEXT), sub_B: { status: 'canceled', current_period_end: SEC(OLD) } },
    after: { sub_A: { current_period_end: NEXT }, sub_B: { status: 'canceled' } },
  })
  const rows = h.seed([row({ current_period_end: OLD2 }), row({ stripe_subscription_id: 'sub_B', current_period_end: OLD2 })])
  await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(h.graces.length, 0)
})

Deno.test('run - gravar a carência falhar NÃO esconde a correção: registra "corrected" com severidade error e grace_applied=false', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: { status: 'past_due', current_period_end: NEXT } },
    graceError: new Error('db fora'),
  })
  const s = await runReconciliation(h.deps, h.seed([row({ current_period_end: OLD2 })]), NOW, OPTS)
  assertEquals(s.replayed, 1)
  assertEquals(s.errors, 1)
  assertEquals(h.logs.length, 1)
  assertEquals(h.logs[0].context.kind, 'corrected')
  assertEquals(h.logs[0].severity, 'error')
  assertEquals(h.logs[0].context.grace_applied, false)
})

Deno.test('run - carência gravada: o log "corrected" registra grace_applied=true', async () => {
  const h = harness({
    stripe: { sub_A: { status: 'past_due', current_period_end: SEC(NEXT) } },
    after: { sub_A: { status: 'past_due', current_period_end: NEXT } },
  })
  await runReconciliation(h.deps, h.seed([row({ current_period_end: OLD2 })]), NOW, OPTS)
  assertEquals(h.logs[0].context.grace_applied, true)
  assertEquals(h.logs[0].severity, 'warning')
})

// ── orçamento considera o pior caso de UMA linha ─────────────────────────────────────────────
Deno.test('run - orçamento com pior caso por linha: não começa uma linha que pode passar do limite (50 s − 30 s por linha)', async () => {
  const stripe: Record<string, StripeSubscriptionView> = {}
  const rows: ReconcileRow[] = []
  for (let i = 1; i <= 6; i++) {
    stripe[`sub_${i}`] = active(NEXT)
    rows.push(row({ stripe_subscription_id: `sub_${i}`, current_period_end: `2026-10-0${i}T00:00:00.000Z` }))
  }
  const h = harness({ stripe, stepMs: 8_000 })
  const s = await runReconciliation(h.deps, h.seed(rows), NOW, { ...OPTS, budgetMs: 50_000, rowWorstCaseMs: 30_000 })
  // início das linhas: 0, 8, 16 s (ok: +30 ≤ 50); a 4ª começaria em 24 s (24 + 30 = 54 > 50): para antes.
  assertEquals(h.stripeCalls.length, 3)
  assertEquals(s.truncated, true)
})

// ── disjuntor: Stripe fora do ar não vira 50 linhas de erro por execução ─────────────────────
Deno.test('run - 3 erros SEGUIDOS (Stripe fora do ar / chave revogada): aborta a execução em vez de logar 1 erro por linha', async () => {
  const stripe: Record<string, Error> = {}
  const rows: ReconcileRow[] = []
  for (let i = 1; i <= 6; i++) {
    stripe[`sub_${i}`] = new Error('401 chave invalida')
    rows.push(row({ stripe_subscription_id: `sub_${i}`, current_period_end: `2026-10-0${i}T00:00:00.000Z` }))
  }
  const h = harness({ stripe })
  const s = await runReconciliation(h.deps, h.seed(rows), NOW, OPTS)
  assertEquals(h.stripeCalls.length, 3)
  assertEquals(s.errors, 3)
  assertEquals(s.aborted_after_errors, true)
  assertEquals(h.logs.length, 3)
})

Deno.test('run - erros NÃO seguidos (um sucesso no meio zera a contagem): não aborta', async () => {
  const stripe: Record<string, StripeSubscriptionView | Error> = {
    sub_1: new Error('x'), sub_2: new Error('x'), sub_3: active(NEXT), sub_4: new Error('x'), sub_5: new Error('x'),
  }
  const rows: ReconcileRow[] = []
  for (let i = 1; i <= 5; i++) rows.push(row({ stripe_subscription_id: `sub_${i}`, current_period_end: `2026-10-0${i}T00:00:00.000Z` }))
  const h = harness({ stripe })
  const s = await runReconciliation(h.deps, h.seed(rows), NOW, OPTS)
  assertEquals(h.stripeCalls.length, 5)
  assertEquals(s.errors, 4)
  assertEquals(s.aborted_after_errors, false)
})

Deno.test('run - sem divergência: nada a fazer, nada logado', async () => {
  const h = harness({ stripe: { sub_A: active(OLD) } })
  const rows = h.seed([row()])
  const s = await runReconciliation(h.deps, rows, NOW, OPTS)
  assertEquals(s.in_sync, 1)
  assertEquals(h.logs.length, 0)
  assertEquals(h.replays.length, 0)
})
