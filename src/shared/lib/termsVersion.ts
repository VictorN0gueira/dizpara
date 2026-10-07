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
//
// 2026-10b-accept (2026-10-05): falta de pagamento (carência, bloqueio, cota que só renova após pagar), API pública
// (tokens, webhooks, limites) e a exceção à exclusão imediata da conta: o resumo mínimo de uma conta suspensa por abuso
// (3 anos).
//
// 2026-10c-accept (2026-10-05, mesmo dia da 10b — só a conta de teste tinha aceitado a 10b): o desfecho real de um pagamento que não se
// resolve (o Stripe CANCELA a assinatura depois de todas as retentativas — configuração conferida no painel — e o acesso segue bloqueado até
// uma nova assinatura) e a exclusão de conta passando a apagar também os arquivos da base de conhecimento e da mídia de modelos de WhatsApp
// Oficial (a frase "podem permanecer" saiu da Política e dos Termos).
//
// 2026-10d-accept (2026-10-07): BSUID da Meta (WhatsApp Oficial). Quando um contato adota nome de usuário, a Meta deixa de enviar o telefone. O
// DizPara guarda o identificador (BSUID) e o @usuário junto do lead JÁ EXISTENTE (nunca cria lead novo) assim que a Meta os envia — inclusive
// com o telefone ainda visível (mensagem recebida, recibos de entrega/leitura, histórico e contatos da coexistência) — e os apaga com o lead, na
// anonimização automática e na exclusão da conta (Política, seções 2, 5, 8 e 9; Ajuda, "Conectando WhatsApp"). Texto-base aprovado pelo
// jurídico em 07/10/2026; a redação final foi ajustada depois da fato-checagem contra o código (captura antecipada, mensagem de quem ainda não
// foi visto, aviso de PARAR só para texto).
//
// COMO NUMERAR UMA NOVA VERSÃO (o servidor e o cliente comparam como TEXTO ordenado, bit a bit):
//  - outro mês: 'AAAA-MM-accept' (ex.: '2026-11-accept');
//  - mesmo mês de uma versão já publicada: uma LETRA depois do mês — '2026-10b-accept', '2026-10c-accept'. O hífen ordena ANTES
//    de qualquer letra, então 'AAAA-MMb-accept' fica depois de 'AAAA-MM-accept' e antes do mês seguinte, sem mexer em nenhuma
//    comparação.
//  - NUNCA um sufixo de DIA ('2026-10-05-accept'): '0' ordena antes de 'a', a versão "nova" fica MENOR que a atual, o re-aceite
//    não é forçado e o servidor a trata como regressão. termsVersion.test.ts guarda a lista de versões publicadas e quebra se a
//    nova não for estritamente maior.
export const TERMS_VERSION = '2026-10d-accept'

// Data de publicação desta versão (horário de Brasília) e o resumo do que mudou — mostrados no TermsGate para quem já aceitou uma
// versão anterior. Atualize os DOIS junto com TERMS_VERSION e com as datas "Última atualização" de Termos.tsx, Privacidade.tsx e LGPD.tsx.
export const TERMS_PUBLISHED_AT = '07/10/2026'

export const TERMS_CHANGES: readonly string[] = [
  'Pagamento recusado: 3 dias de carência e, depois, bloqueio do acesso até a regularização. Seus dados não são apagados (Termos, seção 6).',
  'Se todas as tentativas de cobrança falharem, a assinatura é cancelada e o acesso segue bloqueado até você contratar uma nova assinatura, pelo preço vigente nessa data (Termos, seção 6).',
  'Cancelamento: quando ele passa a valer (na hora ou ao fim do período já pago), o acesso fica bloqueado até uma nova assinatura — o plano Básico também é pago (Termos, seções 6 e 10).',
  'API pública e webhooks de saída: regras de uso e responsabilidades (Termos, seção 11).',
  'Exclusão de conta: cópias de segurança por até 30 dias e, só em conta suspensa manualmente pelo DizPara, um resumo mínimo guardado por 3 anos (Política, seção 8).',
  'Cloudflare passa a constar entre os subprocessadores, inclusive para as cópias de segurança do banco de dados, com localização preferencial na região leste da América do Norte (Política, seção 5).',
  'WhatsApp oficial: guardamos o identificador que a Meta fornece de um lead já cadastrado (e o @usuário), mesmo enquanto o telefone aparece, para reconhecer a conversa se ele ocultar o telefone; apagados com o lead (Política, seções 2, 5, 8 e 9).',
]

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
