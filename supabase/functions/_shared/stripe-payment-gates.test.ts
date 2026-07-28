import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isActivatableSubscriptionStatus, isCheckoutSessionPaid } from './stripe-payment-gates.ts'

// Fase 0.1: payment_status nos 3 estados possíveis de um Checkout Session.
Deno.test('isCheckoutSessionPaid - só true quando payment_status é paid', () => {
  assertEquals(isCheckoutSessionPaid('paid'), true)
  assertEquals(isCheckoutSessionPaid('unpaid'), false)
  assertEquals(isCheckoutSessionPaid('no_payment_required'), false)
})

Deno.test('isActivatableSubscriptionStatus - só true para active/trialing', () => {
  assertEquals(isActivatableSubscriptionStatus('active'), true)
  assertEquals(isActivatableSubscriptionStatus('trialing'), true)
  assertEquals(isActivatableSubscriptionStatus('past_due'), false)
  assertEquals(isActivatableSubscriptionStatus('incomplete'), false)
  assertEquals(isActivatableSubscriptionStatus('canceled'), false)
  assertEquals(isActivatableSubscriptionStatus('unpaid'), false)
})

// Regressão direta do bug: um boleto GERADO (não pago) nunca deve passar
// pelos dois gates combinados, mesmo que a subscription no Stripe já exista
// como 'active' de uma tentativa anterior.
Deno.test('regressão Fase 0.1 - boleto pendente não ativa mesmo com sub.status active', () => {
  const paymentStatus = 'unpaid'
  const subStatus = 'active'
  const wouldActivate = isCheckoutSessionPaid(paymentStatus) && isActivatableSubscriptionStatus(subStatus)
  assertEquals(wouldActivate, false)
})
