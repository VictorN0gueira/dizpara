import { Code, MapPin, FileText, Clipboard, PencilLine, PencilSimple, Envelope, Phone, Robot, Star, WhatsappLogo, Eye, CheckSquare, Square } from '@phosphor-icons/react'
import { Badge } from '@/shared/ui/badge'
import { Avatar, AvatarImage, AvatarFallback } from '@/shared/ui/avatar'
import { getInitials, cn } from '@/shared/lib/utils'
import { scoreTier, TIER_META } from '@/shared/lib/leadScoring'
import { isBrazilianMobile, toWaNumber } from '@/shared/lib/phone'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { resolveAiBadgeMeta } from './aiQualifierBadge'
import { SENTIMENT_META } from '@/features/leads/components/AiNoteCard'
import type { AiNoteEntry } from '@/shared/types/database'

// LeadQualitySignals foi extraído (Fase 2.0 do plano de melhorias) pra
// src/components/features/leads/LeadQualitySignals.tsx — vira uma camada
// compartilhada com a lista de Leads, LeadGroupDetail e a seleção de
// destinatários de campanha, não só o Pipeline. Re-exportado aqui pra não
// quebrar os imports existentes em Pipeline.tsx/KanbanCard.tsx.
export { LeadQualitySignals, type LeadQualitySignalsData } from '@/features/leads/components/LeadQualitySignals'

export const SOURCE_CONFIG: Record<string, { Icon: React.ElementType; label: string; color: string }> = {
  google_maps: { Icon: MapPin,      label: 'Google Maps', color: 'text-brand-cyan' },
  csv:         { Icon: FileText,    label: 'CSV',         color: 'text-muted-foreground' },
  form:        { Icon: Clipboard,   label: 'Formulário',  color: 'text-brand-blue' },
  manual:      { Icon: PencilLine,  label: 'Manual',      color: 'text-muted-foreground' },
  api:         { Icon: Code,        label: 'API',         color: 'text-indigo-600' },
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

// Tags que o qualificador de IA escreve (supabase/functions/trigger-processor/index.ts,
// supabase/functions/qualify-leads-manual/index.ts,
// supabase/functions/classify-lead-responses/index.ts) — strings fixas, NUNCA
// alterar aqui. O valor é só um rótulo amigável pro tooltip.
export const AI_TAG_META: Record<string, string> = {
  'qualificado-ia': 'Qualificado pela IA',
  'descartado-ia': 'Descartado pela IA',
  'bot-detectado': 'Bot detectado pela IA',
  'lead-suspeito-ia': 'Suspeito segundo a IA',
  // Fase 4.3 — qualificação de PERFIL sob demanda (não muda status, só tag+nota)
  'perfil-promissor-ia': 'Perfil promissor (IA)',
  'perfil-fraco-ia': 'Perfil fraco (IA)',
  // Fase 4.4 — classificação da INTENÇÃO da resposta de WhatsApp (não muda status, só tag+nota)
  'resposta-interessado-ia': 'Resposta: interessado (IA)',
  'resposta-sem-interesse-ia': 'Resposta: sem interesse (IA)',
  'resposta-duvida-ia': 'Resposta: dúvida (IA)',
}

export function AiQualifierBadge({ aiNotes }: { aiNotes: AiNoteEntry[] | null }) {
  const meta = resolveAiBadgeMeta(aiNotes)
  if (!meta) return null
  const colors = SENTIMENT_META[meta.sentiment]
  return (
    <span
      title={meta.tooltip}
      className={cn('inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0', colors.bg)}
    >
      <Robot size={10} weight="fill" className={colors.text} />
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
  lead, onEdit, onDetails, onToggleFavorite, isFavorited, isTogglingFavorite = false, className = '',
}: {
  lead: QuickActionsLeadData
  onEdit: () => void
  onDetails: () => void
  onToggleFavorite?: () => void
  // Fase 9 da auditoria: lead.is_favorite é coluna morta desde a migration 152
  // (favoritos são por-usuário, em lead_favorites) — quando o chamador sabe o
  // estado real (via useLeadFavorite), passa aqui em vez de confiar no lead.
  isFavorited?: boolean
  // Desabilita o botão enquanto um toggle pro mesmo lead está em voo — sem
  // isso, clique duplo em rede lenta dispara 2 chamadas concorrentes de
  // toggle_lead_favorite (não é idempotente por valor), estado imprevisível.
  isTogglingFavorite?: boolean
  className?: string
}) {
  const favorited = isFavorited ?? lead.is_favorite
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
          disabled={isTogglingFavorite}
          title={favorited ? 'Remover favorito' : 'Marcar favorito'}
          aria-label={favorited ? 'Remover favorito' : 'Marcar favorito'}
          className="p-1 rounded hover:bg-muted disabled:opacity-40 disabled:cursor-wait"
        >
          <Star
            size={12}
            weight={favorited ? 'fill' : 'regular'}
            className={favorited ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
          />
        </button>
      )}
    </div>
  )
}
