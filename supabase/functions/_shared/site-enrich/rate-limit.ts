// Ritmo do worker de enriquecimento. Cada pedido a um site de TERCEIRO espera uma vaga no limitador global do projeto
// (check_rate_limit, migration 116 — contador atômico no Postgres; isolates Deno não compartilham memória, então um contador local
// não serviria quando várias invocações do worker rodam juntas). Duas chaves em uso: o ritmo total do worker e a cortesia por site
// (1 pedido por segundo por host: robots.txt + home + contato não martelam o mesmo servidor).
//
// Sem vaga até o tempo máximo, ou com o limitador fora do ar, o worker SEGUE (devolve 'timeout'/'error' para o chamador logar):
// travar a fila inteira esperando um limitador é pior que um pedido a mais. O mesmo critério do process-google-api-queue.

export interface RateLimitDeps {
  /** true se a chamada cabe na janela (e já a contabiliza); rejeita quando o limitador está fora do ar. */
  check: (key: string, max: number, windowSeconds: number) => Promise<boolean>
  sleep: (ms: number) => Promise<void>
  now: () => number
}

export type SlotResult = 'ok' | 'timeout' | 'error'

const DEFAULT_POLL_MS = 100
const DEFAULT_MAX_WAIT_MS = 5_000

export async function waitForSlot(
  deps: RateLimitDeps,
  key: string,
  max: number,
  windowSeconds: number,
  opts: { pollMs?: number; maxWaitMs?: number } = {},
): Promise<SlotResult> {
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS
  const deadline = deps.now() + (opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS)
  while (deps.now() < deadline) {
    let withinLimit: boolean
    try {
      withinLimit = await deps.check(key, max, windowSeconds)
    } catch {
      return 'error'
    }
    if (withinLimit) return 'ok'
    await deps.sleep(pollMs)
  }
  return 'timeout'
}
