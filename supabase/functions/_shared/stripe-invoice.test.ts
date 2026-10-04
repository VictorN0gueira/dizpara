import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { invoiceAttemptInfo, invoiceSubscriptionId } from './stripe-invoice.ts'

// Formato REAL do payload de webhook na API 2025-12-15.clover (capturado do
// invoice.payment_failed da primeira cliente real em 2026-10-04): a fatura NÃO
// tem mais o campo `subscription`; a assinatura vem em
// parent.subscription_details.subscription. IDs sintéticos.
function cloverEventInvoice(subscription: unknown = 'sub_TESTE123') {
  return {
    id: 'in_TESTE123',
    object: 'invoice',
    billing_reason: 'subscription_cycle',
    parent: { type: 'subscription_details', subscription_details: { subscription, metadata: {} } },
  }
}

Deno.test('invoiceSubscriptionId - payload clover (webhook): lê parent.subscription_details.subscription', () => {
  // Este é o caso que derrubou a renovação da primeira cliente real: o handler lia
  // invoice.subscription (undefined no clover) e saía em silêncio.
  assertEquals(invoiceSubscriptionId(cloverEventInvoice()), 'sub_TESTE123')
})

Deno.test('invoiceSubscriptionId - formato antigo (acacia, via stripe.invoices.retrieve): invoice.subscription string', () => {
  assertEquals(invoiceSubscriptionId({ id: 'in_1', subscription: 'sub_ANTIGO' }), 'sub_ANTIGO')
})

Deno.test('invoiceSubscriptionId - subscription expandida (objeto com id) funciona nos dois formatos', () => {
  assertEquals(invoiceSubscriptionId({ id: 'in_1', subscription: { id: 'sub_EXPANDIDA' } }), 'sub_EXPANDIDA')
  assertEquals(invoiceSubscriptionId(cloverEventInvoice({ id: 'sub_EXPANDIDA_CLOVER' })), 'sub_EXPANDIDA_CLOVER')
})

Deno.test('invoiceSubscriptionId - se os dois formatos existem, o campo antigo vence (mesmo valor na prática)', () => {
  const both = { ...cloverEventInvoice('sub_NOVO'), subscription: 'sub_ANTIGO' }
  assertEquals(invoiceSubscriptionId(both), 'sub_ANTIGO')
})

Deno.test('invoiceSubscriptionId - fatura avulsa (sem assinatura) devolve null', () => {
  assertEquals(invoiceSubscriptionId({ id: 'in_1', subscription: null }), null)
  assertEquals(invoiceSubscriptionId({ id: 'in_1', parent: null }), null)
  assertEquals(invoiceSubscriptionId({ id: 'in_1', parent: { type: 'quote_details', quote_details: { quote: 'qt_1' } } }), null)
  assertEquals(invoiceSubscriptionId({ id: 'in_1', parent: { type: 'subscription_details', subscription_details: {} } }), null)
})

Deno.test('invoiceSubscriptionId - entrada inválida nunca lança: null/undefined/lixo/string vazia viram null', () => {
  assertEquals(invoiceSubscriptionId(null), null)
  assertEquals(invoiceSubscriptionId(undefined), null)
  assertEquals(invoiceSubscriptionId('in_1'), null)
  assertEquals(invoiceSubscriptionId(42), null)
  assertEquals(invoiceSubscriptionId({ subscription: '' }), null)
  assertEquals(invoiceSubscriptionId(cloverEventInvoice('')), null)
  assertEquals(invoiceSubscriptionId(cloverEventInvoice({ id: '' })), null)
})

// ── invoiceAttemptInfo: o e-mail de "pagamento não aprovado" é personalizado por tentativa ──
// Campos REAIS do invoice.payment_failed da primeira cliente real (clover, 2026-10-04):
// attempt_count=1 e next_payment_attempt=1791215748 (2026-10-05 15:55:48 UTC).

Deno.test('invoiceAttemptInfo - 1ª falha real: tentativa 1, próxima tentativa agendada, não é a última', () => {
  const r = invoiceAttemptInfo({ attempt_count: 1, next_payment_attempt: 1791215748 })
  assertEquals(r, { attemptCount: 1, nextAttemptAt: '2026-10-05T15:55:48.000Z', isLastAttempt: false })
})

Deno.test('invoiceAttemptInfo - última tentativa = o Stripe não tem mais nenhuma agendada (next_payment_attempt null)', () => {
  const r = invoiceAttemptInfo({ attempt_count: 3, next_payment_attempt: null })
  assertEquals(r, { attemptCount: 3, nextAttemptAt: null, isLastAttempt: true })
})

Deno.test('invoiceAttemptInfo - campo ausente (undefined) NÃO vira "última": sem certeza, não promete bloqueio', () => {
  const r = invoiceAttemptInfo({ attempt_count: 2 })
  assertEquals(r, { attemptCount: 2, nextAttemptAt: null, isLastAttempt: false })
})

Deno.test('invoiceAttemptInfo - attempt_count inválido (0, negativo, NaN, texto, decimal) vira 1', () => {
  for (const bad of [0, -2, NaN, '3', 2.5, null, undefined]) {
    assertEquals(invoiceAttemptInfo({ attempt_count: bad, next_payment_attempt: 1791215748 }).attemptCount, 1)
  }
})

Deno.test('invoiceAttemptInfo - entrada que não é objeto nunca lança', () => {
  for (const bad of [null, undefined, 'in_1', 42]) {
    assertEquals(invoiceAttemptInfo(bad), { attemptCount: 1, nextAttemptAt: null, isLastAttempt: false })
  }
})

Deno.test('invoiceAttemptInfo - next_payment_attempt não numérico ou fora do intervalo vira null (sem Invalid Date)', () => {
  assertEquals(invoiceAttemptInfo({ attempt_count: 1, next_payment_attempt: 'amanhã' }).nextAttemptAt, null)
  assertEquals(invoiceAttemptInfo({ attempt_count: 1, next_payment_attempt: 1e20 }).nextAttemptAt, null)
})
