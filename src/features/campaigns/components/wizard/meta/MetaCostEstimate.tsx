// src/features/campaigns/components/wizard/meta/MetaCostEstimate.tsx
//
// Extraído do bloco IIFE inline que existia em CampaignCreateModal.tsx (etapa
// Destinatários) -- agora usa computeMetaCostEstimate pra refletir
// message_mode/categoria/janela de 24h em vez de cobrar por todo mundo
// sempre que existe um template vinculado (Bloco 6b-3, Task 2).
import { CurrencyCircleDollar } from '@phosphor-icons/react'
import { formatBRL, USD_TO_BRL } from '@/shared/lib/currency'
import { computeMetaCostEstimate } from '../../../lib/computeMetaCostEstimate'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

interface Props {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  recipientCount: number
  outsideWindowCount: number
  priceUsd: number | null
}

export function MetaCostEstimate({ mode, template, recipientCount, outsideWindowCount, priceUsd }: Props) {
  if (!template) {
    return (
      <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Sem template selecionado: a mensagem só é entregue a leads que responderam nas últimas 24h (sem custo). Fora dessa janela, o envio falha e não é cobrado.
        </p>
      </div>
    )
  }

  const { payableCount, freeCount, costUsd } = computeMetaCostEstimate({
    mode, category: template.category, recipientCount, outsideWindowCount, priceUsd,
  })

  if (priceUsd === null) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Preço não cadastrado para a categoria {template.category} — custo não pode ser estimado.
        </p>
      </div>
    )
  }

  const priceLabel = priceUsd.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
  const fxLabel = USD_TO_BRL.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
      <CurrencyCircleDollar size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
      <div className="text-xs text-muted-foreground leading-snug">
        <p className="text-foreground font-semibold">
          Custo estimado (template {template.category}): {payableCount} pagos × US$ {priceLabel} × R$ {fxLabel} = {formatBRL(costUsd ?? 0)}
          {freeCount > 0 && ` · ${freeCount} grátis (dentro da janela de 24h)`}
        </p>
        <p className="mt-1 opacity-80">
          {mode === 'combined'
            ? 'Modo combinado: quem está na janela de 24h recebe mensagem livre (grátis); os demais recebem o template (pago).'
            : 'Entregue a qualquer hora, dentro ou fora da janela de 24h — cobrado pela Meta por mensagem enviada com sucesso.'}
        </p>
      </div>
    </div>
  )
}
