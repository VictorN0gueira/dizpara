import { describe, it, expect } from 'vitest'
import { escapeLikeTerm, buildOrIlikeTerm } from '../postgrestEscape'

describe('escapeLikeTerm', () => {
  it('escapa % para não virar coringa de LIKE', () => {
    expect(escapeLikeTerm('50%')).toBe('50\\%')
  })

  it('escapa _ para não virar coringa de LIKE', () => {
    expect(escapeLikeTerm('nome_da_empresa')).toBe('nome\\_da\\_empresa')
  })

  it('escapa barra invertida literal', () => {
    expect(escapeLikeTerm('a\\b')).toBe('a\\\\b')
  })

  it('não altera texto sem caracteres especiais', () => {
    expect(escapeLikeTerm('Empresa ABC')).toBe('Empresa ABC')
  })
})

describe('buildOrIlikeTerm', () => {
  it('envolve o termo em aspas duplas com os wildcards % ao redor', () => {
    expect(buildOrIlikeTerm('teste')).toBe('"%teste%"')
  })

  it('preserva vírgula literal (Fase 27.1 — nome de empresa com vírgula não quebra .or())', () => {
    // Sem o quoting, "Silva, Souza & Cia" quebraria a árvore de filtros do
    // PostgREST (vírgula separa condições dentro de .or()).
    expect(buildOrIlikeTerm('Silva, Souza & Cia')).toBe('"%Silva, Souza & Cia%"')
  })

  it('preserva parênteses literais', () => {
    expect(buildOrIlikeTerm('Empresa (Filial)')).toBe('"%Empresa (Filial)%"')
  })

  it('escapa aspas duplas internas para não fechar a string cedo', () => {
    expect(buildOrIlikeTerm('João "JJ" Silva')).toBe('"%João \\"JJ\\" Silva%"')
  })

  it('escapa barra invertida antes de aplicar o quoting da gramática', () => {
    // escapeLikeTerm já escapou o \ original pra \\ (camada LIKE); o
    // quoting da gramática do PostgREST escapa esse \\ de novo pra \\\\.
    expect(buildOrIlikeTerm('a\\b')).toBe('"%a\\\\\\\\b%"')
  })

  it('combina % literal, vírgula e aspas no mesmo termo', () => {
    expect(buildOrIlikeTerm('50%, "Off"')).toBe('"%50\\\\%, \\"Off\\"%"')
  })

  it('string vazia produz só os wildcards entre aspas', () => {
    expect(buildOrIlikeTerm('')).toBe('"%%"')
  })
})
