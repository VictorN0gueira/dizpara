// supabase/functions/_shared/whatsapp/meta-interactive-resolve.test.ts
//
// Mesmo padrão de teste puro (sem fake supabase) já usado em
// meta-interactive-providers.test.ts/meta-interactive-validate.test.ts --
// resolveMetaInteractive não toca em rede/banco, só decide e valida.

import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveMetaInteractive } from './meta-interactive-resolve.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

const REPLY: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Sim', id: 'yes' }] }
const PIX: InteractiveMessage = {
  v: 1, kind: 'pix',
  buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '12345678901' }],
}

Deno.test('resolveMetaInteractive - modo template NUNCA inclui interactive, mesmo com o campo preenchido (proteção contra vazamento entre modos)', () => {
  const result = resolveMetaInteractive('template', REPLY)
  assertEquals(result.interactive, null)
  assertEquals(result.issues, [])
})

Deno.test('resolveMetaInteractive - modo free sem interactive configurada devolve null sem erros', () => {
  const result = resolveMetaInteractive('free', null)
  assertEquals(result.interactive, null)
  assertEquals(result.issues, [])
})

Deno.test('resolveMetaInteractive - modo free com interactive válida repassa o MESMO objeto e zero issues', () => {
  const result = resolveMetaInteractive('free', REPLY)
  assertStrictEquals(result.interactive, REPLY)
  assertEquals(result.issues.length, 0)
})

Deno.test('resolveMetaInteractive - modo combined com interactive válida também repassa o objeto', () => {
  const result = resolveMetaInteractive('combined', REPLY)
  assertStrictEquals(result.interactive, REPLY)
  assertEquals(result.issues.length, 0)
})

Deno.test('resolveMetaInteractive - combined sem interactive configurada devolve null sem erros (mesmo caminho de free)', () => {
  const result = resolveMetaInteractive('combined', null)
  assertEquals(result.interactive, null)
  assertEquals(result.issues, [])
})

Deno.test('resolveMetaInteractive - kind não suportado pela Meta (pix) devolve issues de erro, mas ainda repassa o objeto (quem chama decide não despachar)', () => {
  const result = resolveMetaInteractive('free', PIX)
  assertStrictEquals(result.interactive, PIX)
  assertEquals(result.issues.length > 0, true)
  assertEquals(result.issues[0].severity, 'error')
})
