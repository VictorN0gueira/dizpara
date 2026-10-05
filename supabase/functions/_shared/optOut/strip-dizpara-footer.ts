// Remove o rodapé que o próprio DizPara anexa aos envios ANTES de o detector analisar.
//
// Por que: lição de 2026-09-27 — cliente respondeu uma mensagem citando o rodapé
// ("responda PARAR") e o detector antigo pausou o envio da PRÓPRIA lead por engano.
// Mesma classe: lição Erica (2026-10-05), em que "chega" dentro de "chegada" pausou
// envio (ver dictionary.ts).
//
// Lista fechada de padrões conhecidos. Cresce com PR + teste em strip-dizpara-footer.test.ts.
// NUNCA remover palavra solta (ex.: "parar" isolado) — isso quebraria o opt-out real.

// Lição 2026-10-05 (revisor sênior): `[_*]*para\s+...` era quadrático contra
// payload malicioso (`_`.repeat(65_536) → ~3s de CPU). Fix: `(?<![_*])` antes do
// `[_*]*` corta o backtracking — o engine só casa a 1ª corrida de marcadores.
const PATTERNS: RegExp[] = [
  // WhatsApp: "Para não receber mais mensagens, responda PARAR" — com variantes de
  // acento, caixa, formatação do WhatsApp (_itálico_, *negrito*) e pontuação.
  /(?<![_*])[_*]*para\s+n[aã]o\s+receber\s+mais\s+mensagens[,.]?\s*responda\s+parar[.!_*]*/giu,
  /para\s+n[aã]o\s+receber\s+mais\s+mensagens\s+responda\s+parar/giu,
  // E-mail: linha "Se não quiser mais receber ... dizpara.com/descadastrar/..." + link solto
  // (padrões antigos, mantidos por retrocompatibilidade; a URL de descadastro atual é
  // /functions/v1/track/u/<id>, coberto pelo padrão abaixo).
  /se\s+n[aã]o\s+quiser\s+mais\s+receber[^\n]*dizpara\.com\/descadastrar\/[^\s]+/giu,
  /dizpara\.com\/descadastrar\/[a-z0-9]+/gi,
  // E-mail REAL do DizPara (email-unsubscribe-footer.ts): bloco "Não quer mais receber
  // nossos e-mails?" + botão "Descadastrar-me desta lista" + link /track/u/<id>.
  // Cobre resposta do cliente citando o rodapé.
  /n[aã]o\s+quer\s+mais\s+receber\s+nossos\s+e-mails\?/giu,
  /descadastrar-me\s+desta\s+lista/giu,
  /\/track\/u\/[a-z0-9-]+/gi,
]

export function stripDizparaFooter(raw: string): string {
  let out = raw
  for (const p of PATTERNS) out = out.replace(p, '')
  return out
}
