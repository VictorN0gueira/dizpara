import { describe, expect, test } from 'vitest'
import { normalizeForComparison } from './string-normalize'

describe('normalizeForComparison', () => {
  test('remove acentos', () => {
    expect(normalizeForComparison('Vitória')).toBe('vitoria')
  })

  test('ignora caixa', () => {
    expect(normalizeForComparison('SÃO PAULO')).toBe('sao paulo')
  })

  test('troca separadores por espaço único e remove das bordas', () => {
    expect(normalizeForComparison('Recife - PE')).toBe('recife pe')
  })

  test('duas strings equivalentes por acento/caixa/separador normalizam igual', () => {
    expect(normalizeForComparison('Recife - PE')).toBe(normalizeForComparison('recife pe'))
  })

  test('string vazia normaliza pra string vazia', () => {
    expect(normalizeForComparison('')).toBe('')
  })
})
