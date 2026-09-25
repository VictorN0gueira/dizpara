// src/features/campaigns/lib/computeMetaCostEstimate.ts
//
// Estimativa de custo consciente do message_mode (Bloco 6a/6b) e da regra
// real de billing da Meta (PMP, documentada no CLAUDE.md deste projeto):
// MARKETING é sempre cobrado por mensagem entregue; UTILITY/AUTHENTICATION
// só são cobrados FORA da janela de atendimento aberta (mesma janela de
// 24h que within24hSetWizard já estima) -- dentro da janela essas 2
// categorias são gratuitas mesmo enviadas via template. Achado real: a
// estimativa anterior (antes deste bloco) tratava "tem template" como
// binário, cobrando por TODOS os destinatários em qualquer modo/categoria.
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { WhatsAppTemplateCategory } from '@/shared/types/database'

export interface MetaCostEstimateInput {
  mode: MessageMode
  category: WhatsAppTemplateCategory
  recipientCount: number
  outsideWindowCount: number // quantos dos destinatários NÃO responderam nas últimas 24h
  priceUsd: number | null // null = sem preço cadastrado pra essa categoria (whatsapp_conversation_prices)
}

export interface MetaCostEstimateResult {
  payableCount: number
  freeCount: number
  costUsd: number | null
}

export function computeMetaCostEstimate({ mode, category, recipientCount, outsideWindowCount, priceUsd }: MetaCostEstimateInput): MetaCostEstimateResult {
  let payableCount: number
  if (mode === 'free') {
    payableCount = 0
  } else if (mode === 'combined') {
    // só quem está FORA da janela recebe template no combinado -- quem
    // está dentro recebe mensagem livre, sempre grátis.
    payableCount = outsideWindowCount
  } else {
    // mode === 'template': MARKETING sempre cobra todo mundo; UTILITY/
    // AUTHENTICATION só cobram fora da janela (dentro é grátis via CSW).
    payableCount = category === 'MARKETING' ? recipientCount : outsideWindowCount
  }

  const freeCount = recipientCount - payableCount
  const costUsd = priceUsd === null ? null : payableCount * priceUsd

  return { payableCount, freeCount, costUsd }
}
