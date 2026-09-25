// supabase/functions/_shared/whatsapp/waba-health.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { deriveBillingStatus, isPhoneNumberGone } from './waba-health.ts'

Deno.test('deriveBillingStatus: erro 141006 em qualquer entidade -> missing', () => {
  const health = {
    entities: [
      { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
      { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 141006, error_description: 'payment' }] },
    ],
  }
  assertEquals(deriveBillingStatus(health), 'missing')
})

Deno.test('deriveBillingStatus: BLOCKED sem 141006 -> blocked', () => {
  const health = { entities: [{ entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 999999 }] }] }
  assertEquals(deriveBillingStatus(health), 'blocked')
})

Deno.test('deriveBillingStatus: LIMITED -> limited', () => {
  const health = { entities: [{ entity_type: 'WABA', can_send_message: 'LIMITED', errors: [] }] }
  assertEquals(deriveBillingStatus(health), 'limited')
})

Deno.test('deriveBillingStatus: AVAILABLE em todas as entidades -> ok', () => {
  const health = {
    entities: [
      { entity_type: 'PHONE_NUMBER', can_send_message: 'AVAILABLE', errors: [] },
      { entity_type: 'WABA', can_send_message: 'AVAILABLE', errors: [] },
    ],
  }
  assertEquals(deriveBillingStatus(health), 'ok')
})

Deno.test('deriveBillingStatus: sem health_status nenhum -> unknown', () => {
  assertEquals(deriveBillingStatus(undefined), 'unknown')
  assertEquals(deriveBillingStatus({}), 'unknown')
  assertEquals(deriveBillingStatus({ entities: [] }), 'unknown')
})

Deno.test('deriveBillingStatus: shape totalmente inesperado nao lanca, cai em unknown', () => {
  // deno-lint-ignore no-explicit-any
  const garbage = { entities: 'nao-e-array' } as any
  assertEquals(deriveBillingStatus(garbage), 'unknown')
})

Deno.test('isPhoneNumberGone: HTTP 404 -> true', () => {
  assertEquals(isPhoneNumberGone(404, '{}'), true)
})

Deno.test('isPhoneNumberGone: erro Graph code 100 (objeto nao existe) -> true', () => {
  const body = JSON.stringify({ error: { code: 100, message: 'Unsupported get request. Object with ID does not exist' } })
  assertEquals(isPhoneNumberGone(400, body), true)
})

Deno.test('isPhoneNumberGone: erro Graph code 190 (token invalido) -> false, nao e sinal de numero apagado', () => {
  const body = JSON.stringify({ error: { code: 190, message: 'Invalid OAuth access token' } })
  assertEquals(isPhoneNumberGone(401, body), false)
})

Deno.test('isPhoneNumberGone: 200 ok -> false', () => {
  assertEquals(isPhoneNumberGone(200, '{"health_status":{}}'), false)
})

Deno.test('isPhoneNumberGone: corpo nao-JSON nao lanca -> false (defensivo)', () => {
  assertEquals(isPhoneNumberGone(400, 'not json'), false)
})
