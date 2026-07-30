import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { stepDownSpeed } from './warmup.ts'

Deno.test('stepDownSpeed - 0 passos não muda nada', () => {
  assertEquals(stepDownSpeed('rapido', 0), 'rapido')
})

Deno.test('stepDownSpeed - 1 passo desce um degrau', () => {
  assertEquals(stepDownSpeed('rapido', 1), 'medio')
  assertEquals(stepDownSpeed('medio', 1), 'lento')
  assertEquals(stepDownSpeed('lento', 1), 'muito_lento')
})

Deno.test('stepDownSpeed - 2 passos desce dois degraus', () => {
  assertEquals(stepDownSpeed('rapido', 2), 'lento')
})

Deno.test('stepDownSpeed - nunca desce abaixo de muito_lento', () => {
  assertEquals(stepDownSpeed('muito_lento', 1), 'muito_lento')
  assertEquals(stepDownSpeed('rapido', 10), 'muito_lento')
})
