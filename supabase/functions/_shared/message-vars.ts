// Interpolação de variáveis do corpo da mensagem de WhatsApp — extraída de
// send-whatsapp/index.ts, onde a MESMA cadeia de .replace() existia
// duplicada byte a byte em dois lugares (loop multi-instância e loop
// single-instance/legacy). Fase 5 do plano de "Mensagens Interativas do
// WhatsApp" — extração pura, ZERO mudança de comportamento: ambos os
// call-sites passam a chamar esta função em vez de repetir a cadeia.
//
// Escopo desta função é só interpolação + truncamento — a seleção de
// variante (bodyVariants/winnerVariantIdx) e o resolveSpintax() continuam
// nos dois call-sites, porque não fazem parte da cadeia de .replace()
// duplicada (o plano restringe esta fase à cadeia em si).

export interface MessageVarsLead {
  name: string
  email?: string | null
  phone?: string | null
  city?: string | null
  category?: string | null
}

// WhatsApp limita ~4096 chars; truncar antes evita rejeição silenciosa pela Evolution API.
const MAX_BODY_CHARS = 3800
const TRUNCATION_SUFFIX = '…'

// Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement.
function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/\$/g, '$$$$')
}

/**
 * Substitui {nome}/{email}/{telefone}/{cidade}/{empresa}/{data}/{hora} — sem
 * truncar. Extraída pra ser reusada por _shared/interactive-interpolate.ts
 * (Fase 7), que interpola título/rodapé/rótulos de botão de uma interativa e
 * não deve herdar o truncamento de 3800 chars, que é específico do corpo de
 * mensagem de texto.
 *
 * Grupos não têm dados de lead — {nome}/{email}/{telefone}/{cidade}/{empresa}
 * ficam literais no texto (usuário é avisado disso na UI). {data}/{hora} não
 * dependem de lead e são substituídas normalmente em qualquer caso.
 */
export function interpolateVars(
  raw: string,
  lead: MessageVarsLead | null,
  isGroup: boolean,
  now: Date = new Date(),
): string {
  const dataStr = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const horaStr = now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })

  return isGroup
    ? raw
        .replace(/\{data\}/g, dataStr)
        .replace(/\{hora\}/g, horaStr)
    : raw
        .replace(/\{nome\}/g, esc(lead?.name))
        .replace(/\{email\}/g, esc(lead?.email))
        .replace(/\{telefone\}/g, esc(lead?.phone))
        .replace(/\{cidade\}/g, esc(lead?.city))
        .replace(/\{empresa\}/g, esc(lead?.category))
        .replace(/\{data\}/g, dataStr)
        .replace(/\{hora\}/g, horaStr)
}

/**
 * Interpola {nome}/{email}/{telefone}/{cidade}/{empresa}/{data}/{hora} no corpo
 * já selecionado (variante + spintax resolvidos pelo chamador) e trunca pro
 * limite do WhatsApp.
 */
export function interpolateMessageBody(
  rawBody: string,
  lead: MessageVarsLead | null,
  isGroup: boolean,
  now: Date = new Date(),
): string {
  const bodyRaw = interpolateVars(rawBody, lead, isGroup, now)
  return bodyRaw.length > MAX_BODY_CHARS ? bodyRaw.slice(0, MAX_BODY_CHARS) + TRUNCATION_SUFFIX : bodyRaw
}
