import { describe, it, expect } from 'vitest'
import {
  scoreTier,
  TIER_META,
  FACTOR_LABELS,
  FACTOR_EMOJI,
  factorLabel,
  factorEmoji,
} from '../leadScoring'

describe('scoreTier', () => {
  it('retorna "unknown" para null', () => {
    expect(scoreTier(null)).toBe('unknown')
  })

  it('retorna "unknown" para undefined', () => {
    expect(scoreTier(undefined)).toBe('unknown')
  })

  it('retorna "hot" para score >= 71', () => {
    expect(scoreTier(71)).toBe('hot')
    expect(scoreTier(100)).toBe('hot')
    expect(scoreTier(99)).toBe('hot')
  })

  it('retorna "warm" para score entre 41 e 70', () => {
    expect(scoreTier(41)).toBe('warm')
    expect(scoreTier(55)).toBe('warm')
    expect(scoreTier(70)).toBe('warm')
  })

  it('retorna "cold" para score entre 0 e 40', () => {
    expect(scoreTier(0)).toBe('cold')
    expect(scoreTier(20)).toBe('cold')
    expect(scoreTier(40)).toBe('cold')
  })

  it('retorna "cold" para score negativo', () => {
    expect(scoreTier(-1)).toBe('cold')
  })
})

describe('TIER_META', () => {
  it('contém as quatro chaves esperadas', () => {
    expect(Object.keys(TIER_META)).toEqual(
      expect.arrayContaining(['hot', 'warm', 'cold', 'unknown'])
    )
  })

  it('tier hot tem label "Quente"', () => {
    expect(TIER_META.hot.label).toBe('Quente')
  })

  it('tier warm tem label "Morno"', () => {
    expect(TIER_META.warm.label).toBe('Morno')
  })

  it('tier cold tem label "Frio"', () => {
    expect(TIER_META.cold.label).toBe('Frio')
  })

  it('tier unknown tem label "Sem score"', () => {
    expect(TIER_META.unknown.label).toBe('Sem score')
  })

  it('cada tier tem as propriedades text, bg, border e bar', () => {
    for (const tier of ['hot', 'warm', 'cold', 'unknown'] as const) {
      expect(TIER_META[tier]).toHaveProperty('text')
      expect(TIER_META[tier]).toHaveProperty('bg')
      expect(TIER_META[tier]).toHaveProperty('border')
      expect(TIER_META[tier]).toHaveProperty('bar')
    }
  })
})

describe('factorLabel', () => {
  it('retorna label traduzido para chave conhecida', () => {
    expect(factorLabel('has_email')).toBe('Tem e-mail')
    expect(factorLabel('has_phone')).toBe('Tem telefone')
    expect(factorLabel('website_br')).toBe('Site com domínio .br próprio')
  })

  it('retorna a própria chave para chave desconhecida', () => {
    expect(factorLabel('chave_inexistente')).toBe('chave_inexistente')
  })
})

describe('factorEmoji', () => {
  it('retorna emoji para chave conhecida', () => {
    expect(factorEmoji('has_email')).toBe('📧')
    expect(factorEmoji('has_phone')).toBe('📞')
  })

  it('retorna "•" para chave desconhecida', () => {
    expect(factorEmoji('chave_inexistente')).toBe('•')
  })
})

describe('FACTOR_LABELS', () => {
  it('contém todas as chaves de rating', () => {
    expect(FACTOR_LABELS).toHaveProperty('rating_excellent')
    expect(FACTOR_LABELS).toHaveProperty('rating_good')
    expect(FACTOR_LABELS).toHaveProperty('rating_average')
    expect(FACTOR_LABELS).toHaveProperty('rating_low')
  })
})

describe('FACTOR_EMOJI', () => {
  it('contém entradas para rating e contato', () => {
    expect(FACTOR_EMOJI).toHaveProperty('rating_excellent')
    expect(FACTOR_EMOJI).toHaveProperty('has_email')
    expect(FACTOR_EMOJI).toHaveProperty('priority_tag')
  })
})
