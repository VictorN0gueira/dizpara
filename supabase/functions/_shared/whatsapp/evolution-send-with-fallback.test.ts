import { assertEquals, assertRejects } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendEvolutionWithDigitFallback } from './evolution-send-with-fallback.ts'

// Reproduz o comportamento REAL da Web API Response (confirmado ao vivo em Deno,
// nao so por documentacao): ler `.text()` duas vezes na mesma instancia sem
// `.clone()` no meio lanca `TypeError` ("Body already consumed"); `.clone()`
// so funciona ANTES do corpo ser lido -- depois de usado, `.clone()` tambem
// lanca. Cada instancia (original e clone) tem seu proprio estado "usado"
// independente, entao ler o clone nao consome o original.
//
// O mock antigo (closure burra que so devolvia `body` sempre, sem checar
// reuso) deixava passar um bug real: se `sendEvolutionWithDigitFallback`
// lesse `res.text()` direto (sem `.clone()`) pra classificar o erro, os 5
// testes originais continuariam passando 100% -- so um motor de verdade lendo
// `fallback.res.text()` depois (pra montar a mensagem de erro) quebraria em
// producao com `TypeError: Body already consumed`.
function fakeResponse(ok: boolean, status: number, body: string): Response {
  let used = false
  return {
    ok, status,
    get bodyUsed() { return used },
    text: async () => {
      if (used) {
        throw new TypeError('Body already consumed')
      }
      used = true
      return body
    },
    clone(): Response {
      if (used) {
        throw new TypeError('Body is unusable')
      }
      return fakeResponse(ok, status, body)
    },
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

Deno.test('sendEvolutionWithDigitFallback - res devolvido continua legivel pelo motor chamador (prova que .clone() protegeu o original)', async () => {
  // Simula o uso real que os motores (trigger-processor, flow-processor, etc.,
  // proximas tarefas) vao fazer com o resultado: `if (!fallback.res.ok) throw
  // Object.assign(new Error(await fallback.res.text()), ...)`. Cenario:
  // invalid_number no envio original E no fallback -- exatamente o caso em que
  // `sendEvolutionWithDigitFallback` devolve a resposta ORIGINAL (`res`), que já
  // teve o corpo inspecionado internamente via `res.clone().text()` pra
  // classificar o erro. Com o mock reforçado, se a implementação alguma hora
  // trocar `res.clone().text()` por `res.text()` direto, esta leitura aqui
  // lançaria `TypeError: Body already consumed` -- e SÓ este teste pegaria isso
  // (os outros 4 não leem `result.res.text()` depois de receber o resultado).
  const errorBody = JSON.stringify({ response: { message: [{ exists: false }] } })
  const sendFn = async (_n: string) => fakeResponse(false, 400, errorBody)
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(result.usedFallback, false)
  assertEquals(result.res.ok, false)

  const bodyText = await result.res.text()
  assertEquals(bodyText, errorBody)

  // Confirma tambem que o proprio mock reforçado bate com o comportamento real
  // do Deno (validado ao vivo): reler a mesma instancia sem `.clone()` no meio
  // lanca. Isso garante que a prova acima (`await result.res.text()` funcionar)
  // não é coincidência de um mock frouxo, e sim de `.clone()` ter sido usado.
  await assertRejects(() => result.res.text(), TypeError)
})
