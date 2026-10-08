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
// 2026-10e-accept (2026-10-08): enriquecimento de leads pelo site. Um robô do DizPara (DizParaBot, dizpara.com/bot) lê o site público da empresa do
// lead para achar e-mail, perfis de redes sociais e link de WhatsApp — nova FONTE de dado e novos campos, por isso 'relevante' (aviso de 30 dias;
// a funcionalidade só abre para os clientes na vigência, o interruptor é o banco: site_enrich_set_config, migration 607). Política seções 2, 4, 5,
// 8 e 9; Termos seções 2 e 8; LGPD (base legal).
//
// COMO NUMERAR UMA NOVA VERSÃO (o servidor e o cliente comparam como TEXTO ordenado, bit a bit):
//  - outro mês: 'AAAA-MM-accept' (ex.: '2026-11-accept');
//  - mesmo mês de uma versão já publicada: uma LETRA depois do mês — '2026-10b-accept', '2026-10c-accept'. O hífen ordena ANTES
//    de qualquer letra, então 'AAAA-MMb-accept' fica depois de 'AAAA-MM-accept' e antes do mês seguinte, sem mexer em nenhuma
//    comparação.
//  - NUNCA um sufixo de DIA ('2026-10-05-accept'): '0' ordena antes de 'a', a versão "nova" fica MENOR que a atual, o re-aceite
//    não é forçado e o servidor a trata como regressão. termsVersion.test.ts guarda a lista de versões publicadas e quebra se a
//    nova não for estritamente maior.
export const TERMS_VERSION = '2026-10e-accept'

// Duas datas por versão (seção 10 da Política): PUBLICAÇÃO (o texto fica visível) e VIGÊNCIA (o modal passa a bloquear).
//  - 'relevante': e-mail 30 dias antes + vigência >= publicação + 30 dias (nova espécie de dado, nova finalidade, novo subprocessador,
//    menos direito do titular ou mais retenção). Para os testes que travam isso, ver termsVersion.test.ts.
//  - 'informativa': vigência = publicação (comportamento anterior): reescrita/esclarecimento, sem e-mail.
// Datas em ISO COM fuso de Brasília. A versão atual (10e) é 'relevante': o e-mail de aviso tem de sair com 30 dias ou mais de antecedência da
// vigência — o servidor (send-terms-notice) recusa menos que isso, então se o envio atrasar além de 13/10/2026 a vigência abaixo tem de ser
// remarcada (e o frontend republicado) ANTES de enviar. As 10b a 10d foram 'informativa'.
export type TermsReleaseKind = 'relevante' | 'informativa'
export interface TermsRelease {
  readonly kind: TermsReleaseKind
  readonly publishedAt: string
  readonly effectiveAt: string
  /** Versão que o usuário precisa ter aceitado ATÉ `effectiveAt` (a que estava em vigor antes desta publicação). Só quem a aceitou recebe o
   *  aviso não bloqueante; quem deve o aceite do texto em vigor continua no modal (senão a publicação o desbloquearia por 30 dias). */
  readonly inForceVersion: string
}
export const TERMS_NOTICE_DAYS = 30
export const TERMS_RELEASE: TermsRelease = {
  kind: 'relevante',
  publishedAt: '2026-10-08T00:00:00-03:00',
  effectiveAt: '2026-11-12T00:00:00-03:00',
  inForceVersion: '2026-10d-accept',
}

// dd/mm/aaaa no fuso de Brasília (Intl, não "agora − 3 h"): o servidor e o navegador podem estar em UTC.
export function formatTermsDate(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso))
}

// Data de publicação (derivada de TERMS_RELEASE) e o resumo do que mudou — mostrados no TermsGate para quem já aceitou uma versão
// anterior. Atualize TERMS_RELEASE e TERMS_CHANGES junto com TERMS_VERSION e com as datas "Última atualização" de Termos.tsx,
// Privacidade.tsx e LGPD.tsx.
export const TERMS_PUBLISHED_AT = formatTermsDate(TERMS_RELEASE.publishedAt)

// Linha das páginas públicas ("Em vigor a partir de …"): só quando a vigência é depois da publicação.
export function termsEffectiveLine(release: TermsRelease = TERMS_RELEASE): string | null {
  return Date.parse(release.effectiveAt) > Date.parse(release.publishedAt) ? `Em vigor a partir de ${formatTermsDate(release.effectiveAt)}` : null
}

