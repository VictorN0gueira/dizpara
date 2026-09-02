import { describe, it, expect } from 'vitest'
import { resolveAiBadgeMeta } from '../aiQualifierBadge'
import type { AiNoteEntry } from '@/shared/types/database'

function makeEntry(overrides: Partial<AiNoteEntry> = {}): AiNoteEntry {
  return {
    data: '2026-09-02T12:00:00-03:00',
    origem: 'perfil',
    classificacao: 'promissor',
    sentimento: 'positivo',
    confianca: 0.9,
    pontos_fortes: [],
    pontos_atencao: [],
    recomendacao: 'Ligar hoje',
    altera_pipeline: false,
    texto_legado: null,
    ...overrides,
  }
}

describe('resolveAiBadgeMeta', () => {
  it('retorna null quando ai_notes é null', () => {
    expect(resolveAiBadgeMeta(null)).toBeNull()
  })

  it('retorna null quando ai_notes é array vazio', () => {
    expect(resolveAiBadgeMeta([])).toBeNull()
  })

  it('usa sentimento e recomendacao da entrada mais recente (última do array)', () => {
    const result = resolveAiBadgeMeta([
      makeEntry({ sentimento: 'negativo', recomendacao: 'Não vale a pena' }),
      makeEntry({ sentimento: 'positivo', recomendacao: 'Ligar hoje' }),
    ])
    expect(result).toEqual({ sentiment: 'positivo', tooltip: 'Ligar hoje' })
  })

  it('trata entrada legado como neutro, usando texto_legado no tooltip', () => {
    const result = resolveAiBadgeMeta([
      makeEntry({ origem: 'legado', sentimento: null, recomendacao: null, texto_legado: 'Nota antiga' }),
    ])
    expect(result).toEqual({ sentiment: 'neutro', tooltip: 'Nota antiga' })
  })

  it('sentimento nulo em entrada nao-legado vira neutro', () => {
    const result = resolveAiBadgeMeta([makeEntry({ sentimento: null })])
    expect(result?.sentiment).toBe('neutro')
  })

  it('recomendacao ausente usa texto padrao "Avaliado pela IA"', () => {
    const result = resolveAiBadgeMeta([makeEntry({ recomendacao: null })])
    expect(result?.tooltip).toBe('Avaliado pela IA')
  })
})
