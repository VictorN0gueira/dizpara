import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logError } from './log-error.ts'

function fakeSupabase(insertResult: { error: unknown }) {
  const calls: unknown[] = []
  return {
    client: {
      from(_table: string) {
        return {
          insert: (row: unknown) => {
            calls.push(row)
            return Promise.resolve(insertResult)
          },
        }
      },
      // deno-lint-ignore no-explicit-any
    } as any,
    calls,
  }
}

Deno.test('logError - grava function_name, mensagem e severidade default', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, { functionName: 'test-fn', error: new Error('deu ruim') })
  assertEquals(calls.length, 1)
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.function_name, 'test-fn')
  assertEquals(row.error_message, 'deu ruim')
  assertEquals(row.severity, 'error')
})

Deno.test('logError - erro nao-Error vira string', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, { functionName: 'test-fn', error: 'string crua' })
  assertEquals((calls[0] as Record<string, unknown>).error_message, 'string crua')
})

Deno.test('logError - trunca mensagem em 2000 caracteres', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  const longMsg = 'x'.repeat(3000)
  await logError(client, { functionName: 'test-fn', error: new Error(longMsg) })
  assertEquals(((calls[0] as Record<string, unknown>).error_message as string).length, 2000)
})

Deno.test('logError - nunca lanca mesmo se o insert falhar', async () => {
  const { client } = fakeSupabase({ error: { message: 'db fora do ar' } })
  await logError(client, { functionName: 'test-fn', error: new Error('x') })
  // se chegou aqui sem throw, passou
})

Deno.test('logError - grava org_id e context quando fornecidos', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logError(client, {
    functionName: 'test-fn',
    error: new Error('x'),
    orgId: 'org-1',
    context: { step: 'envio' },
    severity: 'warning',
  })
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.org_id, 'org-1')
  assertEquals(row.error_context, { step: 'envio' })
  assertEquals(row.severity, 'warning')
})
