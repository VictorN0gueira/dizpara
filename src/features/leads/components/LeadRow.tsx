import { useState, memo, type MouseEvent } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import {
  CheckSquare,
  Square,
  Star,
  FileText,
  MapPin,
  Phone,
  EnvelopeSimple,
  Globe,
  PencilSimple,
  Trash,
  Eye,
  CursorClick,
  ChatCircleDots,
  Code,
} from '@phosphor-icons/react'
import type { DbLead, DbOrgMember, LeadStatus } from '@/shared/types/database'
import { getStatusConfig, type PipelineStageLookup } from '@/shared/lib/leadStatusConfig'
import { cn } from '@/shared/lib/utils'
import { safeHttpUrl } from '@/shared/lib/safeUrl'
import { LeadScoreBadge } from '@/features/leads/components/LeadScoreBadge'
import { LeadQualitySignals } from '@/features/leads/components/LeadQualitySignals'
import { MemberAvatar } from '@/shared/ui/MemberAvatar'

// Extraído de Leads.tsx (Fase 1.2 do plano de melhorias) — comportamento
// idêntico ao original, só movido pra arquivo próprio + memoizado. Antes,
// cada tecla digitada na busca re-renderizava as ~20 linhas da página inteira
// mesmo sem nenhum dado do lead ter mudado.
const avatarBg: Record<LeadStatus, string> = {
  novo:       'bg-brand-cyan/15 text-brand-cyan',
  em_contato: 'bg-brand-blue/15 text-brand-blue',
  qualificado: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400',
  descartado: 'bg-muted text-muted-foreground',
  vendido: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400',
}
// Colunas de pipeline dinâmicas (migration 546): lead.status pode ser um
// slug customizado fora deste Record -- indexação direta não quebra (vira
// "undefined" dentro do template literal, uma classe CSS inexistente e
// inofensiva), mas o avatar fica sem cor nenhuma. Fallback neutro, mesma
// causa raiz do crash de statusConfig corrigido logo abaixo.
const FALLBACK_AVATAR_BG = 'bg-muted text-muted-foreground'

