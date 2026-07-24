import { MapPin, FileText, Clipboard, PencilLine, PencilSimple, Envelope, Phone, Robot, Buildings, Globe, NotePencil, BellSlash, Broadcast as RadarIcon, Star, WhatsappLogo, Eye, CheckSquare, Square } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar'
import { getInitials } from '@/lib/utils'
import { scoreTier, TIER_META } from '@/lib/leadScoring'
import { isBrazilianMobile, toWaNumber } from '@/lib/phone'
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

// Tags que o qualificador de IA escreve (supabase/functions/trigger-processor/index.ts) —
// strings fixas, NUNCA alterar aqui. O valor é só um rótulo amigável pro tooltip.
export const AI_TAG_META: Record<string, string> = {
  'qualificado-ia': 'Qualificado pela IA',
  'descartado-ia': 'Descartado pela IA',
  'bot-detectado': 'Bot detectado pela IA',
  'lead-suspeito-ia': 'Suspeito segundo a IA',
}

export function AiQualifierBadge({ tags }: { tags: string[] }) {
  const aiTag = tags.find(t => t in AI_TAG_META)
  if (!aiTag) return null
  return (
    <span
      title={AI_TAG_META[aiTag]}
      className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-violet-100 dark:bg-violet-950/50 shrink-0"
    >
      <Robot size={10} weight="fill" className="text-violet-600 dark:text-violet-400" />
    </span>
  )
}

export function LeadTagsFooter({ tags, createdAt }: { tags: string[]; createdAt: string }) {
  // Tags da IA (qualificado-ia, etc.) já são representadas pelo AiQualifierBadge —
  // escondidas aqui pra não aparecer duplicado. Nunca altera a string da tag em si.
  const displayTags = tags.filter(t => !(t in AI_TAG_META))
  const visibleTags = displayTags.slice(0, 2)
  const extraTags = displayTags.length - 2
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

export function LeadAvatar({ photoUrl, name, size = 22 }: { photoUrl: string | null; name: string; size?: number }) {
  const isValidUrl = !!photoUrl && /^https?:\/\//.test(photoUrl)
  return (
    <Avatar style={{ width: size, height: size }} className="shrink-0">
      {isValidUrl && <AvatarImage src={photoUrl!} alt={name} className="object-cover" />}
      <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white font-bold text-[9px]">
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  )
}

interface LeadQualitySignalsData {
  whatsapp_valid: boolean | null
  company_name: string | null
  cnpj: string | null
  rating: number | null
  review_count: number | null
  category: string | null
  website: string | null
  notes: string | null
  radar_status: 'pendente' | 'aceito' | 'arquivado' | null
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
}

export function LeadQualitySignals({ lead }: { lead: LeadQualitySignalsData }) {
  const hasCompany = !!(lead.company_name || lead.cnpj)
  const hasWebsite = !!lead.website && /^https?:\/\//.test(lead.website)
  const isOptedOut = lead.unsubscribed_email || lead.unsubscribed_whatsapp
  const hasAny = lead.radar_status === 'aceito' || lead.whatsapp_valid != null || hasCompany ||
    lead.rating != null || !!lead.category || hasWebsite || !!lead.notes || isOptedOut

  if (!hasAny) return null

  return (
    <div className="flex items-center gap-1.5 flex-wrap mb-1.5 text-[10px]">
      {lead.radar_status === 'aceito' && (
        <span
          title="Encontrado pelo Radar de Oportunidades"
          className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-fuchsia-100 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-400"
        >
          <RadarIcon size={9} /> Radar
        </span>
      )}
      {lead.whatsapp_valid === true && (
        <span title="WhatsApp válido" className="text-green-600 dark:text-green-400">
          <WhatsappLogo size={11} weight="fill" />
        </span>
      )}
      {lead.whatsapp_valid === false && (
        <span title="WhatsApp inválido" className="text-red-400">
          <WhatsappLogo size={11} />
        </span>
      )}
      {hasCompany && (
        <span
          title={lead.cnpj ?? undefined}
          className="inline-flex items-center gap-0.5 text-muted-foreground truncate max-w-[100px]"
        >
          <Buildings size={10} className="shrink-0" /> {lead.company_name ?? lead.cnpj}
        </span>
      )}
      {lead.rating != null && (
        <span className="inline-flex items-center gap-0.5 text-amber-500">
          <Star size={9} weight="fill" /> {lead.rating.toFixed(1)}
          {lead.review_count != null && ` (${lead.review_count})`}
        </span>
      )}
      {lead.category && (
        <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 leading-none">
          {lead.category}
        </Badge>
      )}
      {hasWebsite && (
        <a
          href={lead.website!}
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => e.stopPropagation()}
          onPointerDown={e => e.stopPropagation()}
          title={lead.website ?? undefined}
          aria-label={`Visitar site: ${lead.website}`}
          className="text-brand-blue hover:opacity-70"
        >
          <Globe size={10} />
        </a>
      )}
      {lead.notes && (
        <span title="Tem anotação">
          <NotePencil size={10} className="text-muted-foreground" />
        </span>
      )}
      {isOptedOut && (
        <span title="Descadastrado — não perturbe" className="inline-flex items-center gap-0.5 text-red-500">
          <BellSlash size={10} /> Opt-out
        </span>
      )}
    </div>
  )
}

