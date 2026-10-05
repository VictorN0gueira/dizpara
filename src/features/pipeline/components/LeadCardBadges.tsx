// Selos de estado do lead no card do Kanban: 🚫 (descadastrado) ou ⏸️ (pausado).
// Zero mudança de layout — renderiza um <span> ao lado dos outros ícones de
// contato (ver LeadCardParts.tsx:171 CardQuickActions).
// Prioridade: 🚫 vence ⏸️. Lead limpo não renderiza nada.
//
// Fonte dos dados: KanbanColumn.tsx SELECT trará contact_pause_at.

import { Prohibit, Pause } from '@phosphor-icons/react'

export interface LeadCardBadgesProps {
  unsubscribed_whatsapp: boolean
  unsubscribed_email: boolean
  contact_pause_at: string | null
}

export function LeadCardBadges({ unsubscribed_whatsapp, unsubscribed_email, contact_pause_at }: LeadCardBadgesProps) {
  if (unsubscribed_whatsapp || unsubscribed_email) {
    const channel = unsubscribed_whatsapp && unsubscribed_email
      ? 'WhatsApp e e-mail'
      : unsubscribed_whatsapp
        ? 'WhatsApp'
        : 'e-mail'
    return (
      <span
        data-testid="lead-badge-unsubscribed"
        title={`Descadastrado do ${channel}. Nenhum envio automático sai para esta lead.`}
        aria-label={`Lead descadastrado do ${channel}`}
        className="inline-flex items-center text-red-600 dark:text-red-400"
      >
        <Prohibit size={14} weight="bold" />
      </span>
    )
  }

  if (contact_pause_at) {
    return (
      <span
        data-testid="lead-badge-paused"
        title="Mensagem recebida indicou possível pedido de parar. Envio está pausado até revisão. Clique no lead para confirmar ou descartar."
        aria-label="Envio pausado — revisar"
        className="inline-flex items-center text-amber-600 dark:text-amber-400"
      >
        <Pause size={14} weight="bold" />
      </span>
    )
  }

  return null
}
