import { describe, expect, it } from 'vitest'
import { isTermsVersionAccepted } from './termsVersion'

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
