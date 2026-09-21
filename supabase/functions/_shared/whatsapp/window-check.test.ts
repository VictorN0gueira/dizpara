// supabase/functions/_shared/whatsapp/window-check.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabase(sentAt: string | null): any {
  return {
    from() {
      return {
        select() { return this },
        eq() { return this },
        order() { return this },
        limit() { return this },
        maybeSingle: () => Promise.resolve({ data: sentAt ? { sent_at: sentAt } : null, error: null }),
      }
    },
  }
}

// deno-lint-ignore no-explicit-any
function fakeSupabaseWithError(message: string): any {
  return {
    from() {
      return {
        select() { return this },
        eq() { return this },
        order() { return this },
        limit() { return this },
        maybeSingle: () => Promise.resolve({ data: null, error: { message } }),
      }
    },
  }
}

Deno.test('isWithin24hWindow - true quando ultima inbound foi ha 1 hora', async () => {
  const oneHourAgo = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
  const result = await isWithin24hWindow(fakeSupabase(oneHourAgo), 'inst-1', '5581999999999')
  assertEquals(result, true)
})

Deno.test('isWithin24hWindow - false quando ultima inbound foi ha 25 horas', async () => {
  const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  const result = await isWithin24hWindow(fakeSupabase(twentyFiveHoursAgo), 'inst-1', '5581999999999')
  assertEquals(result, false)
})

Deno.test('isWithin24hWindow - false quando nunca houve mensagem inbound', async () => {
  const result = await isWithin24hWindow(fakeSupabase(null), 'inst-1', '5581999999999')
  assertEquals(result, false)
})

Deno.test('isWithin24hWindow - dentro do limite (23h59) ainda conta como aberta', async () => {
  const justInside = new Date(Date.now() - (24 * 60 * 60 * 1000 - 60_000)).toISOString() // 1 min dentro do limite
  const result = await isWithin24hWindow(fakeSupabase(justInside), 'inst-1', '5581999999999')
  assertEquals(result, true)
})

Deno.test('isWithin24hWindow - falha aberto quando a query da erro (nao vira falha permanente/sem-retry)', async () => {
  // Achado real de revisão de segurança: erro descartado silenciosamente
  // fazia um blip transitório de rede/DB virar outside_24h_window (erro
  // PERMANENTE, sem retry) pra um envio que a Meta aceitaria de verdade.
  const result = await isWithin24hWindow(fakeSupabaseWithError('connection reset'), 'inst-1', '5581999999999')
  assertEquals(result, true)
})
