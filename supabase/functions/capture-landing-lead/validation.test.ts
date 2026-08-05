import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { isValidEmailFormat } from './validation.ts'

Deno.test('isValidEmailFormat: aceita email válido', () => {
  assertEquals(isValidEmailFormat('teste@dizpara.com'), true)
})

Deno.test('isValidEmailFormat: rejeita sem @', () => {
  assertEquals(isValidEmailFormat('testedizpara.com'), false)
})

Deno.test('isValidEmailFormat: rejeita sem domínio', () => {
  assertEquals(isValidEmailFormat('teste@'), false)
})

Deno.test('isValidEmailFormat: rejeita sem TLD', () => {
  assertEquals(isValidEmailFormat('teste@dizpara'), false)
})

Deno.test('isValidEmailFormat: rejeita string vazia', () => {
  assertEquals(isValidEmailFormat(''), false)
})
