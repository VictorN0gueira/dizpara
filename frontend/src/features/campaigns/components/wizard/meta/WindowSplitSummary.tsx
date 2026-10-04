// src/features/campaigns/components/wizard/meta/WindowSplitSummary.tsx
//
// Resumo compacto (sem R$, só contagem) de quantos destinatários vão
// receber mensagem GRÁTIS (dentro da janela) vs PAGA (via template) --
// complementa MetaCostEstimate, que foca no valor em R$. Só relevante em
// modo 'combined' (nos modos 'template'/'free' puros todo mundo tem o
// mesmo destino, não há split pra resumir). Bloco 6b-3, Task 3.
import { computeMetaCostEstimate } from '../../../lib/computeMetaCostEstimate'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

interface Props {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  recipientCount: number
  outsideWindowCount: number
}

export function WindowSplitSummary({ mode, template, recipientCount, outsideWindowCount }: Props) {
  if (mode !== 'combined' || !template || recipientCount === 0) return null
  const { payableCount, freeCount } = computeMetaCostEstimate({ mode, category: template.category, recipientCount, outsideWindowCount, priceUsd: 0 })
  return (
    <p className="text-[11px] text-muted-foreground">
      {freeCount} livre (grátis) · {payableCount} template (pago)
    </p>
  )
}
