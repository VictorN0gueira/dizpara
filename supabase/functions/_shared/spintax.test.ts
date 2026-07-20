import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveSpintax } from './spintax.ts'

Deno.test('resolveSpintax - texto sem chaves passa intacto', () => {
  assertEquals(resolveSpintax('Olá, tudo bem?'), 'Olá, tudo bem?')
})

Deno.test('resolveSpintax - grupo simples escolhe uma das opções', () => {
  const result = resolveSpintax('{Oi|Olá|E aí}')
  assertEquals(['Oi', 'Olá', 'E aí'].includes(result), true)
})

Deno.test('resolveSpintax - determinismo com rand injetado', () => {
  assertEquals(resolveSpintax('{a|b|c}', () => 0), 'a')
  assertEquals(resolveSpintax('{a|b|c}', () => 0.5), 'b')
  assertEquals(resolveSpintax('{a|b|c}', () => 0.99), 'c')
})

Deno.test('resolveSpintax - grupo sem pipe fica intacto (variável de template)', () => {
  assertEquals(resolveSpintax('Oi {nome}, tudo bem?'), 'Oi {nome}, tudo bem?')
})

Deno.test('resolveSpintax - aninhamento com variável de template dentro de opção', () => {
  const result = resolveSpintax('{Oi {nome}|Olá {nome}}', () => 0)
  assertEquals(result, 'Oi {nome}')
  const result2 = resolveSpintax('{Oi {nome}|Olá {nome}}', () => 0.9)
  assertEquals(result2, 'Olá {nome}')
})

Deno.test('resolveSpintax - chaves desbalanceadas passam intactas (nunca lança)', () => {
  assertEquals(resolveSpintax('Oi {nome, tudo bem?'), 'Oi {nome, tudo bem?')
  assertEquals(resolveSpintax('Oi nome}, tudo bem?'), 'Oi nome}, tudo bem?')
  assertEquals(resolveSpintax('{a|b'), '{a|b')
})

Deno.test('resolveSpintax - chave externa desbalanceada com grupo spintax resolvível dentro não deve vazar sintaxe parcial', () => {
  assertEquals(resolveSpintax('{a|{b|c}', () => 0), '{a|{b|c}')
})

Deno.test('resolveSpintax - rand() retornando 1 deve escolher a última opção, nunca "undefined"', () => {
  assertEquals(resolveSpintax('{a|b|c}', () => 1), 'c')
})

Deno.test('resolveSpintax - distribuição aproximadamente uniforme com Math.random real', () => {
  const counts: Record<string, number> = { a: 0, b: 0, c: 0 }
  for (let i = 0; i < 300; i++) {
    counts[resolveSpintax('{a|b|c}')]++
  }
  assertEquals(counts.a > 0 && counts.b > 0 && counts.c > 0, true)
  assertEquals(counts.a >= 50 && counts.b >= 50 && counts.c >= 50, true)
})
