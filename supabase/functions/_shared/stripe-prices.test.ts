import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { SUBSCRIPTION_PRICES, PRICE_TO_PLAN, CURRENT_SELLABLE_PRICES } from './stripe-prices.ts'

Deno.test('PRICE_TO_PLAN - todo Price ID tem que estar na allowlist SUBSCRIPTION_PRICES', () => {
  const faltando = Object.keys(PRICE_TO_PLAN).filter((id) => !SUBSCRIPTION_PRICES.has(id))
  assertEquals(faltando, [], `Price IDs em PRICE_TO_PLAN mas fora de SUBSCRIPTION_PRICES: ${faltando.join(', ')}`)
})

Deno.test('PRICE_TO_PLAN - todo valor é um plano válido', () => {
  const validos = new Set(['basico', 'inicial', 'pro', 'business'])
  const invalidos = Object.entries(PRICE_TO_PLAN).filter(([, plano]) => !validos.has(plano))
  assertEquals(invalidos, [])
})

Deno.test('PRICE_TO_PLAN - todo Price ID da allowlist tem plano mapeado', () => {
  const semPlano = [...SUBSCRIPTION_PRICES].filter((id) => !(id in PRICE_TO_PLAN))
  assertEquals(semPlano, [], `Price IDs em SUBSCRIPTION_PRICES mas sem entrada em PRICE_TO_PLAN: ${semPlano.join(', ')}`)
})

Deno.test('CURRENT_SELLABLE_PRICES - achado HIGH H1 2026-10-02: todo price vendável é subconjunto de SUBSCRIPTION_PRICES', () => {
  const foraDoHistorico = [...CURRENT_SELLABLE_PRICES].filter((id) => !SUBSCRIPTION_PRICES.has(id))
  assertEquals(foraDoHistorico, [], `Price IDs em CURRENT_SELLABLE_PRICES mas fora de SUBSCRIPTION_PRICES: ${foraDoHistorico.join(', ')}`)
})

Deno.test('CURRENT_SELLABLE_PRICES - nenhum price vendável resolve pro plano business (self-service não vende Business)', () => {
  const businessVendavel = [...CURRENT_SELLABLE_PRICES].filter((id) => PRICE_TO_PLAN[id] === 'business')
  assertEquals(businessVendavel, [], `Price(s) de plano Business vendáveis via self-service: ${businessVendavel.join(', ')}`)
})

Deno.test('PRICE_TO_PLAN - nenhuma chave Price ID duplicada no arquivo-fonte', async () => {
  const source = await Deno.readTextFile(new URL('./stripe-prices.ts', import.meta.url))
  const matches = [...source.matchAll(/'(price_[A-Za-z0-9]+)':\s*'(basico|inicial|pro|business)'/g)]
  const counts = new Map<string, number>()
  for (const [, id] of matches) counts.set(id, (counts.get(id) ?? 0) + 1)
  const duplicadas = [...counts.entries()].filter(([, n]) => n > 1).map(([id]) => id)
  assertEquals(duplicadas, [], `Price ID(s) repetido(s) no literal de PRICE_TO_PLAN: ${duplicadas.join(', ')}`)
})
