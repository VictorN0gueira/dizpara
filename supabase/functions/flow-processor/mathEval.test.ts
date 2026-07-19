import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { evaluateMathExpression } from './ai-agent-handler.ts'

Deno.test('evaluateMathExpression - aritmética básica', () => {
  assertEquals(evaluateMathExpression('2 + 2'), 4)
  assertEquals(evaluateMathExpression('10 - 3'), 7)
  assertEquals(evaluateMathExpression('4 * 5'), 20)
  assertEquals(evaluateMathExpression('10 / 4'), 2.5)
})

Deno.test('evaluateMathExpression - precedência de operadores', () => {
  assertEquals(evaluateMathExpression('2 + 3 * 4'), 14)
  assertEquals(evaluateMathExpression('(2 + 3) * 4'), 20)
  assertEquals(evaluateMathExpression('2 * 3 ^ 2'), 18)
  assertEquals(evaluateMathExpression('2 ^ 3 ^ 2'), 512) // ^ associa à direita: 2^(3^2) = 2^9
})

Deno.test('evaluateMathExpression - parênteses aninhados', () => {
  assertEquals(evaluateMathExpression('((2 + 3) * (4 - 1)) / 3'), 5)
})

Deno.test('evaluateMathExpression - unário menos', () => {
  assertEquals(evaluateMathExpression('-5 + 3'), -2)
  assertEquals(evaluateMathExpression('-(2 + 3)'), -5)
  assertEquals(evaluateMathExpression('3 * -2'), -6)
})

Deno.test('evaluateMathExpression - percentual de uso real (15% de 340 + 23.90)', () => {
  assertEquals(evaluateMathExpression('340 * 0.15 + 23.90'), 74.9)
})

Deno.test('evaluateMathExpression - divisão por zero lança erro', () => {
  assertThrows(() => evaluateMathExpression('5 / 0'), Error)
})

Deno.test('evaluateMathExpression - parênteses desbalanceados lança erro', () => {
  assertThrows(() => evaluateMathExpression('(2 + 3'), Error)
  assertThrows(() => evaluateMathExpression('2 + 3)'), Error)
})

Deno.test('evaluateMathExpression - caractere não permitido lança erro', () => {
  assertThrows(() => evaluateMathExpression('2 + a'), Error)
  assertThrows(() => evaluateMathExpression('alert(1)'), Error)
  assertThrows(() => evaluateMathExpression('2; console.log(1)'), Error)
})

Deno.test('evaluateMathExpression - expressão vazia lança erro', () => {
  assertThrows(() => evaluateMathExpression(''), Error)
  assertThrows(() => evaluateMathExpression('   '), Error)
})

Deno.test('evaluateMathExpression - overflow (resultado não-finito) lança erro em vez de retornar Infinity/NaN', () => {
  assertThrows(() => evaluateMathExpression('2 ^ 99999'), Error)
  assertThrows(() => evaluateMathExpression('.'), Error)
})
