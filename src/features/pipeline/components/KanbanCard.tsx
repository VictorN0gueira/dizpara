import { useDraggable } from '@dnd-kit/core'
import { ChatCircleDots, Envelope, Star, WhatsappLogo } from '@phosphor-icons/react'
import { LeadScoreBadge } from '@/features/leads/components/LeadScoreBadge'
import { MemberAvatar } from '@/shared/ui/MemberAvatar'
import { SourceBadge, LeadContactInfo, LeadTagsFooter, LeadAvatar, AiQualifierBadge, LeadQualitySignals, LeadScoreBar, CardQuickActions, SelectCheckbox } from './LeadCardParts'
import { LeadCardBadges } from './LeadCardBadges'
import { useLeadFavorite } from '@/shared/hooks/useLeadFavorite'
import type { DbLead, DbOrgMember } from '@/shared/types/database'

interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
  onEditLead: (lead: DbLead) => void
  channels?: Set<string>
  isWithin24h?: boolean
  assignedMember?: DbOrgMember | null
  isSelected?: boolean
  onSelect?: (shiftKey: boolean) => void
}

export function KanbanCard({ lead, stageColor, onClick, onEditLead, channels, isWithin24h = false, assignedMember = null, isSelected = false, onSelect }: KanbanCardProps) {
  const { isFavorited, toggleFavorite, isTogglingFavorite } = useLeadFavorite()
  const favorited = isFavorited(lead.id)
  const togglingFavorite = isTogglingFavorite(lead.id)
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
  })

  function handleFavToggle(e: React.MouseEvent) {
    e.stopPropagation()
    toggleFavorite(lead.id)
  }

  // Ghost: estrutura esqueleto que acompanha a altura real do card
  if (isDragging) {
    return (
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        className="rounded-lg border-2 border-dashed border-border/40 bg-muted/10 p-2.5"
      >
        <div className="flex items-center justify-between gap-1.5 mb-1.5">
          <div className="h-2.5 rounded-full bg-muted/50 w-14" />
          <div className="h-4 rounded bg-muted/50 w-8" />
        </div>
        <div className="h-3 rounded bg-muted/50 w-3/4 mb-1" />
        {(lead.email || lead.phone || lead.city) && (
          <div className="space-y-0.5 mb-1.5">
            {lead.city && <div className="h-2.5 rounded bg-muted/40 w-1/2" />}
            {lead.email && <div className="h-2.5 rounded bg-muted/40 w-2/3" />}
            {lead.phone && <div className="h-2.5 rounded bg-muted/40 w-1/2" />}
          </div>
        )}
        <div className="flex justify-between pt-1.5 border-t border-border/20">
          <div className="h-2.5 rounded-full bg-muted/40 w-10" />
          <div className="h-2.5 rounded bg-muted/40 w-14" />
        </div>
      </div>
    )
  }

  return (
    <div
      ref={setNodeRef}
      style={{ borderLeftColor: stageColor }}
      {...attributes}
      {...listeners}
      onClick={() => onClick(lead)}
      className={[
        'group bg-card border border-l-[3px] rounded-lg shadow-sm p-2.5',
        isSelected ? 'border-brand-blue ring-1 ring-brand-blue/40' : 'border-border',
        'cursor-grab active:cursor-grabbing select-none',
        'transition-shadow duration-200 hover:shadow-md hover:shadow-brand-cyan/10',
      ].join(' ')}
    >
      {/* Origem + selo de IA + Score + Favorito */}
      <div className="flex items-center justify-between gap-1.5 mb-1.5">
        <div className="flex items-center gap-1 min-w-0">
          {onSelect && (
            <SelectCheckbox
              checked={isSelected}
              onSelect={onSelect}
              className={isSelected ? '' : 'opacity-0 group-hover:opacity-100'}
            />
          )}
          <SourceBadge source={lead.source} />
          <AiQualifierBadge aiNotes={lead.ai_notes} />
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {assignedMember && (
            <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
          )}
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
            onClick={handleFavToggle}
            onPointerDown={e => e.stopPropagation()}
            disabled={togglingFavorite}
            className="p-0.5 rounded hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-wait"
            aria-label={favorited ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star
              size={12}
              weight={favorited ? 'fill' : 'regular'}
              className={favorited ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
            />
          </button>
        </div>
      </div>

      {/* Avatar + Nome + canais de campanha */}
      <div className="flex items-center gap-1.5 mb-1 min-w-0">
        <LeadAvatar photoUrl={lead.photo_url} name={lead.name} size={20} />
        <p className="font-semibold text-[13px] text-foreground leading-snug line-clamp-1 flex-1 min-w-0">
          {lead.name}
        </p>
        {channels && channels.size > 0 && (
          <div className="flex items-center gap-0.5 shrink-0">
            {channels.has('email') && (
              <span title="Campanha de e-mail enviada">
                <Envelope size={11} weight="fill" className="text-brand-blue opacity-80" />
              </span>
            )}
            {channels.has('whatsapp') && (
              <span title="Campanha de WhatsApp enviada">
                <WhatsappLogo size={11} weight="fill" className="text-green-500 opacity-80" />
              </span>
            )}
          </div>
        )}
        {isWithin24h && (
          <span title="Respondeu no WhatsApp nas últimas 24h">
            <ChatCircleDots size={11} weight="fill" className="text-green-500 opacity-80" />
          </span>
        )}
        {/* Lição 2026-10-05: visibilidade de descadastro/pausa no funil. 🚫 vence ⏸️. */}
        <LeadCardBadges
          unsubscribed_whatsapp={!!lead.unsubscribed_whatsapp}
          unsubscribed_email={!!lead.unsubscribed_email}
          contact_pause_at={(lead as DbLead & { contact_pause_at?: string | null }).contact_pause_at ?? null}
        />
      </div>

      <LeadQualitySignals lead={lead} />
      <LeadContactInfo lead={lead} />

      {/* Ações rápidas — reveladas no hover, sem empurrar o card quando fechadas */}
      <CardQuickActions
        lead={lead}
        onEdit={() => onEditLead(lead)}
        onDetails={() => onClick(lead)}
        className="h-0 opacity-0 overflow-hidden group-hover:h-6 group-hover:opacity-100 group-focus-within:h-6 group-focus-within:opacity-100 transition-all duration-150"
      />

      <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
      <LeadScoreBar score={lead.lead_score} />
    </div>
  )
}

// Versão overlay durante o drag — sem interação
export function KanbanCardOverlay({ lead, stageColor }: { lead: DbLead; stageColor: string }) {
  return (
    <div
      style={{ borderLeftColor: stageColor }}
      className="bg-card border border-border border-l-[3px] rounded-xl shadow-2xl p-3.5 rotate-2 w-72 opacity-95"
    >
      <div className="mb-2">
        <SourceBadge source={lead.source} iconSize={11} />
      </div>
      <p className="font-semibold text-sm text-foreground line-clamp-1">{lead.name}</p>
    </div>
  )
}
