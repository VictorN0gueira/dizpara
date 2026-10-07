import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { maskEmail } from './mask-email.ts'

// E-mail de cliente e dado pessoal: log persistente (container) nunca deve guardar o endereço inteiro.

Deno.test('maskEmail: guarda so a 1a letra e o dominio', () => {
  assertEquals(maskEmail('joao@dominio.com'), 'j***@dominio.com')
  assertEquals(maskEmail('a@b.co'), 'a***@b.co')
})

Deno.test('maskEmail: sem arroba, vazio ou so o dominio vira ***', () => {
  assertEquals(maskEmail('sem-arroba'), '***')
  assertEquals(maskEmail(''), '***')
  assertEquals(maskEmail('@dominio.com'), '***')
})

Deno.test('maskEmail: o endereco inteiro nunca aparece no resultado', () => {
  const email = 'maria.silva+vip@empresa.com.br'
  const masked = maskEmail(email)
  assert(!masked.includes('maria.silva'))
  assert(!masked.includes('+vip'))
  assert(masked.endsWith('@empresa.com.br'))
})
