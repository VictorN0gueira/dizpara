import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  AiToolDbError,
  AiToolLogicalError,
  isLogicalToolError,
  runWithToolRetry,
  throwIfDbError,
} from './ai-tools-retry.ts'

function recordingSleep() {
  const sleeps: number[] = []
  return { sleeps, sleep: (ms: number) => { sleeps.push(ms); return Promise.resolve() } }
}

Deno.test('isLogicalToolError - AiToolLogicalError é lógico', () => {
  assert(isLogicalToolError(new AiToolLogicalError('campo fora da allowlist')))
})

Deno.test('isLogicalToolError - ERRCODEs de regra de negócio da spec são lógicos', () => {
  for (const code of ['22023', '23514', '42501']) {
    assert(isLogicalToolError(new AiToolDbError('rejeitado', code)), `código ${code} deveria ser lógico`)
  }
})

Deno.test('isLogicalToolError - 23505 (unique_violation) é lógico: repetir sempre dá o mesmo conflito de chave (achado da review, Task 22)', () => {
  assert(isLogicalToolError(new AiToolDbError('duplicado', '23505')))
})

Deno.test('isLogicalToolError - erro sem código, outro código ou erro de rede é transitório', () => {
  assert(!isLogicalToolError(new AiToolDbError('timeout', null)))
  assert(!isLogicalToolError(new AiToolDbError('statement timeout', '57014')))
  assert(!isLogicalToolError(new TypeError('fetch failed')))
})

Deno.test('throwIfDbError - sem erro não lança; código vazio vira null', () => {
  throwIfDbError(null)
  throwIfDbError(undefined)
  try {
    throwIfDbError({ message: 'fetch failed', code: '' })
    throw new Error('deveria ter lançado')
  } catch (err) {
    assert(err instanceof AiToolDbError)
    assertEquals(err.code, null)
  }
})

Deno.test('runWithToolRetry - sucesso de primeira não dorme', async () => {
  const { sleeps, sleep } = recordingSleep()
  assertEquals(await runWithToolRetry(() => Promise.resolve(42), { sleep }), 42)
  assertEquals(sleeps, [])
})

Deno.test('runWithToolRetry - erro lógico não é retentado', async () => {
  const { sleeps, sleep } = recordingSleep()
  let attempts = 0
  await assertRejects(
    () => runWithToolRetry(() => { attempts++; return Promise.reject(new AiToolDbError('status inválido', '23514')) }, { sleep }),
    AiToolDbError,
  )
  assertEquals(attempts, 1)
  assertEquals(sleeps, [])
})

Deno.test('runWithToolRetry - transitório retenta até 3x com backoff 300/800/1500 e relança', async () => {
  const { sleeps, sleep } = recordingSleep()
  let attempts = 0
  await assertRejects(
    () => runWithToolRetry(() => { attempts++; return Promise.reject(new AiToolDbError('connection reset', null)) }, { sleep }),
    AiToolDbError,
  )
  assertEquals(attempts, 4)
  assertEquals(sleeps, [300, 800, 1500])
})

Deno.test('runWithToolRetry - transitório que se resolve na 3a tentativa devolve o valor', async () => {
  const { sleeps, sleep } = recordingSleep()
  let attempts = 0
  const value = await runWithToolRetry(() => {
    attempts++
    return attempts < 3 ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve('ok')
  }, { sleep })
  assertEquals(value, 'ok')
  assertEquals(sleeps, [300, 800])
})
