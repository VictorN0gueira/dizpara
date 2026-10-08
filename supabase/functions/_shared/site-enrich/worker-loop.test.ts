import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { runWorkerLoop, type LoopDeps } from './worker-loop.ts'
import type { ClaimedRow, RowResult } from './worker-run.ts'

// Laço do worker `enrich-lead-website`: reivindica lotes e processa as linhas EM PARALELO até acabar a fila ou o orçamento de tempo
// (o runtime mata a requisição aos 60 s, então a invocação precisa terminar sozinha). Tudo injetado: claim, processRow e o relógio.

const mkRow = (n: number): ClaimedRow =>
  ({ queue_id: `q${n}`, org_id: 'o', lead_id: `l${n}`, website: `https://s${n}.com.br`, attempts: 1, max_attempts: 3 })
const settledResult = (settled = true): RowResult =>
  ({ settled, args: { queueId: 'x', attempt: 1, outcome: 'done', reason: null, contacts: null, pages: 1, bytes: 1, durationMs: 1 } })

const OPTS = { batchSize: 5, startBudgetMs: 25_000, extraPageBudgetMs: 35_000 }

function fake(batches: ClaimedRow[][], batchCostMs = 10_000, processImpl?: LoopDeps['processRow']) {
  let t = 0
  let call = 0
  const claimSizes: number[] = []
  const processed: string[] = []
  const deps: LoopDeps = {
    claim: (n) => { claimSizes.push(n); return Promise.resolve(batches[call++] ?? []) },
    processRow: processImpl ?? (async (row) => { processed.push(row.queue_id); t += batchCostMs; return settledResult() }),
    now: () => t,
  }
  return { deps, claimSizes, processed, clock: () => t }
}

Deno.test('fila vazia: uma única tentativa de claim e encerra por empty', async () => {
  const { deps, claimSizes } = fake([[]])
  assertEquals(await runWorkerLoop(deps, OPTS), { claimed: 0, settled: 0, unsettled: 0, batches: 0, stoppedBy: 'empty' })
  assertEquals(claimSizes, [5])
})

Deno.test('processa os lotes até a fila esvaziar e conta o que o banco aceitou', async () => {
  const { deps, processed } = fake([[mkRow(1), mkRow(2)], [mkRow(3)], []], 1_000)
  const r = await runWorkerLoop(deps, OPTS)
  assertEquals(processed.sort(), ['q1', 'q2', 'q3'])
  assertEquals([r.claimed, r.settled, r.unsettled, r.batches, r.stoppedBy], [3, 3, 0, 2, 'empty'])
})

Deno.test('orçamento de início esgotado: NÃO reivindica novo lote (a invocação precisa terminar antes dos 60 s do runtime)', async () => {
  // cada lote custa 10 s: começa em 0 e em 10 s e em 20 s; aos 30 s passou dos 25 s e para, mesmo com fila sobrando
  const { deps, claimSizes } = fake([[mkRow(1)], [mkRow(2)], [mkRow(3)], [mkRow(4)], [mkRow(5)]], 10_000)
  const r = await runWorkerLoop(deps, OPTS)
  assertEquals([r.batches, r.stoppedBy], [3, 'budget'])
  assertEquals(claimSizes.length, 3)
})

Deno.test('as linhas do lote rodam em paralelo (todas começam antes de qualquer uma terminar)', async () => {
  const order: string[] = []
  const { deps } = fake([[mkRow(1), mkRow(2), mkRow(3)], []], 0, async (row) => {
    order.push(`start:${row.queue_id}`)
    await Promise.resolve()
    order.push(`end:${row.queue_id}`)
    return settledResult()
  })
  await runWorkerLoop(deps, OPTS)
  assertEquals(order.slice(0, 3), ['start:q1', 'start:q2', 'start:q3'])
})

Deno.test('uma linha que rejeita não derruba as outras e conta como unsettled', async () => {
  const { deps } = fake([[mkRow(1), mkRow(2)], []], 0, (row) => row.queue_id === 'q1' ? Promise.reject(new Error('x')) : Promise.resolve(settledResult()))
  const r = await runWorkerLoop(deps, OPTS)
  assertEquals([r.claimed, r.settled, r.unsettled], [2, 1, 1])
})

Deno.test('settled=false (banco recusou o settle) conta como unsettled', async () => {
  const { deps } = fake([[mkRow(1)], []], 0, () => Promise.resolve(settledResult(false)))
  const r = await runWorkerLoop(deps, OPTS)
  assertEquals([r.settled, r.unsettled], [0, 1])
})

Deno.test('canContinue entregue à linha vira false depois do orçamento de páginas extras', async () => {
  const seen: boolean[] = []
  let t = 0
  const deps: LoopDeps = {
    claim: (() => { let n = 0; return () => Promise.resolve(n++ === 0 ? [mkRow(1)] : []) })(),
    processRow: (_row, canContinue) => { seen.push(canContinue()); t = 36_000; seen.push(canContinue()); return Promise.resolve(settledResult()) },
    now: () => t,
  }
  await runWorkerLoop(deps, OPTS)
  assertEquals(seen, [true, false])
})

Deno.test('claim que falha (banco fora) propaga o erro — o handler responde 500 em vez de fingir que processou', async () => {
  const deps: LoopDeps = { claim: () => Promise.reject(new Error('db down')), processRow: () => Promise.resolve(settledResult()), now: () => 0 }
  await assertRejects(() => runWorkerLoop(deps, OPTS), Error, 'db down')
  assert(true)
})
