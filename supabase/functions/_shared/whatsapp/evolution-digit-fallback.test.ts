import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { alternateDigitCandidate } from './evolution-digit-fallback.ts'

Deno.test('alternateDigitCandidate - numero de 13 digitos com 9 devolve candidato de 12 sem o 9', () => {
  assertEquals(alternateDigitCandidate('5581987348633'), '558187348633')
})

Deno.test('alternateDigitCandidate - numero de 12 digitos (sem 9) nao tem candidato', () => {
  assertEquals(alternateDigitCandidate('558187348633'), null)
})

Deno.test('alternateDigitCandidate - comprimento fora do padrao (10, 11, 14) nao tem candidato', () => {
  assertEquals(alternateDigitCandidate('8187348633'), null)
  assertEquals(alternateDigitCandidate('81987348633'), null)
  assertEquals(alternateDigitCandidate('55581987348633'), null)
})

Deno.test('alternateDigitCandidate - 13 digitos mas sem 9 na posicao certa nao tem candidato', () => {
  // DDI+DDD+8 digitos onde o 5o digito (indice 4) nao eh 9 -- nao eh o
  // padrao de celular com 9o digito, nao faz sentido gerar candidato.
  assertEquals(alternateDigitCandidate('5581887348633'), null)
})
