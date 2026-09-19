import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendEvolutionWithDigitFallback } from './evolution-send-with-fallback.ts'

function fakeResponse(ok: boolean, status: number, body: string): Response {
  return {
    ok, status,
    clone() { return fakeResponse(ok, status, body) },
    text: async () => body,
  } as unknown as Response
}

Deno.test('sendEvolutionWithDigitFallback - sucesso direto nao tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => { calls++; return fakeResponse(true, 200, '{}') }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
  assertEquals(result.number, '5581987348633')
  assertEquals(result.res.ok, true)
})

Deno.test('sendEvolutionWithDigitFallback - invalid_number com candidato: retry funciona', async () => {
  const calledWith: string[] = []
  const sendFn = async (n: string) => {
    calledWith.push(n)
    if (n === '5581987348633') {
      return fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false, number: n }] } }))
    }
    return fakeResponse(true, 200, '{}')
  }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calledWith, ['5581987348633', '558187348633'])
  assertEquals(result.usedFallback, true)
  assertEquals(result.number, '558187348633')
  assertEquals(result.res.ok, true)
})

Deno.test('sendEvolutionWithDigitFallback - invalid_number mas fallback tambem falha: devolve resposta ORIGINAL', async () => {
  const sendFn = async (_n: string) =>
    fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false }] } }))
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(result.usedFallback, false)
  assertEquals(result.number, '5581987348633')
  assertEquals(result.res.ok, false)
})

Deno.test('sendEvolutionWithDigitFallback - erro que nao eh invalid_number nunca tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => { calls++; return fakeResponse(false, 500, 'Internal Server Error') }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
  assertEquals(result.res.status, 500)
})

Deno.test('sendEvolutionWithDigitFallback - numero sem candidato alternativo nunca tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => {
    calls++
    return fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false }] } }))
  }
  // 12 digitos (sem 9) -- alternateDigitCandidate devolve null pra esse formato.
  const result = await sendEvolutionWithDigitFallback('558187348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
})
