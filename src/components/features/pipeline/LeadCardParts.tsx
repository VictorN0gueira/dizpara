import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'

export const SOURCE_CONFIG: Record<string, { Icon: React.ElementType; label: string; color: string }> = {
  google_maps: { Icon: MapPin,      label: 'Google Maps', color: 'text-brand-cyan' },
  csv:         { Icon: FileText,    label: 'CSV',         color: 'text-muted-foreground' },
  form:        { Icon: Clipboard,   label: 'Formulário',  color: 'text-brand-blue' },
  manual:      { Icon: PencilLine,  label: 'Manual',      color: 'text-muted-foreground' },
}

export function SourceBadge({ source, iconSize = 10 }: { source: string; iconSize?: number }) {
  const src = SOURCE_CONFIG[source] ?? SOURCE_CONFIG.manual
  const { Icon } = src
  return (
    <div className="flex items-center gap-1 min-w-0">
      <Icon size={iconSize} className={`shrink-0 ${src.color}`} />
      <span className="text-[10px] text-muted-foreground truncate">{src.label}</span>
    </div>
  )
}

export function LeadContactInfo({ lead }: { lead: { city: string | null; state: string | null; email: string | null; phone: string | null } }) {
  return (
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
  )
}

export function LeadTagsFooter({ tags, createdAt }: { tags: string[]; createdAt: string }) {
  const visibleTags = tags.slice(0, 2)
  const extraTags = tags.length - 2
  const timeAgo = formatDistanceToNow(new Date(createdAt), { addSuffix: true, locale: ptBR })
  return (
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
  )
}
