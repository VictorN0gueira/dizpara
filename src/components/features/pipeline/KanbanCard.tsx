import { useDraggable } from '@dnd-kit/core'
import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone, Star } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import type { DbLead } from '@/types/database'
import { db } from '@/lib/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'

interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
}

const SOURCE_CONFIG: Record<string, { Icon: React.ElementType; label: string; color: string }> = {
  google_maps: { Icon: MapPin,      label: 'Google Maps', color: 'text-brand-cyan' },
  csv:         { Icon: FileText,    label: 'CSV',         color: 'text-muted-foreground' },
  form:        { Icon: Clipboard,   label: 'Formulário',  color: 'text-brand-blue' },
  manual:      { Icon: PencilLine,  label: 'Manual',      color: 'text-muted-foreground' },
}

export function KanbanCard({ lead, stageColor, onClick }: KanbanCardProps) {
  const qc = useQueryClient()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
  })

  // Ghost placeholder — mantém useDraggable montado para o drag continuar funcionando
  if (isDragging) {
    return (
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        className="h-[130px] rounded-xl border-2 border-dashed border-border/40 bg-muted/20"
      />
    )
  }

  const src = SOURCE_CONFIG[lead.source] ?? SOURCE_CONFIG.manual
  const { Icon: SrcIcon } = src

  const visibleTags = lead.tags.slice(0, 2)
  const extraTags = lead.tags.length - 2

  const timeAgo = formatDistanceToNow(new Date(lead.created_at), { addSuffix: true, locale: ptBR })

  async function handleFavToggle(e: React.MouseEvent) {
    e.stopPropagation()
    try {
      await db.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      qc.invalidateQueries({ queryKey: ['pipeline'] })
    } catch {
      toast.error('Erro ao atualizar favorito')
    }
  }

  return (
    <div
      ref={setNodeRef}
      style={{ borderLeftColor: stageColor }}
      {...attributes}
      {...listeners}
      onClick={() => onClick(lead)}
      className={[
        'bg-card border border-border border-l-[3px] rounded-xl shadow-sm p-3.5',
        'cursor-grab active:cursor-grabbing select-none',
        'transition-shadow duration-200 hover:shadow-md hover:shadow-brand-cyan/10',
      ].join(' ')}
    >
      {/* Origem + Score + Favorito */}
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-1 min-w-0">
          <SrcIcon size={11} className={`shrink-0 ${src.color}`} />
          <span className="text-[10px] text-muted-foreground truncate">{src.label}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
            onClick={handleFavToggle}
            className="p-0.5 rounded hover:bg-muted transition-colors"
            aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star
              size={13}
              weight={lead.is_favorite ? 'fill' : 'regular'}
              className={lead.is_favorite ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
            />
          </button>
        </div>
      </div>

      {/* Nome */}
      <p className="font-semibold text-sm text-foreground leading-snug mb-0.5 line-clamp-2">
        {lead.name}
      </p>

      {/* Localização */}
      {(lead.city || lead.state) && (
        <p className="text-[11px] text-muted-foreground mb-2.5">
          {[lead.city, lead.state].filter(Boolean).join(', ')}
        </p>
      )}

      {/* Contato */}
      {(lead.email || lead.phone) && (
        <div className="space-y-1 mb-2.5">
          {lead.email && (
            <div className="flex items-center gap-1.5">
              <Envelope size={11} className="text-muted-foreground shrink-0" />
              <span className="text-[11px] text-muted-foreground truncate">{lead.email}</span>
            </div>
          )}
          {lead.phone && (
            <div className="flex items-center gap-1.5">
              <Phone size={11} className="text-muted-foreground shrink-0" />
              <span className="text-[11px] text-muted-foreground">{lead.phone}</span>
            </div>
          )}
        </div>
      )}

      {/* Separador */}
      <div className="border-t border-border/50 mb-2" />

      {/* Tags + tempo */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 flex-wrap min-w-0">
          {visibleTags.map(tag => (
            <Badge key={tag} variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
              {tag}
            </Badge>
          ))}
          {extraTags > 0 && (
            <span className="text-[10px] text-muted-foreground">+{extraTags}</span>
          )}
        </div>
        <span className="text-[10px] text-muted-foreground shrink-0 whitespace-nowrap">{timeAgo}</span>
      </div>
    </div>
  )
}

// Versão overlay durante o drag — sem interação
export function KanbanCardOverlay({ lead, stageColor }: { lead: DbLead; stageColor: string }) {
  const src = SOURCE_CONFIG[lead.source] ?? SOURCE_CONFIG.manual
  const { Icon: SrcIcon } = src

  return (
    <div
      style={{ borderLeftColor: stageColor }}
      className="bg-card border border-border border-l-[3px] rounded-xl shadow-2xl p-3.5 rotate-2 w-72 opacity-95"
    >
      <div className="flex items-center gap-1 mb-2">
        <SrcIcon size={11} className={src.color} />
        <span className="text-[10px] text-muted-foreground">{src.label}</span>
      </div>
      <p className="font-semibold text-sm text-foreground line-clamp-1">{lead.name}</p>
    </div>
  )
}
