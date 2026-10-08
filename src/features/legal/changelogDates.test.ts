import { describe, expect, it } from 'vitest'
import { formatReleaseDate, isReleasePublished } from './changelogDates'

// Changelog público: datas de release em 'AAAA-MM-DD' (dia em Brasília). Uma release com data futura fica OCULTA até o dia chegar
// (a entrada do enriquecimento pelo site nasce pronta e só aparece em 12/11/2026), e a data nunca pode sair um dia errada.

describe('isReleasePublished', () => {
  const before = Date.parse('2026-11-11T23:59:59-03:00')
  const startOfDay = Date.parse('2026-11-12T00:00:00-03:00')

  it('data futura fica oculta, inclusive um segundo antes da meia-noite de Brasília', () => {
    expect(isReleasePublished('2026-11-12', before)).toBe(false)
  })

  it('aparece a partir da meia-noite de Brasília do dia da release, e depois', () => {
    expect(isReleasePublished('2026-11-12', startOfDay)).toBe(true)
    expect(isReleasePublished('2026-11-12', startOfDay + 30 * 86_400_000)).toBe(true)
  })

  it('release do passado sempre aparece', () => {
    expect(isReleasePublished('2026-09-23', before)).toBe(true)
  })

  it('data inválida NUNCA é publicada (falha fechada)', () => {
    expect(isReleasePublished('amanhã', before)).toBe(false)
    expect(isReleasePublished('', before)).toBe(false)
  })
})

describe('formatReleaseDate', () => {
  it('mostra o dia certo em português, sem recuar um dia por causa do fuso', () => {
    expect(formatReleaseDate('2026-09-23')).toBe('23 de setembro de 2026')
    expect(formatReleaseDate('2026-11-12')).toBe('12 de novembro de 2026')
  })

  it('primeiro dia do mês e virada de ano também não recuam', () => {
    expect(formatReleaseDate('2026-10-01')).toBe('1 de outubro de 2026')
    expect(formatReleaseDate('2027-01-01')).toBe('1 de janeiro de 2027')
  })
})