export function LeadAvatar({ lead, initial }: { lead: DbLead; initial: string }) {
  const [imgFailed, setImgFailed] = useState(false)
  if (lead.photo_url && !imgFailed) {
    return (
      <div className="w-9 h-9 rounded-xl overflow-hidden flex-shrink-0 bg-muted ring-1 ring-border/40">
        <img
          src={lead.photo_url}
          alt={lead.name}
          loading="lazy"
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
      </div>
    )
  }
  return (
    <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-sm font-bold flex-shrink-0 ${(avatarBg as Record<string, string | undefined>)[lead.status] ?? FALLBACK_AVATAR_BG}`}>
      {initial}
    </div>
  )
}

export interface LeadLastInteraction {
  campaign_count: number
  last_sent_at: string | null
  last_status: string
}

interface LeadRowProps {
  lead: DbLead
  selected: boolean
  /** Estágios ativos da org (migration 546) -- resolve o label real de um
   * estágio customizado em getStatusConfig; sem isso cai no slug cru. */
  stages?: PipelineStageLookup[]
  assignedMember?: DbOrgMember | null
  /** Fase 2.3 — agregado de campaign_recipients, undefined enquanto carrega. */
  lastInteraction?: LeadLastInteraction | null
  /** Fase 2.4 — timestamp da última resposta inbound no WhatsApp, se houver. */
  respondedAt?: string | null
  /** Recebe o MouseEvent pra detectar shiftKey (seleção por intervalo). */
  onToggle: (e: MouseEvent) => void
  onView: () => void
  onEdit: () => void
  onDelete?: () => void
  onToggleFavorite: () => void
  /** Desabilita a estrela enquanto um toggle pro mesmo lead está em voo. */
  isFavoriteToggling?: boolean
}

function LeadRowImpl({
  lead,
  selected,
  stages,
  lastInteraction,
  respondedAt,
  assignedMember,
  onToggle,
  onView,
  onEdit,
  onDelete,
  onToggleFavorite,
  isFavoriteToggling = false,
}: LeadRowProps) {
  const s = getStatusConfig(lead.status, stages)
  const initial = lead.name.trim().charAt(0).toUpperCase()
  // Selo "dentro da janela de 24h" -- janela de customer service da Meta que
  // dispensa template aprovado pra texto livre (ver docs/superpowers/plans/
  // 2026-09-23-selo-janela-24h.md, Task 2). Antes o badge era sempre verde,
  // sem distinguir 10 minutos de 6 meses atras.
  const isWithin24h = respondedAt ? (Date.now() - new Date(respondedAt).getTime()) < 24 * 60 * 60 * 1000 : false
  // `website` é gravável por qualquer membro da org e o React 18 não bloqueia `javascript:` em href: só http(s) vira link (safeUrl.ts).
  const websiteHref = safeHttpUrl(lead.website)

  return (
    <div className={`px-5 py-3 flex items-center gap-3 hover:bg-muted/20 transition-colors group ${selected ? 'bg-brand-blue/3' : ''}`}>
      <button
        onClick={onToggle}
        role="checkbox"
        aria-checked={selected}
        aria-label={selected ? `Desmarcar ${lead.name}` : `Selecionar ${lead.name}`}
        className="flex-shrink-0 w-9 flex justify-center"
      >
        {selected
          ? <CheckSquare size={15} className="text-brand-blue" />
          : <Square size={15} className="text-muted-foreground/40 group-hover:text-muted-foreground transition-colors" />
        }
      </button>

      {/* Avatar */}
      <LeadAvatar lead={lead} initial={initial} />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          {/* Estrela favoritar — sempre visivel, click stop propagation pra nao abrir o lead */}
          <button
            onClick={(e) => { e.stopPropagation(); onToggleFavorite() }}
            disabled={isFavoriteToggling}
            className={`flex-shrink-0 p-0.5 rounded transition-all hover:scale-110 disabled:opacity-40 disabled:cursor-wait disabled:hover:scale-100 ${
              lead.is_favorite
                ? 'text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.5)]'
                : 'text-muted-foreground/30 hover:text-amber-400'
            }`}
            title={lead.is_favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
            aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star size={15} weight={lead.is_favorite ? 'fill' : 'regular'} />
          </button>
          <button
            onClick={onView}
            className="font-semibold text-sm truncate hover:text-brand-blue hover:underline underline-offset-2 transition-colors text-left"
            title="Ver detalhes do lead"
          >
            {lead.name}
          </button>
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          {lead.cnpj && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 flex-shrink-0 font-medium" title={`CNPJ: ${lead.cnpj}`}>
              CNPJ ✓
            </span>
          )}
          {respondedAt && (
            <span
              className={cn(
                'text-[9px] px-1.5 py-0.5 rounded-md flex-shrink-0 font-medium flex items-center gap-0.5',
                isWithin24h
                  ? 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400'
                  : 'bg-muted text-muted-foreground',
              )}
              title={
                isWithin24h
                  ? `Dentro da janela de 24h -- respondeu no WhatsApp em ${new Date(respondedAt).toLocaleString('pt-BR')}`
                  : `Fora da janela de 24h -- última resposta no WhatsApp em ${new Date(respondedAt).toLocaleString('pt-BR')}`
              }
            >
              <ChatCircleDots size={9} weight="fill" />
              {isWithin24h ? 'dentro de 24h' : `respondeu · ${formatDistanceToNow(new Date(respondedAt), { locale: ptBR })}`}
            </span>
          )}
          {lead.source === 'manual' && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-400 flex-shrink-0 font-medium" title="Contato manual — não consumiu cota">
              contato
            </span>
          )}
          {lead.source === 'form' && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-brand-blue/10 text-brand-blue dark:text-blue-400 flex-shrink-0 font-medium flex items-center gap-0.5" title="Lead capturado via formulário">
              <FileText size={9} weight="fill" />
              form
            </span>
          )}
          {lead.source === 'api' && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 flex-shrink-0 font-medium flex items-center gap-0.5" title="Lead criado pela API pública">
              <Code size={9} weight="fill" />
              API
            </span>
          )}
        </div>
        {/* Sinais compartilhados (Fase 2.0) — mesmos do Pipeline: opt-out,
            WhatsApp inválido/válido, e-mail estimado, negócio fechado etc. */}
        <LeadQualitySignals lead={lead} />
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          {lead.category && (
            <span className="text-xs text-muted-foreground capitalize">{lead.category}</span>
          )}
          {(lead.city || lead.address) && (
            <span className="text-xs text-muted-foreground/60 flex items-center gap-0.5">
              <MapPin size={10} />
              {lead.city ?? lead.address?.split(',').slice(-2).join(',').trim()}
            </span>
          )}
          {lead.tags && lead.tags.length > 0 && (
            <div className="flex gap-1">
              {lead.tags.slice(0, 2).map(tag => (
                <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan font-medium">
                  {tag}
                </span>
              ))}
              {lead.tags.length > 2 && (
                <span className="text-[10px] text-muted-foreground/60">+{lead.tags.length - 2}</span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="w-40 hidden sm:flex flex-col gap-0.5">
        {lead.phone && (
          <a href={`tel:${lead.phone}`} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
            <Phone size={11} className="flex-shrink-0" />
            <span className="truncate">{lead.phone}</span>
          </a>
        )}
        {lead.email && (
          <a href={`mailto:${lead.email}`} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
            <EnvelopeSimple size={11} className="flex-shrink-0" />
            <span className="truncate">{lead.email}</span>
          </a>
        )}
        {!lead.phone && !lead.email && lead.website && (
          websiteHref ? (
            <a href={websiteHref} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
              <Globe size={11} className="flex-shrink-0" />
              <span className="truncate">{lead.website.replace(/^https?:\/\//, '')}</span>
            </a>
          ) : (
            <span className="text-xs text-muted-foreground flex items-center gap-1.5 truncate">
              <Globe size={11} className="flex-shrink-0" />
              <span className="truncate">{lead.website}</span>
            </span>
          )
        )}
        {!lead.phone && !lead.email && !lead.website && (
          <span className="text-xs text-muted-foreground/40 italic">sem contato</span>
        )}
      </div>

      <div className="w-20 hidden md:flex items-center gap-1.5">
        {lead.rating ? (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/30">
            <Star size={11} weight="fill" className="text-amber-400 flex-shrink-0" />
            <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">{lead.rating.toFixed(1)}</span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground/40">—</span>
        )}
      </div>

      {/* Última interação (Fase 2.3) — agregado de campaign_recipients, sem N+1 */}
      <div className="w-32 hidden xl:flex flex-col justify-center gap-0.5">
        {lastInteraction ? (
          <>
            <span className="text-xs text-muted-foreground truncate">
              {lastInteraction.last_sent_at
                ? formatDistanceToNow(new Date(lastInteraction.last_sent_at), { addSuffix: true, locale: ptBR })
                : '—'}
            </span>
            <span className="text-[10px] text-muted-foreground/60 flex items-center gap-1">
              {lastInteraction.campaign_count} campanha{lastInteraction.campaign_count !== 1 ? 's' : ''}
              {lastInteraction.last_status === 'abriu' && <Eye size={10} className="text-brand-blue" />}
              {lastInteraction.last_status === 'clicou' && <CursorClick size={10} className="text-green-500" />}
            </span>
          </>
        ) : (
          <span className="text-xs text-muted-foreground/40">—</span>
        )}
      </div>

      <div className="w-28 hidden lg:flex items-center justify-end gap-2">
        {assignedMember && (
          <MemberAvatar
            name={assignedMember.name}
            avatarUrl={assignedMember.avatar_url}
            size="xs"
            showName={false}
            className="flex-shrink-0 opacity-70"
          />
        )}
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${s.bg} ${s.text}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${s.dot} flex-shrink-0`} />
          {s.label}
        </span>
      </div>

      {/* Row actions — visíveis no hover */}
      <div className="w-16 flex items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={onEdit}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
          title="Editar"
        >
          <PencilSimple size={14} />
        </button>
        {onDelete && (
        <button
          onClick={onDelete}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
          title="Excluir"
        >
          <Trash size={14} />
        </button>
        )}
      </div>
    </div>
  )
}

export const LeadRow = memo(LeadRowImpl)
