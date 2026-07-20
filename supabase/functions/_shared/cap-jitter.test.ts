import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { jitterDailyCap } from './cap-jitter.ts'

Deno.test('jitterDailyCap - determinístico para a mesma chave e data', () => {
  const a = jitterDailyCap(100, 'inst-123', '2026-07-20')
  const b = jitterDailyCap(100, 'inst-123', '2026-07-20')
  assertEquals(a, b)
})

Deno.test('jitterDailyCap - chaves diferentes podem gerar valores diferentes', () => {
  const results = new Set<number>()
  for (let i = 0; i < 20; i++) {
    results.add(jitterDailyCap(100, `inst-${i}`, '2026-07-20'))
  }
  assertEquals(results.size > 1, true)
})

Deno.test('jitterDailyCap - datas diferentes para a mesma chave podem gerar valores diferentes', () => {
  const results = new Set<number>()
  for (let d = 1; d <= 20; d++) {
    const date = `2026-07-${String(d).padStart(2, '0')}`
    results.add(jitterDailyCap(100, 'inst-fixed', date))
  }
  assertEquals(results.size > 1, true)
})

Deno.test('jitterDailyCap - fica dentro de ±10% do valor base', () => {
  for (let i = 0; i < 50; i++) {
    const result = jitterDailyCap(100, `inst-${i}`, '2026-07-20')
    assertEquals(result >= 90 && result <= 110, true)
  }
})

Deno.test('jitterDailyCap - nunca retorna menos que 1', () => {
  const result = jitterDailyCap(1, 'inst-x', '2026-07-20')
  assertEquals(result >= 1, true)
})

Deno.test('jitterDailyCap - valores não finitos (cap ilimitado) passam intactos', () => {
  assertEquals(jitterDailyCap(Infinity, 'inst-x', '2026-07-20'), Infinity)
})

Deno.test('jitterDailyCap - retorna inteiro', () => {
  const result = jitterDailyCap(100, 'inst-x', '2026-07-20')
  assertEquals(Number.isInteger(result), true)
})
