import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveMessageMode } from './message-mode.ts'

Deno.test('resolveMessageMode: explicito template -> template', () => {
  assertEquals(resolveMessageMode('template', true), 'template')
})
Deno.test('resolveMessageMode: explicito free -> free', () => {
  assertEquals(resolveMessageMode('free', false), 'free')
})
Deno.test('resolveMessageMode: explicito combined -> combined', () => {
  assertEquals(resolveMessageMode('combined', true), 'combined')
})
Deno.test('resolveMessageMode: null com template vinculado -> template (legado inferido)', () => {
  assertEquals(resolveMessageMode(null, true), 'template')
})
Deno.test('resolveMessageMode: null sem template vinculado -> free (legado inferido)', () => {
  assertEquals(resolveMessageMode(null, false), 'free')
})
