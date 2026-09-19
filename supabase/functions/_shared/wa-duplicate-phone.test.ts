import { assertEquals } from 'https://deno.land/std@0.203.0/assert/mod.ts'
import { extractPhoneNumber, phoneFingerprint } from './wa-duplicate-phone.ts'

Deno.test('extractPhoneNumber: extrai do formato flat do fetchInstances em massa (ownerJid)', () => {
  assertEquals(extractPhoneNumber({ ownerJid: '558193250515@s.whatsapp.net' }), '558193250515')
})

Deno.test('extractPhoneNumber: extrai do formato aninhado (instance.owner)', () => {
  assertEquals(extractPhoneNumber({ instance: { owner: '558184451243@s.whatsapp.net' } }), '558184451243')
})

Deno.test('extractPhoneNumber: retorna null quando não há nenhum campo de número', () => {
  assertEquals(extractPhoneNumber({ instance: { instanceName: 'x' } }), null)
})

Deno.test('extractPhoneNumber: retorna null quando match é undefined', () => {
  assertEquals(extractPhoneNumber(undefined), null)
})

Deno.test('phoneFingerprint - mesma fingerprint com e sem o 9o digito', () => {
  assertEquals(phoneFingerprint('5581987348633'), phoneFingerprint('558187348633'))
})

Deno.test('phoneFingerprint - mesma fingerprint formatado (Meta) e cru sem DDI (Evolution)', () => {
  assertEquals(phoneFingerprint('+55 81 98734-8633'), phoneFingerprint('81987348633'))
})

Deno.test('phoneFingerprint - DDDs diferentes com os mesmos 8 digitos finais dao fingerprints diferentes', () => {
  const a = phoneFingerprint('5581987348633') // DDD 81
  const b = phoneFingerprint('5511987348633') // DDD 11, mesmos 8 digitos finais
  assertEquals(a === b, false)
})

Deno.test('phoneFingerprint - numero curto demais ou longo demais devolve null', () => {
  assertEquals(phoneFingerprint('12345'), null)
  assertEquals(phoneFingerprint('123456789012345'), null)
})

Deno.test('phoneFingerprint - string vazia ou so simbolos devolve null', () => {
  assertEquals(phoneFingerprint(''), null)
  assertEquals(phoneFingerprint('+() -'), null)
})