export function LeadScoreBar({ score }: { score: number | null }) {
  const tier = scoreTier(score)
  const pct = Math.max(0, Math.min(100, score ?? 0))
  return (
    <div className="h-1 w-full rounded-full bg-muted overflow-hidden mt-1.5">
      <div className={`h-full rounded-full ${TIER_META[tier].bar}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

export function SelectCheckbox({
  checked, onSelect, className = '',
}: {
  checked: boolean
  onSelect: (shiftKey: boolean) => void
  className?: string
}) {
  return (
    <button
      onClick={e => { e.stopPropagation(); onSelect(e.shiftKey) }}
      onPointerDown={e => e.stopPropagation()}
      title={checked ? 'Remover da seleção' : 'Selecionar'}
      aria-label={checked ? 'Remover da seleção' : 'Selecionar'}
      className={`shrink-0 p-0.5 rounded hover:bg-muted ${className}`}
    >
      {checked
        ? <CheckSquare size={14} weight="fill" className="text-brand-blue" />
        : <Square size={14} className="text-muted-foreground/40 hover:text-muted-foreground" />}
    </button>
  )
}

interface QuickActionsLeadData {
  phone: string | null
  email: string | null
  unsubscribed_whatsapp: boolean
  unsubscribed_email: boolean
  is_favorite: boolean
}

export function CardQuickActions({
  lead, onEdit, onDetails, onToggleFavorite, className = '',
}: {
  lead: QuickActionsLeadData
  onEdit: () => void
  onDetails: () => void
  onToggleFavorite?: () => void
  className?: string
}) {
  const waHref = lead.phone && !lead.unsubscribed_whatsapp && isBrazilianMobile(lead.phone)
    ? `https://wa.me/${toWaNumber(lead.phone)}`
    : null
  // Bare endereço só — sem isso, um e-mail forjado com "?cc=..." vira
  // parâmetro de mailto (CC/BCC arbitrário) em vez de parte do endereço.
  const isBareEmail = !!lead.email && /^[^\s@?&%]+@[^\s@?&%]+\.[^\s@?&%]+$/.test(lead.email)
  const mailHref = isBareEmail && !lead.unsubscribed_email
    ? `mailto:${lead.email}`
    : null

  function stop(e: React.SyntheticEvent) {
    e.stopPropagation()
  }

  return (
    <div className={`flex items-center gap-0.5 ${className}`} onPointerDown={stop}>
      {waHref ? (
        <a
          href={waHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={stop}
          title="Abrir WhatsApp"
          aria-label="Abrir WhatsApp"
          className="p-1 rounded hover:bg-green-100 dark:hover:bg-green-950/40 text-green-600 dark:text-green-400"
        >
          <WhatsappLogo size={12} weight="fill" />
        </a>
      ) : (
        <span className="p-1 text-muted-foreground/30" title="Sem WhatsApp disponível">
          <WhatsappLogo size={12} />
        </span>
      )}
      {mailHref ? (
        <a
          href={mailHref}
          onClick={stop}
          title="Enviar e-mail"
          aria-label="Enviar e-mail"
          className="p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-950/40 text-brand-blue"
        >
          <Envelope size={12} />
        </a>
      ) : (
        <span className="p-1 text-muted-foreground/30" title="Sem e-mail disponível">
          <Envelope size={12} />
        </span>
      )}
      <button
        onClick={e => { stop(e); onEdit() }}
        title="Editar lead"
        aria-label="Editar lead"
        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
      >
        <PencilSimple size={12} />
      </button>
      <button
        onClick={e => { stop(e); onDetails() }}
        title="Ver detalhes"
        aria-label="Ver detalhes"
        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
      >
        <Eye size={12} />
      </button>
      {onToggleFavorite && (
        <button
          onClick={e => { stop(e); onToggleFavorite() }}
          title={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          className="p-1 rounded hover:bg-muted"
        >
          <Star
            size={12}
            weight={lead.is_favorite ? 'fill' : 'regular'}
            className={lead.is_favorite ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
          />
        </button>
      )}
    </div>
  )
}
