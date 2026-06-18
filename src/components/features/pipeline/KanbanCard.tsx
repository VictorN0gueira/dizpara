import { useDraggable } from '@dnd-kit/core'
import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone, Star, WhatsappLogo } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import type { DbLead } from '@/types/database'
import type { InfiniteData } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'

type ColPage = { leads: DbLead[]; total: number }
type ColData = InfiniteData<ColPage>

interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
  channels?: Set<string>
}

const SOURCE_CONFIG: Record<string, { Icon: React.ElementType; label: string; color: string }> = {
  google_maps: { Icon: MapPin,      label: 'Google Maps', color: 'text-brand-cyan' },
  csv:         { Icon: FileText,    label: 'CSV',         color: 'text-muted-foreground' },
  form:        { Icon: Clipboard,   label: 'Formulário',  color: 'text-brand-blue' },
  manual:      { Icon: PencilLine,  label: 'Manual',      color: 'text-muted-foreground' },
}

export function KanbanCard({ lead, stageColor, onClick, channels }: KanbanCardProps) {
  const qc = useQueryClient()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
  })

  const src = SOURCE_CONFIG[lead.source] ?? SOURCE_CONFIG.manual
  const { Icon: SrcIcon } = src
  const visibleTags = lead.tags.slice(0, 2)
  const extraTags = lead.tags.length - 2
  const timeAgo = formatDistanceToNow(new Date(lead.created_at), { addSuffix: true, locale: ptBR })

  async function handleFavToggle(e: React.MouseEvent) {
    e.stopPropagation()
    const newFav = !lead.is_favorite

    // Otimismo: cards do kanban
    qc.setQueriesData<ColData>(
      { queryKey: ['pipeline'], type: 'active' },
      old => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map(p => ({
            ...p,
            leads: p.leads.map(l => l.id === lead.id ? { ...l, is_favorite: newFav } : l),
          })),
        }
      }
    )

    // Otimismo: badge "Favoritos" na sidebar
    qc.setQueryData<number>(['leads-favorites-count', lead.org_id], old =>
      typeof old === 'number' ? Math.max(0, newFav ? old + 1 : old - 1) : old
    )

    try {
      await supabase.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      // Sincroniza contador com o servidor (pode ter divergido por corridas)
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
    } catch {
      // Rollback total
      qc.invalidateQueries({ queryKey: ['pipeline'] })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      toast.error('Erro ao atualizar favorito')
    }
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
        'bg-card border border-border border-l-[3px] rounded-lg shadow-sm p-2.5',
        'cursor-grab active:cursor-grabbing select-none',
        'transition-shadow duration-200 hover:shadow-md hover:shadow-brand-cyan/10',
      ].join(' ')}
    >
      {/* Origem + Score + Favorito */}
      <div className="flex items-center justify-between gap-1.5 mb-1.5">
        <div className="flex items-center gap-1 min-w-0">
          <SrcIcon size={10} className={`shrink-0 ${src.color}`} />
          <span className="text-[10px] text-muted-foreground truncate">{src.label}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
            onClick={handleFavToggle}
            onPointerDown={e => e.stopPropagation()}
            className="p-0.5 rounded hover:bg-muted transition-colors"
            aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star
              size={12}
              weight={lead.is_favorite ? 'fill' : 'regular'}
              className={lead.is_favorite ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
            />
          </button>
        </div>
      </div>

      {/* Nome + canais de campanha */}
      <div className="flex items-center gap-1 mb-1 min-w-0">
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
      </div>

      {/* Localização + Contato compactos */}
      <div className="space-y-0.5 mb-1.5">
        {(lead.city || lead.state) && (
          <p className="text-[10px] text-muted-foreground">
            {[lead.city, lead.state].filter(Boolean).join(', ')}
          </p>
        )}
        {lead.email && (
          <div className="flex items-center gap-1">
            <Envelope size={10} className="text-muted-foreground shrink-0" />
            <span className="text-[10px] text-muted-foreground truncate">{lead.email}</span>
          </div>
        )}
        {lead.phone && (
          <div className="flex items-center gap-1">
            <Phone size={10} className="text-muted-foreground shrink-0" />
            <span className="text-[10px] text-muted-foreground">{lead.phone}</span>
          </div>
        )}
      </div>

      {/* Tags + tempo */}
      <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-border/40">
        <div className="flex items-center gap-1 min-w-0 flex-wrap">
          {visibleTags.map(tag => (
            <Badge key={tag} variant="secondary" className="text-[9px] px-1 py-0 h-3.5 leading-none">
              {tag}
            </Badge>
          ))}
          {extraTags > 0 && (
            <span className="text-[9px] text-muted-foreground">+{extraTags}</span>
          )}
        </div>
        <span className="text-[9px] text-muted-foreground shrink-0 whitespace-nowrap">{timeAgo}</span>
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
