// src/shared/lib/messageVars.ts
//
// Espelho frontend MÍNIMO de supabase/functions/_shared/message-vars.ts --
// criado na Fase 3 (Bloco 2a) porque src/shared/lib/whatsappTemplate/bindings.ts
// precisa de interpolateVars() pra resolver preview local no wizard (Bloco 6)
// e nenhum espelho frontend existia ainda (checado antes de criar: só
// existe o backend em supabase/functions/_shared/message-vars.ts).
//
// Contém SÓ o necessário pra bindings.ts funcionar -- interpolateVars() +
// o tipo MessageVarsLead. NÃO traz interpolateMessageBody/appendOptOutFooter/
// truncateCaption (truncamento e rodapé de opt-out são responsabilidade do
// envio real no backend, não de preview no frontend).

export interface MessageVarsLead {
  name: string
  email?: string | null
  phone?: string | null
  city?: string | null
  category?: string | null
}

// Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement.
function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/\$/g, '$$$$')
}

/**
 * Substitui {nome}/{email}/{telefone}/{cidade}/{empresa}/{data}/{hora} — sem
 * truncar. Mesma lógica do backend (_shared/message-vars.ts) -- ver ali pro
 * histórico completo de por que a função tem esse shape.
 *
 * Grupos não têm dados de lead — {nome}/{email}/{telefone}/{cidade}/{empresa}
 * ficam literais no texto. {data}/{hora} não dependem de lead e são
 * substituídas normalmente em qualquer caso.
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
