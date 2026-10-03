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
