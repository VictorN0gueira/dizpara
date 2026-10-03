// Versão atual dos Termos de Uso. Bump aqui força TODOS os usuários a
// re-aceitar via o TermsGate (modal bloqueante) no próximo login — usado
// quando uma mudança material é adicionada aos Termos (ex: nova cláusula
// de isenção de responsabilidade).
//
// 2026-10-accept (2026-10-03): renovação automática + lembretes por e-mail, duas
// formas de cancelar (Portal = fim do período; botão = imediato), regra real do
// reembolso (uma vez por organização/cartão/e-mail/IP), downgrade imediato (o texto
// antigo dizia "próximo ciclo", e o código troca na hora) e preço mantido pra
// assinatura ativa. Testado antes de publicar: o re-aceite funciona por
// record_terms_acceptance() e o aceite continua não-reescrevível direto na tabela.
export const TERMS_VERSION = '2026-10-accept'

// O usuário aceitou os termos vigentes? Igualdade com a versão do bundle OU perfil com versão MAIS NOVA.
//
// Por que "mais nova" conta: o SPA não recarrega sozinho, então uma aba aberta antes de uma publicação roda um bundle com a constante
// VELHA. Quando o perfil passa à versão nova (aceite feito em outra aba/aparelho), uma comparação por igualdade fazia essa aba mostrar o
// modal bloqueante — e o aceite nela gravava a versão antiga por cima da nova, reabrindo o modal nas abas novas ("o aviso reaparece toda
// hora, mesmo aceitando", 2026-10-03). O servidor agora também impede a regressão (migration 589); isto evita o modal na aba antiga.
//
// Só vale para versões 'AAAA-MM-accept' (ordem lexicográfica = cronológica). Valores de backfill sem '-accept' (migration 093, ex.:
// '2026-05') NUNCA contam como aceite, nem que pareçam mais novos.
export function isTermsVersionAccepted(
  acceptedVersion: string | null | undefined,
  currentVersion: string = TERMS_VERSION,
): boolean {
  if (!acceptedVersion) return false
  if (acceptedVersion === currentVersion) return true
  return acceptedVersion.endsWith('-accept') && acceptedVersion > currentVersion
}
