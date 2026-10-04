import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { blocksNewSubscription } from './checkout-guard.ts'

const REAL = 'sub_1UC0NqDEIM6JilOtdabVsiiZ'

Deno.test('blocksNewSubscription - assinatura Stripe real em dia (active/trialing/incomplete) bloqueia: evita cobrança dupla', () => {
  for (const status of ['active', 'trialing', 'incomplete']) {
    assertEquals(blocksNewSubscription({ stripe_subscription_id: REAL, status }), true, status)
  }
})

Deno.test('blocksNewSubscription - past_due NÃO bloqueia: é o caminho de quem está em atraso e quer pagar com outro cartão/plano', () => {
  assertEquals(blocksNewSubscription({ stripe_subscription_id: REAL, status: 'past_due' }), false)
})

Deno.test('blocksNewSubscription - unpaid, canceled, paused, incomplete_expired e canceling não bloqueiam', () => {
  for (const status of ['unpaid', 'canceled', 'paused', 'incomplete_expired', 'canceling']) {
    assertEquals(blocksNewSubscription({ stripe_subscription_id: REAL, status }), false, status)
  }
})

Deno.test('blocksNewSubscription - sentinelas admin_trial_/admin_grant_ não bloqueiam (não existem no Stripe)', () => {
  assertEquals(blocksNewSubscription({ stripe_subscription_id: 'admin_trial_abc', status: 'trialing' }), false)
  assertEquals(blocksNewSubscription({ stripe_subscription_id: 'admin_grant_abc', status: 'active' }), false)
})

Deno.test('blocksNewSubscription - org sem assinatura, sem id ou com status vazio não bloqueia', () => {
  assertEquals(blocksNewSubscription(null), false)
  assertEquals(blocksNewSubscription(undefined), false)
  assertEquals(blocksNewSubscription({ stripe_subscription_id: null, status: 'active' }), false)
  assertEquals(blocksNewSubscription({ stripe_subscription_id: REAL, status: null }), false)
  assertEquals(blocksNewSubscription({ stripe_subscription_id: '', status: 'active' }), false)
})
