import { describe, expect, it } from 'vitest'
import { isTermsVersionAccepted, TERMS_CHANGES, TERMS_PUBLISHED_AT, TERMS_VERSION } from './termsVersion'

// Todas as versões já publicadas, da mais antiga para a mais nova. A atual TEM que ser a última e maior que todas as outras: o
// servidor (record_terms_acceptance, migration 589) e o cliente comparam como TEXTO ordenado, então uma versão "mais nova" que
// ordena ANTES da anterior (ex.: '2026-10-05-accept' < '2026-10-accept', porque '0' < 'a') não força o re-aceite e, pior, o servidor
// a trata como regressão. Quem publicar uma nova versão acrescenta aqui — e este teste falha se a ordem estiver errada.
const PUBLISHED_VERSIONS = ['2026-05-accept', '2026-07-accept', '2026-09-accept', '2026-10-accept', '2026-10b-accept', '2026-10c-accept', '2026-10d-accept']

describe('TERMS_VERSION (versão publicada)', () => {
  it('segue o formato AAAA-MM[letra]-accept (o servidor e o cliente só ordenam certo assim)', () => {
    for (const v of [...PUBLISHED_VERSIONS, TERMS_VERSION]) expect(v).toMatch(/^\d{4}-\d{2}[a-z]?-accept$/)
  })

  it('a data de publicação (dd/mm/aaaa, horário de Brasília) e o resumo do que mudou existem para o modal', () => {
    expect(TERMS_PUBLISHED_AT).toMatch(/^\d{2}\/\d{2}\/\d{4}$/)
    expect(TERMS_CHANGES.length).toBeGreaterThan(0)
    for (const change of TERMS_CHANGES) {
      expect(change.trim().length).toBeGreaterThan(10)
      expect(change).not.toMatch(/\bUTC\b/) // o produto fala em horário de Brasília, nunca em padrão internacional
    }
  })

  it('é a última versão publicada', () => {
    expect(TERMS_VERSION).toBe(PUBLISHED_VERSIONS[PUBLISHED_VERSIONS.length - 1])
  })

  it('a lista está em ordem estritamente crescente pelo mesmo critério do servidor (comparação bit a bit, como COLLATE "C")', () => {
    for (let i = 1; i < PUBLISHED_VERSIONS.length; i++) {
      expect(PUBLISHED_VERSIONS[i] > PUBLISHED_VERSIONS[i - 1]).toBe(true)
    }
  })

  it('quem aceitou QUALQUER versão anterior precisa aceitar a atual (o bump realmente força o re-aceite)', () => {
    for (const old of PUBLISHED_VERSIONS.slice(0, -1)) {
      expect(isTermsVersionAccepted(old, TERMS_VERSION)).toBe(false)
    }
  })

  it('quem já aceitou a atual não vê o modal de novo (recarregar, entrar de novo, aba nova)', () => {
    expect(isTermsVersionAccepted(TERMS_VERSION, TERMS_VERSION)).toBe(true)
  })

  it('ABA ANTIGA (bundle com a versão anterior) com o perfil já na versão nova: NÃO reabre o modal (o incidente de 03/10)', () => {
    for (let i = 0; i < PUBLISHED_VERSIONS.length - 1; i++) {
      expect(isTermsVersionAccepted(TERMS_VERSION, PUBLISHED_VERSIONS[i])).toBe(true)
    }
  })
})

describe('revisão dentro do mesmo mês (sufixo de letra antes de "-accept")', () => {
  it('2026-10b vem DEPOIS de 2026-10 e ANTES de 2026-11 (o hífen ordena antes de qualquer letra)', () => {
    expect(isTermsVersionAccepted('2026-10-accept', '2026-10b-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-10-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-11-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-11-accept', '2026-10b-accept')).toBe(true)
  })

  it('revisões seguintes do mesmo mês continuam em ordem (b < c < d)', () => {
    expect(isTermsVersionAccepted('2026-10b-accept', '2026-10c-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10c-accept', '2026-10b-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-10c-accept', '2026-10d-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-10d-accept', '2026-10c-accept')).toBe(true)
  })

  it('armadilha: sufixo de DATA depois do mês ordena ANTES da versão sem sufixo e NÃO força o re-aceite', () => {
    // Documenta por que o esquema é "letra", e não "dia": '2026-10-05-accept' < '2026-10-accept' ('0' < 'a').
    expect('2026-10-05-accept' < '2026-10-accept').toBe(true)
    expect(isTermsVersionAccepted('2026-10-accept', '2026-10-05-accept')).toBe(true)
  })

  it('valor de backfill (sem "-accept") nunca conta, nem com sufixo de letra', () => {
    expect(isTermsVersionAccepted('2026-10b', '2026-10b-accept')).toBe(false)
    expect(isTermsVersionAccepted('2026-12b', '2026-10b-accept')).toBe(false)
  })
})

// Incidente de 2026-10-03: depois de publicar '2026-10-accept', uma ABA ANTIGA (código velho, constante '2026-09-accept') via o perfil
// em '2026-10-accept', achava que os termos não estavam aceitos e reabria o modal bloqueante — e o aceite nela gravava a versão antiga
// por cima (corrigido no servidor pela migration 589). O código NOVO precisa tratar "perfil mais novo que o meu bundle" como aceito.
describe('isTermsVersionAccepted', () => {
  const CURRENT = '2026-10-accept'

  it('aceita quando a versão do perfil é exatamente a atual', () => {
    expect(isTermsVersionAccepted('2026-10-accept', CURRENT)).toBe(true)
  })

  it('não aceita sem versão gravada (nunca aceitou)', () => {
    expect(isTermsVersionAccepted(null, CURRENT)).toBe(false)
    expect(isTermsVersionAccepted(undefined, CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('', CURRENT)).toBe(false)
  })

  it('não aceita uma versão ANTERIOR: quem aceitou os termos antigos precisa aceitar os novos', () => {
    expect(isTermsVersionAccepted('2026-09-accept', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-07-accept', CURRENT)).toBe(false)
  })

  it('aceita quando o perfil tem versão MAIS NOVA que a do bundle (aba desatualizada não pede aceite de novo)', () => {
    expect(isTermsVersionAccepted('2026-11-accept', CURRENT)).toBe(true)
    expect(isTermsVersionAccepted('2027-01-accept', '2026-10-accept')).toBe(true)
  })

  it('o hífen não confunde a ordem: 2026-10 vem depois de 2026-09, não antes', () => {
    expect(isTermsVersionAccepted('2026-10-accept', '2026-09-accept')).toBe(true)
    expect(isTermsVersionAccepted('2026-09-accept', '2026-10-accept')).toBe(false)
  })

  it('valores de backfill (sem "-accept", migration 093) NUNCA contam como aceite, nem se parecerem "mais novos"', () => {
    expect(isTermsVersionAccepted('2026-05', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-12', CURRENT)).toBe(false)
    expect(isTermsVersionAccepted('2026-10', CURRENT)).toBe(false)
  })
})
