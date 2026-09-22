// src/shared/lib/whatsappConversationPrice.ts
//
// Resolve o preço USD por conversa de um template Meta pela categoria,
// usando a tabela whatsapp_conversation_prices (BR). Extraído de
// TemplateEditorModal.tsx (Fase 2, Bloco 4) pra ser reusado também pelo
// wizard de campanha, que precisa do mesmo calculo pra estimar custo
// real usando a categoria do template escolhido em vez de assumir
// MARKETING sempre.
//
// Tipo de `category` é WhatsAppUsageCategory (= WhatsAppTemplateCategory
// | 'SERVICE'), não WhatsAppTemplateCategory sozinho -- confirmado lendo
// DbWhatsAppConversationPrice.category em database.ts: a tabela também
// carrega o preço (sempre 0, hoje) da categoria SERVICE, usada quando a
// campanha Meta manda texto livre dentro da janela de 24h.

import type { DbWhatsAppConversationPrice, WhatsAppUsageCategory } from '@/shared/types/database'

export function resolvePrice(category: WhatsAppUsageCategory, prices: DbWhatsAppConversationPrice[]): number | null {
  const today = new Date().toISOString().slice(0, 10)
  const candidates = prices
    .filter(p => p.category === category && p.effective_from <= today)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))
  return candidates[0]?.price_usd ?? null
}
