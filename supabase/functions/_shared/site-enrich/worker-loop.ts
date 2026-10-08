// Laço do worker `enrich-lead-website`: reivindica lotes da fila e processa as linhas EM PARALELO (sites diferentes, o ritmo global e a
// cortesia por host ficam no fetchPage) até a fila esvaziar ou o orçamento de tempo acabar. O runtime de Edge Functions mata a
// requisição aos 60 s sem log, então a invocação termina SOZINHA: não começa lote novo depois de `startBudgetMs` e manda a linha
// parar de pedir páginas extras depois de `extraPageBudgetMs` (um pedido em andamento ainda leva até 10 s para expirar).
// Quem chama (cron a cada minuto) reinvoca enquanto houver trabalho devido.

import type { ClaimedRow, RowResult } from './worker-run.ts'

export interface LoopDeps {
  claim: (batchSize: number) => Promise<ClaimedRow[]>
  processRow: (row: ClaimedRow, canContinue: () => boolean) => Promise<RowResult>
  now: () => number
}

export interface LoopOptions {
  batchSize: number
  /** depois deste tempo desde o início, não reivindica lote novo. */
  startBudgetMs: number
  /** depois deste tempo desde o início, `canContinue` passa a devolver false. */
  extraPageBudgetMs: number
}

export interface LoopSummary {
  claimed: number
  settled: number
  unsettled: number
  batches: number
  stoppedBy: 'empty' | 'budget'
}

export async function runWorkerLoop(deps: LoopDeps, opts: LoopOptions): Promise<LoopSummary> {
  const start = deps.now()
  const canContinue = () => deps.now() - start < opts.extraPageBudgetMs
  const summary: LoopSummary = { claimed: 0, settled: 0, unsettled: 0, batches: 0, stoppedBy: 'budget' }

  while (deps.now() - start < opts.startBudgetMs) {
    const rows = await deps.claim(opts.batchSize)
    if (rows.length === 0) {
      summary.stoppedBy = 'empty'
      return summary
    }
    summary.batches++
    summary.claimed += rows.length

    const results = await Promise.allSettled(rows.map((row) => deps.processRow(row, canContinue)))
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.settled) summary.settled++
      else summary.unsettled++
    }
  }
  return summary
}
