import { describe, expect, it } from 'vitest'
import { termsGateState } from './termsGate'
import type { TermsRelease } from './termsVersion'

// Estado do gate de termos como função pura (mesmo padrão de paymentGate.ts): ok | notice (aviso, não bloqueia) | blocking (modal).
// Relógio do NAVEGADOR de propósito: o gate é UX, não segurança (o banco não bloqueia por termos).

const CURRENT = '2026-10d-accept'
const RELEVANTE: TermsRelease = { kind: 'relevante', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-11-06T00:00:00-03:00', inForceVersion: '2026-10c-accept' }
const BEFORE = new Date('2026-10-20T12:00:00-03:00')
const AFTER = new Date('2026-11-06T00:00:01-03:00')
const AT_EFFECTIVE = new Date('2026-11-06T00:00:00-03:00')

const base = { hasEverAccepted: true, release: RELEVANTE, currentVersion: CURRENT }

describe('termsGateState', () => {
  it('quem aceitou a versão atual ou uma mais nova está ok, antes e depois da vigência', () => {
    expect(termsGateState({ ...base, acceptedVersion: CURRENT, now: BEFORE })).toBe('ok')
    expect(termsGateState({ ...base, acceptedVersion: CURRENT, now: AFTER })).toBe('ok')
    expect(termsGateState({ ...base, acceptedVersion: '2026-11-accept', now: BEFORE })).toBe('ok')
  })

  it('aceitou a versão EM VIGOR e a nova ainda não vigora: aviso, SEM bloquear', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('notice')
  })

  it('NÃO aceitou a versão que já está em vigor (2 versões atrás): continua bloqueado — o aviso não o libera', () => {
    // Revisão final: sem `inForceVersion`, publicar uma versão relevante desbloqueava por 30 dias quem hoje deve o aceite do texto em vigor.
    expect(termsGateState({ ...base, acceptedVersion: '2026-09-accept', now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, currentVersion: '2026-11-accept', acceptedVersion: '2026-10c-accept', release: { ...RELEVANTE, inForceVersion: '2026-10d-accept' }, now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, currentVersion: '2026-11-accept', acceptedVersion: '2026-10d-accept', release: { ...RELEVANTE, inForceVersion: '2026-10d-accept' }, now: BEFORE })).toBe('notice')
  })

  it('na hora exata da vigência e depois dela: bloqueia (>=)', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: AT_EFFECTIVE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: AFTER })).toBe('blocking')
  })

  it('quem NUNCA aceitou nada (convidado novo) é bloqueado mesmo antes da vigência', () => {
    expect(termsGateState({ ...base, acceptedVersion: null, hasEverAccepted: false, now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: undefined, hasEverAccepted: false, now: BEFORE })).toBe('blocking')
  })

  it('valor de backfill (sem "-accept") bloqueia como hoje: nunca conta como aceite real', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-05', now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: '2026-12b', now: BEFORE })).toBe('blocking')
  })

  it('vigência inválida: falha FECHADA (bloqueia, como antes desta mecânica)', () => {
    const quebrado: TermsRelease = { ...RELEVANTE, effectiveAt: 'amanhã' }
    expect(termsGateState({ ...base, release: quebrado, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('blocking')
  })

  it('versão informativa (vigência = publicação, já passou): bloqueia na hora, como sempre foi', () => {
    const informativa: TermsRelease = { kind: 'informativa', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-10-07T00:00:00-03:00', inForceVersion: '2026-10c-accept' }
    expect(termsGateState({ ...base, release: informativa, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('blocking')
  })

  it('versão informativa NÃO depende do relógio: com o relógio do navegador ANTES da publicação continua bloqueando (não vira aviso)', () => {
    // Revisão final: relógio errado (bateria de CMOS) mostrava um banner dispensável no lugar do modal de uma versão que já está em vigor.
    const informativa: TermsRelease = { kind: 'informativa', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-10-07T00:00:00-03:00', inForceVersion: '2026-10c-accept' }
    const relogioErrado = new Date('2026-09-01T00:00:00-03:00')
    expect(termsGateState({ ...base, release: informativa, acceptedVersion: '2026-10c-accept', now: relogioErrado })).toBe('blocking')
  })

  it('SEM passar release/versão (padrões do projeto): o comportamento de hoje — versão anterior bloqueia', () => {
    expect(termsGateState({ acceptedVersion: '2026-10c-accept', hasEverAccepted: true, now: new Date('2026-12-01T00:00:00Z') })).toBe('blocking')
  })
})
