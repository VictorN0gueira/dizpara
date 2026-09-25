// src/shared/lib/whatsappTemplate/limits.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-limits.ts
// -- cópia direta, sem imports internos.
//
// Limites reais da Graph API pra templates (tabela "Fatos da Meta" do plano
// de Fase 3, confirmados por documentação oficial + spikes ao vivo do
// Bloco 0 -- o limite de payload de botão em TEMPLATE, por exemplo, é
// 128 chars e não 256 como se assumia antes do teste real).

export const TEMPLATE_LIMITS = {
  header: {
    textChars: 60,
    textMaxVariables: 1, // só {{1}}, nunca {{2}}
  },
  body: {
    chars: 1024,
  },
  footer: {
    chars: 60,
  },
  buttons: {
    maxTotal: 10,
    maxQuickReply: 10,
    maxUrl: 2,
    maxPhoneNumber: 1,
    maxCopyCode: 1,
    textChars: 25,
    copyCodeChars: 20,
    // Achado ao vivo (Bloco 0, T1): a Meta rejeita payload de QUICK_REPLY
    // acima de 128 chars com #132005 ("Translated text too long") -- nosso
    // próprio payload dzp1.<idx>.<intent> nunca chega perto disso, mas o
    // limite entra aqui pra validar template importado do WhatsApp Manager
    // (que pode ter payload de terceiro).
    quickReplyPayloadChars: 128,
  },
  carousel: {
    minCards: 2,
    maxCards: 10,
    cardBodyChars: 160,
    maxButtonsPerCard: 2,
    // Carrossel de template só é aceito em categoria MARKETING (documentação
    // oficial da Meta).
    onlyCategory: 'MARKETING',
  },
} as const

// Categorias/edição: aprovado só edita 1x/24h, 10x/30d, nunca muda
// categoria (usado por validate.ts no modo "edição de aprovado").
export const TEMPLATE_EDIT_LIMITS = {
  maxEditsPer24h: 1,
  maxEditsPer30d: 10,
} as const
