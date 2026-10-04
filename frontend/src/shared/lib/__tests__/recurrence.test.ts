// src/shared/lib/__tests__/recurrence.test.ts
import { describe, test, expect } from 'vitest'
import { nextOccurrences, describeRecurrence, estimateOccurrencesPerCycle, defaultsFromAnchor } from '../recurrence'

describe('nextOccurrences - clamp de dia do mês não gruda', () => {
  test('dia 31 cai em fev 28 (ano não-bissexto), depois volta a bater 31 em marco', () => {
    const rule = { freq: 'monthly' as const, intervalN: 1, byMonthday: 31, atTime: '09:00' }
    const [jan, feb, mar, apr, may] = nextOccurrences(rule, new Date(2026, 0, 6), 5)
    expect(jan.getMonth()).toBe(0); expect(jan.getDate()).toBe(31)
    expect(feb.getMonth()).toBe(1); expect(feb.getDate()).toBe(28)
    expect(mar.getMonth()).toBe(2); expect(mar.getDate()).toBe(31)
    expect(apr.getMonth()).toBe(3); expect(apr.getDate()).toBe(30)
    expect(may.getMonth()).toBe(4); expect(may.getDate()).toBe(31)
  })
})

describe('nextOccurrences - semanal com intervalo', () => {
  test('a cada 2 semanas na segunda-feira', () => {
    const rule = { freq: 'weekly' as const, intervalN: 2, byWeekday: 1, atTime: '10:00' }
    const [first, second] = nextOccurrences(rule, new Date(2026, 0, 6), 2) // 2026-01-06 é terça
    expect(first.getDay()).toBe(1)
    expect(second.getDay()).toBe(1)
    const diffDays = (second.getTime() - first.getTime()) / 86_400_000
    expect(diffDays).toBe(14)
  })
})

describe('nextOccurrences - diaria com intervalo, fase estavel', () => {
  test('a cada 3 dias', () => {
    const rule = { freq: 'daily' as const, intervalN: 3, atTime: '08:00' }
    const occs = nextOccurrences(rule, new Date(2026, 0, 5, 7, 0), 3)
    const diffs = [1, 2].map((i) => (occs[i].getTime() - occs[i - 1].getTime()) / 86_400_000)
    expect(diffs).toEqual([3, 3])
  })
})

describe('describeRecurrence - concordancia de genero', () => {
  test('toda segunda-feira (feminino)', () => {
    expect(describeRecurrence({ freq: 'weekly', intervalN: 1, byWeekday: 1, atTime: '10:00' }))
      .toBe('Toda segunda-feira às 10:00')
  })
  test('todo sabado (masculino)', () => {
    expect(describeRecurrence({ freq: 'weekly', intervalN: 1, byWeekday: 6, atTime: '10:00' }))
      .toBe('Todo sábado às 10:00')
  })
  test('mensal com dia > 28 avisa sobre meses curtos', () => {
    expect(describeRecurrence({ freq: 'monthly', intervalN: 1, byMonthday: 31, atTime: '09:00' }))
      .toContain('meses mais curtos usam o último dia')
  })
})

describe('estimateOccurrencesPerCycle', () => {
  test('diaria = ~30 por ciclo de 30 dias', () => {
    expect(estimateOccurrencesPerCycle({ freq: 'daily', intervalN: 1, atTime: '09:00' })).toBe(30)
  })
  test('mensal = 1 por ciclo', () => {
    expect(estimateOccurrencesPerCycle({ freq: 'monthly', intervalN: 1, byMonthday: 5, atTime: '09:00' })).toBe(1)
  })
})

describe('defaultsFromAnchor', () => {
  test('deriva dia da semana e horario da ancora, para semanal', () => {
    const anchor = new Date(2026, 8, 7, 9, 30) // 2026-09-07 é segunda, 09:30
    const rule = defaultsFromAnchor('weekly', anchor)
    expect(rule.byWeekday).toBe(1)
    expect(rule.atTime).toBe('09:30')
  })
})
