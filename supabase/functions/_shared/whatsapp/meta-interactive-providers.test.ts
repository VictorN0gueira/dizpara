import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { INTERACTIVE_KINDS_BY_PROVIDER, coerceForProvider } from './meta-interactive-providers.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

Deno.test('INTERACTIVE_KINDS_BY_PROVIDER - evolution tem os 8 kinds, meta_official tem 6 (sem pix/poll)', () => {
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.evolution.length, 8)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.length, 6)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('pix'), false)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('poll'), false)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('carousel'), true)
})

Deno.test('coerceForProvider - kind compatível passa direto, sem aviso', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
  const result = coerceForProvider(msg, 'meta_official')
  assertEquals(result.message, msg)
  assertEquals(result.warning, undefined)
})

Deno.test('coerceForProvider - kind incompatível (pix) vira null + aviso explícito, nunca some calado', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '1' }] }
  const result = coerceForProvider(msg, 'meta_official')
  assertEquals(result.message, null)
  assertEquals(typeof result.warning, 'string')
  assertEquals(result.warning!.includes('pix'), true)
})

Deno.test('coerceForProvider - null de entrada devolve null sem aviso', () => {
  assertEquals(coerceForProvider(null, 'meta_official'), { message: null })
})

Deno.test('coerceForProvider - evolution aceita qualquer kind, inclusive pix/poll', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
  assertEquals(coerceForProvider(msg, 'evolution').message, msg)
})
