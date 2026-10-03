import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { subscriptionPriceFields, type SubscriptionPriceSource } from './subscription-price.ts'

function sub(over: Partial<SubscriptionPriceSource> & { price?: unknown } = {}): SubscriptionPriceSource {
  const { price, ...rest } = over
  return {
    items: {
      data: [{
        price: (price ?? { unit_amount: 14700, currency: 'brl', recurring: { interval: 'month', interval_count: 1 } }) as never,
      }],
    },
    ...rest,
  }
}

Deno.test('subscriptionPriceFields - Starter legado R$147 mensal (o caso da primeira cliente real)', () => {
  assertEquals(subscriptionPriceFields(sub()), { price_amount_cents: 14700, price_currency: 'brl', price_interval: 'month' })
})

Deno.test('subscriptionPriceFields - plano anual guarda o intervalo year (senão a tela mostraria "/mês")', () => {
  const r = subscriptionPriceFields(sub({ price: { unit_amount: 201600, currency: 'brl', recurring: { interval: 'year', interval_count: 1 } } }))
  assertEquals(r, { price_amount_cents: 201600, price_currency: 'brl', price_interval: 'year' })
})

Deno.test('subscriptionPriceFields - com cupom (discount) NÃO grava valor: unit_amount ignoraria o desconto', () => {
  assertEquals(subscriptionPriceFields(sub({ discount: { coupon: { id: 'X' } } })).price_amount_cents, null)
  assertEquals(subscriptionPriceFields(sub({ discounts: [{ coupon: { id: 'X' } }] })).price_amount_cents, null)
  // sem desconto de verdade (array vazio / null) o valor é gravado normalmente
  assertEquals(subscriptionPriceFields(sub({ discount: null, discounts: [] })).price_amount_cents, 14700)
})

Deno.test('subscriptionPriceFields - intervalo diferente de 1 não vira "/mês" nem "/ano"', () => {
  const r = subscriptionPriceFields(sub({ price: { unit_amount: 44100, currency: 'brl', recurring: { interval: 'month', interval_count: 3 } } }))
  assertEquals(r.price_interval, null)
  assertEquals(r.price_amount_cents, 44100)
})

Deno.test('subscriptionPriceFields - assinatura sem item / price tiered (sem unit_amount) vira tudo null', () => {
  assertEquals(subscriptionPriceFields({ items: { data: [] } }), { price_amount_cents: null, price_currency: null, price_interval: null })
  const tiered = subscriptionPriceFields(sub({ price: { unit_amount: null, currency: 'brl', recurring: { interval: 'month', interval_count: 1 } } }))
  assertEquals(tiered.price_amount_cents, null)
})
