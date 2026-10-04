// src/features/campaigns/lib/computeMetaCostEstimate.ts
//
// Estimativa de custo consciente do message_mode e da regra de billing da
// Meta (PMP): MARKETING é sempre cobrado por mensagem entregue;
// UTILITY/AUTHENTICATION só são cobrados FORA da janela de atendimento
// aberta -- dentro da janela essas 2 categorias são gratuitas mesmo
// enviadas via template.
//
// A partir de 1º/out/2026 (ver docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md),
// mensagem de SERVIÇO (modo 'free', e a parte livre do modo 'combined')
// deixa de ser sempre grátis -- só é grátis até a WABA consumir a cota
// mensal de 1.000 mensagens. `freeQuotaRemaining` é opcional e vem de uma
// consulta aproximada (get_org_service_message_usage) -- quando ausente
// (null/undefined), o comportamento anterior (sempre grátis) é preservado,
// já que não temos como saber a cota sem a consulta.
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { WhatsAppTemplateCategory } from '@/shared/types/database'

export interface MetaCostEstimateInput {
  mode: MessageMode
  category: WhatsAppTemplateCategory
  recipientCount: number
  outsideWindowCount: number
  priceUsd: number | null
  /** Quantas mensagens de serviço a WABA ainda pode mandar grátis este mês
   * (aproximado, via get_org_service_message_usage). null/undefined =
   * desconhecido, assume grátis (comportamento anterior). */
  freeQuotaRemaining?: number | null
  /** Preço de referência da categoria SERVICE (whatsapp_conversation_prices),
   * usado só quando o excedente da cota grátis precisa virar custo estimado. */
  servicePriceUsd?: number | null
}

export interface MetaCostEstimateResult {
  payableCount: number
  freeCount: number
  costUsd: number | null
  /** Quantos dos "grátis" na verdade excedem a cota mensal estimada (0 se
   * freeQuotaRemaining não foi informado ou é suficiente). */
  overFreeQuotaCount: number
}

export function computeMetaCostEstimate({
  mode, category, recipientCount, outsideWindowCount, priceUsd, freeQuotaRemaining, servicePriceUsd,
}: MetaCostEstimateInput): MetaCostEstimateResult {
  let payableCount: number
  let freeFormCount: number // quantos destinatários receberiam mensagem de SERVIÇO (livre) nesta estimativa

  if (mode === 'free') {
    payableCount = 0
    freeFormCount = recipientCount
  } else if (mode === 'combined') {
    payableCount = outsideWindowCount
    freeFormCount = recipientCount - outsideWindowCount
  } else {
    payableCount = category === 'MARKETING' ? recipientCount : outsideWindowCount
    freeFormCount = 0
  }

  let overFreeQuotaCount = 0
  let overFreeQuotaCostUsd = 0
  if (freeFormCount > 0 && typeof freeQuotaRemaining === 'number') {
    overFreeQuotaCount = Math.max(0, freeFormCount - Math.max(0, freeQuotaRemaining))
    if (overFreeQuotaCount > 0 && typeof servicePriceUsd === 'number') {
      overFreeQuotaCostUsd = overFreeQuotaCount * servicePriceUsd
    }
  }

  const freeCount = recipientCount - payableCount - overFreeQuotaCount
  const templateCostUsd = priceUsd === null ? null : payableCount * priceUsd
  const costUsd = templateCostUsd === null && overFreeQuotaCostUsd === 0
    ? null
    : (templateCostUsd ?? 0) + overFreeQuotaCostUsd

  return { payableCount, freeCount, costUsd, overFreeQuotaCount }
}
