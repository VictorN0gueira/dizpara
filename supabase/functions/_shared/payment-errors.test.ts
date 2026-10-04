import { assertEquals, assertStringIncludes } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { describePaymentFailure } from './payment-errors.ts'

// Formato do erro lançado pelo SDK do Stripe (StripeCardError etc.): campos soltos no objeto.
function stripeErr(over: Record<string, unknown>) {
  return Object.assign(new Error('Your card was declined. (texto cru do Stripe, nao deve vazar)'), { type: 'StripeCardError', ...over })
}

Deno.test('describePaymentFailure - invalid_account (o caso real da primeira cliente): pede outro cartão', () => {
  const r = describePaymentFailure(stripeErr({ code: 'card_declined', decline_code: 'invalid_account' }))
  assertEquals(r.status, 402)
  assertStringIncludes(r.message, 'outro cartão')
})

Deno.test('describePaymentFailure - cada motivo de recusa tem mensagem própria e acionável', () => {
  const casos: Array<[string, string]> = [
    ['insufficient_funds', 'saldo'],
    ['expired_card', 'vencido'],
    ['incorrect_cvc', 'código de segurança'],
    ['lost_card', 'outro cartão'],
    ['stolen_card', 'outro cartão'],
    ['do_not_honor', 'banco'],
  ]
  for (const [decline_code, trecho] of casos) {
    const r = describePaymentFailure(stripeErr({ code: 'card_declined', decline_code }))
    assertEquals(r.status, 402, decline_code)
    assertStringIncludes(r.message, trecho)
  }
})

Deno.test('describePaymentFailure - recusa sem decline_code conhecido cai numa mensagem genérica de cartão', () => {
  const r = describePaymentFailure(stripeErr({ code: 'card_declined', decline_code: 'algo_novo' }))
  assertEquals(r.status, 402)
  assertStringIncludes(r.message, 'não foi aprovado')
})

Deno.test('describePaymentFailure - 3D Secure: 402 com link do Stripe quando seguro', () => {
  const r = describePaymentFailure(stripeErr({
    code: 'invoice_payment_intent_requires_action',
    raw: { hosted_invoice_url: 'https://invoice.stripe.com/i/acct_x/live_y' },
  }))
  assertEquals(r.status, 402)
  assertStringIncludes(r.message, 'banco')
  assertEquals(r.actionUrl, 'https://invoice.stripe.com/i/acct_x/live_y')
})

Deno.test('describePaymentFailure - actionUrl fora de *.stripe.com ou sem https é descartada', () => {
  for (const url of ['https://evil.example.com/x', 'http://invoice.stripe.com/x', 'javascript:alert(1)', 'https://stripe.com.evil.io/x']) {
    const r = describePaymentFailure(stripeErr({ code: 'authentication_required', raw: { hosted_invoice_url: url } }))
    assertEquals(r.actionUrl, undefined, url)
  }
})

Deno.test('describePaymentFailure - erro desconhecido/rede vira 503 genérico (o Cloudflare troca 502/504 por HTML) e NUNCA vaza o texto cru', () => {
  const r = describePaymentFailure(new Error('connect ECONNREFUSED 10.0.0.5:5432 secret=abc'))
  assertEquals(r.status, 503)
  assertEquals(r.message.includes('ECONNREFUSED'), false)
  assertEquals(r.message.includes('secret'), false)
})

Deno.test('describePaymentFailure - a mensagem crua do Stripe nunca aparece em nenhum caso', () => {
  for (const over of [
    { code: 'card_declined', decline_code: 'invalid_account' },
    { code: 'card_declined', decline_code: 'nao_mapeado' },
    { code: 'authentication_required' },
    { code: 'rate_limit' },
  ]) {
    assertEquals(describePaymentFailure(stripeErr(over)).message.includes('texto cru'), false)
  }
})

Deno.test('describePaymentFailure - entrada que não é erro nunca lança', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    assertEquals(describePaymentFailure(bad).status, 503)
  }
})

// ── códigos de cartão que o SDK entrega SOLTOS no `code` (sem passar por card_declined) ──
Deno.test('describePaymentFailure - expired_card e incorrect_cvc como code viram 402 acionável (não 503)', () => {
  const venc = describePaymentFailure(stripeErr({ code: 'expired_card' }))
  assertEquals(venc.status, 402)
  assertStringIncludes(venc.message, 'vencido')
  const cvc = describePaymentFailure(stripeErr({ code: 'incorrect_cvc' }))
  assertEquals(cvc.status, 402)
  assertStringIncludes(cvc.message, 'código de segurança')
})

Deno.test('describePaymentFailure - incorrect_number e processing_error também são 402 com mensagem de cartão', () => {
  for (const code of ['incorrect_number', 'processing_error']) {
    const r = describePaymentFailure(stripeErr({ code }))
    assertEquals(r.status, 402, code)
    assertEquals(r.message.includes('texto cru'), false, code)
  }
})

Deno.test('describePaymentFailure - o status de erro de infraestrutura é 503 e nunca 502/504 (Cloudflare reescreve)', () => {
  for (const bad of [null, new Error('x'), stripeErr({ code: 'rate_limit' }), stripeErr({ code: 'api_connection_error' })]) {
    const s = describePaymentFailure(bad).status
    assertEquals(s === 502 || s === 504, false)
    assertEquals(s, 503)
  }
})
