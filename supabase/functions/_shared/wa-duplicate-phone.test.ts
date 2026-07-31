import { assertEquals } from 'https://deno.land/std@0.203.0/assert/mod.ts'
import { extractPhoneNumber } from './wa-duplicate-phone.ts'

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
