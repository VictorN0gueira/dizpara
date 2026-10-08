import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { waitForSlot, type RateLimitDeps } from './rate-limit.ts'

// Ritmo do worker de enriquecimento: espera uma vaga no limitador global (check_rate_limit, migration 116) antes de cada pedido a um
// site de terceiro. Com o limitador fora do ar o worker segue (a fila já depende do mesmo banco) e avisa pelo retorno.

function fake(script: Array<boolean | Error>) {
  let t = 0
  const calls: Array<[string, number, number]> = []
  const sleeps: number[] = []
  let i = 0
  const deps: RateLimitDeps = {
    check: (key, max, windowSeconds) => {
      calls.push([key, max, windowSeconds])
      const step = script[Math.min(i++, script.length - 1)]
      return step instanceof Error ? Promise.reject(step) : Promise.resolve(step)
    },
    sleep: (ms) => { sleeps.push(ms); t += ms; return Promise.resolve() },
    now: () => t,
  }
  return { deps, calls, sleeps }
}

Deno.test('vaga livre: devolve ok sem dormir e repassa chave, teto e janela', async () => {
  const { deps, calls, sleeps } = fake([true])
  assertEquals(await waitForSlot(deps, 'enrich-website-worker', 10, 1), 'ok')
  assertEquals(calls, [['enrich-website-worker', 10, 1]])
  assertEquals(sleeps, [])
})

Deno.test('limite estourado duas vezes e depois livre: espera o intervalo de poll entre as tentativas', async () => {
  const { deps, sleeps } = fake([false, false, true])
  assertEquals(await waitForSlot(deps, 'k', 1, 1, { pollMs: 100 }), 'ok')
  assertEquals(sleeps, [100, 100])
})

Deno.test('limite que nunca libera: desiste no tempo máximo (timeout) em vez de travar o worker', async () => {
  const { deps, sleeps } = fake([false])
  assertEquals(await waitForSlot(deps, 'k', 1, 1, { pollMs: 100, maxWaitMs: 1_000 }), 'timeout')
  assertEquals(sleeps.length, 10)
})

Deno.test('limitador fora do ar (erro): não trava — devolve error uma única vez, sem laço', async () => {
  const { deps, calls, sleeps } = fake([new Error('rpc down')])
  assertEquals(await waitForSlot(deps, 'k', 1, 1), 'error')
  assertEquals(calls.length, 1)
  assertEquals(sleeps, [])
})
