import { isTermsVersionAccepted, TERMS_RELEASE, TERMS_VERSION, type TermsRelease } from './termsVersion'

// Estado do gate de termos da TELA, como função pura (mesmo padrão de app/providers/paymentGate.ts).
//   ok       — aceitou a versão vigente (ou uma mais nova)
//   notice   — aceitou uma versão ANTERIOR e a vigência da nova ainda não chegou: aviso não bloqueante
//   blocking — modal bloqueante (vigência chegou, primeiro aceite, backfill ou data de vigência inválida)
// Falha FECHADA: qualquer dúvida cai em 'blocking', que é exatamente o comportamento anterior a esta mecânica.
export type TermsGateState = 'ok' | 'notice' | 'blocking'

export interface TermsGateInput {
  /** `profile.terms_version`. */
  acceptedVersion: string | null | undefined
  /** `profile.accepted_terms_at` não nulo: já houve um aceite real de alguma versão. */
  hasEverAccepted: boolean
  now: Date
  release?: TermsRelease
  currentVersion?: string
}

const RECOGNIZABLE_VERSION = /^\d{4}-\d{2}[a-z]?-accept$/

export function termsGateState(input: TermsGateInput): TermsGateState {
  const { acceptedVersion, hasEverAccepted, now, release = TERMS_RELEASE, currentVersion = TERMS_VERSION } = input
  if (isTermsVersionAccepted(acceptedVersion, currentVersion)) return 'ok'
  // Primeiro aceite é sempre bloqueante: quem nunca aceitou nada não está "avisado de uma mudança", está entrando.
  if (!hasEverAccepted) return 'blocking'
  // Backfill (migration 093, sem '-accept') nunca conta como aceite real.
  if (!acceptedVersion || !RECOGNIZABLE_VERSION.test(acceptedVersion)) return 'blocking'
  // Versão informativa já está em vigor desde a publicação: nunca vira aviso — nem com o relógio do navegador errado (antes da publicação).
  if (release.kind === 'informativa') return 'blocking'
  // `now < NaN` é false: data de vigência quebrada cai em 'blocking'.
  if (!(now.getTime() < Date.parse(release.effectiveAt))) return 'blocking'
  // Antes da vigência só quem aceitou a versão EM VIGOR ganha o aviso; quem ainda deve esse aceite fica no modal, como hoje.
  return isTermsVersionAccepted(acceptedVersion, release.inForceVersion) ? 'notice' : 'blocking'
}