// Cada item diz em QUAL VERSÃO entrou (`since`): o modal mostra só o que é novo para quem já aceitou uma versão anterior, em vez de despejar
// o histórico inteiro (a lista acumulada deixava o modal gigante). Toda versão nova TEM de trazer ao menos 1 item com `since === TERMS_VERSION`
// (termsVersion.test.ts quebra se esquecer). Itens antigos ficam: quem aceitou uma versão bem antiga ainda precisa vê-los.
export interface TermsChange {
  /** Versão dos termos em que a mudança entrou ('AAAA-MM[letra]-accept'). */
  readonly since: string
  readonly text: string
}

export const TERMS_CHANGES: readonly TermsChange[] = [
  {
    since: '2026-10b-accept',
    text: 'Pagamento recusado: 3 dias de carência e, depois, bloqueio do acesso até a regularização. Seus dados não são apagados (Termos, seção 6).',
  },
  {
    since: '2026-10c-accept',
    text: 'Se todas as tentativas de cobrança falharem, a assinatura é cancelada e o acesso segue bloqueado até você contratar uma nova assinatura, pelo preço vigente nessa data (Termos, seção 6).',
  },
  {
    since: '2026-10b-accept',
    text: 'Cancelamento: quando ele passa a valer (na hora ou ao fim do período já pago), o acesso fica bloqueado até uma nova assinatura — o plano Básico também é pago (Termos, seções 6 e 10).',
  },
  {
    since: '2026-10b-accept',
    text: 'API pública e webhooks de saída: regras de uso e responsabilidades (Termos, seção 11).',
  },
  {
    since: '2026-10b-accept',
    text: 'Exclusão de conta: cópias de segurança por até 30 dias e, só em conta suspensa manualmente pelo DizPara, um resumo mínimo guardado por 3 anos (Política, seção 8).',
  },
  {
    since: '2026-10b-accept',
    text: 'Cloudflare passa a constar entre os subprocessadores, inclusive para as cópias de segurança do banco de dados, com localização preferencial na região leste da América do Norte (Política, seção 5).',
  },
  {
    since: '2026-10d-accept',
    text: 'WhatsApp oficial: guardamos o identificador que a Meta fornece de um lead já cadastrado (e o @usuário), mesmo enquanto o telefone aparece, para reconhecer a conversa se ele ocultar o telefone; apagados com o lead (Política, seções 2, 5, 8 e 9).',
  },
  {
    since: '2026-10e-accept',
    text: 'Enriquecimento de leads pelo site: um robô do DizPara passa a ler o site público da empresa dos leads que você capta pela busca (exceto os do Radar) ou que você pedir para achar e-mail, perfis de redes sociais e WhatsApp, dentro de uma cota mensal do seu plano. Só vale para os clientes a partir da data de vigência (Política, seções 2, 4, 5, 8 e 9; Termos, seções 2 e 8).',
  },
]

// Quantos itens do "O que mudou" aparecem antes do botão "Ver todas as mudanças" (modal curto: o botão Aceitar tem de caber em tela comum).
export const TERMS_CHANGES_COLLAPSED_COUNT = 3

// O que mudou DESDE a versão que o usuário aceitou. Mesma ordenação bit a bit do servidor (COLLATE "C") e de isTermsVersionAccepted.
// Sem versão aceita reconhecível (nunca aceitou, backfill sem '-accept') ou, por segurança, se nada sobrar (aba antiga com perfil igual ou
// mais novo que todos os itens): devolve TUDO — nunca esconde mudança por engano nem mostra um "O que mudou" vazio.
export function termsChangesSince(
  acceptedVersion: string | null | undefined,
  changes: readonly TermsChange[] = TERMS_CHANGES,
): readonly TermsChange[] {
  if (!acceptedVersion || !/^\d{4}-\d{2}[a-z]?-accept$/.test(acceptedVersion)) return changes
  const newer = changes.filter(change => change.since > acceptedVersion)
  return newer.length > 0 ? newer : changes
}

// Ordem de EXIBIÇÃO no modal: o item mais NOVO primeiro (e, dentro da mesma versão, a ordem original). Assim uma coleta nova de dado nunca
// fica escondida atrás de "Ver todas as mudanças" para quem aceitou uma versão antiga — condição apontada no parecer jurídico de
// 07/10/2026 (item 4.8). A ordenação é estável e NÃO altera a lista de origem.
export function termsChangesForDisplay(
  acceptedVersion: string | null | undefined,
  changes: readonly TermsChange[] = TERMS_CHANGES,
): readonly TermsChange[] {
  return [...termsChangesSince(acceptedVersion, changes)].sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0))
}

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
