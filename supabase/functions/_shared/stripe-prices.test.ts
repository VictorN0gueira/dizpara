import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { SUBSCRIPTION_PRICES, PRICE_TO_PLAN } from './stripe-prices.ts'

Deno.test('PRICE_TO_PLAN - todo Price ID tem que estar na allowlist SUBSCRIPTION_PRICES', () => {
  const faltando = Object.keys(PRICE_TO_PLAN).filter((id) => !SUBSCRIPTION_PRICES.has(id))
  assertEquals(faltando, [], `Price IDs em PRICE_TO_PLAN mas fora de SUBSCRIPTION_PRICES: ${faltando.join(', ')}`)
})

Deno.test('PRICE_TO_PLAN - todo valor é um plano válido', () => {
  const validos = new Set(['basico', 'inicial', 'pro', 'business'])
  const invalidos = Object.entries(PRICE_TO_PLAN).filter(([, plano]) => !validos.has(plano))
  assertEquals(invalidos, [])
})
