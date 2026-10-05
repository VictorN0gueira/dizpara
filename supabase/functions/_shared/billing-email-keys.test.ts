import { assertEquals, assertNotEquals, assertThrows } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { cancellationEmailDedupKey } from './billing-email-keys.ts'

// O e-mail "assinatura cancelada" saía em dobro quando o `customer.subscription.deleted` SINTÉTICO da reconciliação
// (id de evento `evt_reconcile_<sub>_<ts>`) era seguido pelo `deleted` REAL do Stripe: a deduplicação por evento não os
// enxerga como o mesmo, e o handler não checa o estado anterior. A chave tem que ser da ASSINATURA, nunca do evento.

Deno.test('chave de dedup do cancelamento é por assinatura: o mesmo sub dá a mesma chave, seja qual for o evento', () => {
  const synthetic = cancellationEmailDedupKey('sub_ABC')
  const real = cancellationEmailDedupKey('sub_ABC')
  assertEquals(synthetic, real)
})

Deno.test('assinaturas diferentes têm chaves diferentes (um cancelamento nunca silencia o de outro cliente)', () => {
  assertNotEquals(cancellationEmailDedupKey('sub_A'), cancellationEmailDedupKey('sub_B'))
})

Deno.test('a chave começa com billing_email:cancellation: (mesmo namespace dos outros e-mails de cobrança) e contém o id inteiro', () => {
  assertEquals(cancellationEmailDedupKey('sub_1UC0NqDEIM6JilOtdabVsiiZ'), 'billing_email:cancellation:sub_1UC0NqDEIM6JilOtdabVsiiZ')
})

Deno.test('não colide com a chave de reembolso/pagamento (tipos diferentes nunca se calam)', () => {
  const key = cancellationEmailDedupKey('sub_X')
  assertEquals(key.startsWith('billing_email:refund_processed:'), false)
  assertEquals(key.startsWith('billing_email:payment_failed:'), false)
  assertEquals(key.startsWith('billing_email:payment_action_required:'), false)
})

Deno.test('id vazio ou só espaços é recusado: uma chave sem id calaria TODOS os cancelamentos seguintes', () => {
  assertThrows(() => cancellationEmailDedupKey(''), Error)
  assertThrows(() => cancellationEmailDedupKey('   '), Error)
})
