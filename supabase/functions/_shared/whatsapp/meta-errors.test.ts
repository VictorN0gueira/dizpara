import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { classifyMetaError } from './meta-errors.ts'

Deno.test('classifyMetaError - mapeia cada código de erro real da Meta pro kind certo', () => {
  const errorJson = (code: number) => JSON.stringify({ error: { code } })
  assertEquals(classifyMetaError(errorJson(131047)), 'outside_24h_window')
  assertEquals(classifyMetaError(errorJson(131026)), 'invalid_number')
  assertEquals(classifyMetaError(errorJson(133010)), 'instance_disconnected')
  assertEquals(classifyMetaError(errorJson(130429)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(131048)), 'rate_limited')
  assertEquals(classifyMetaError(errorJson(190)), 'instance_unauthorized')
  assertEquals(classifyMetaError(errorJson(132000)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132001)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132005)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(132012)), 'template_invalid')
  assertEquals(classifyMetaError(errorJson(131042)), 'billing_not_configured')
})

Deno.test('classifyMetaError - código desconhecido cai em unknown', () => {
  assertEquals(classifyMetaError(JSON.stringify({ error: { code: 999999 } })), 'unknown')
  assertEquals(classifyMetaError(JSON.stringify({ error: { message: 'x' } })), 'unknown')
})

Deno.test('classifyMetaError - JSON inválido cai em unknown sem lançar', () => {
  assertEquals(classifyMetaError('não é json'), 'unknown')
})
