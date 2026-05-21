import { useState, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  X, Phone, EnvelopeSimple, Globe, MapPin, Star, Tag,
  WhatsappLogo, PencilSimple, CircleNotch,
  CaretRight, MegaphoneSimple, FloppyDisk, CalendarBlank,
  UserPlus, UsersThree, CheckCircle,
  Eye, CursorClick, GoogleLogo, FileCsv,
  ProhibitInset, ArrowCounterClockwise,
  Buildings, MagnifyingGlass, Warning,
} from '@phosphor-icons/react'
import { supabase, db } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import { GroupIcon } from '@/pages/LeadGroups'
import { LeadScoreBadge } from './LeadScoreBadge'
import { scoreTier, TIER_META, factorLabel, factorEmoji } from '@/lib/leadScoring'
import type { DbLead, LeadStatus } from '@/types/database'

const STATUS: Record<LeadStatus, { label: string; dot: string; bg: string; text: string }> = {
  novo:       { label: 'Novo',       dot: 'bg-brand-cyan', bg: 'bg-brand-cyan/15', text: 'text-brand-cyan' },
  em_contato: { label: 'Em contato', dot: 'bg-brand-blue', bg: 'bg-brand-blue/15', text: 'text-brand-blue' },
  convertido: { label: 'Convertido', dot: 'bg-green-500',  bg: 'bg-green-100 dark:bg-green-950/40', text: 'text-green-700 dark:text-green-400' },
  descartado: { label: 'Descartado', dot: 'bg-zinc-400',   bg: 'bg-muted', text: 'text-muted-foreground' },
}

const RECIPIENT_STATUS: Record<string, { label: string; cls: string }> = {
  pendente: { label: 'Pendente', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' },
  enviado:  { label: 'Enviado',  cls: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' },
  falhou:   { label: 'Falhou',   cls: 'bg-red-100 text-destructive dark:bg-red-950/40' },
  abriu:    { label: 'Abriu',    cls: 'bg-brand-blue/15 text-brand-blue' },
  clicou:   { label: 'Clicou',   cls: 'bg-brand-cyan/15 text-brand-cyan' },
}

interface CampaignRow {
  status: string
  created_at: string
  sent_at: string | null
  campaigns: { id: string; name: string; channel: string } | null
}
interface GroupRow {
  added_at: string
  lead_groups: { id: string; name: string; color: string; icon: string } | null
}

interface TimelineEvent {
  id: string
  date: Date
  iconEl: React.ReactNode
  iconBg: string
  title: string
  subtitle?: string
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
        {title}{count !== undefined && <span className="ml-1 text-muted-foreground/60">({count})</span>}
      </p>
      {children}
    </div>
  )
}

export function LeadDetailModal({ lead, onClose, onEdit }: {
  lead: DbLead
  onClose: () => void
  onEdit: () => void
}) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [imgFailed, setImgFailed] = useState(false)
  const initial = lead.name.trim().charAt(0).toUpperCase()
  const st = STATUS[lead.status]

  // Notas (bonus migration 039): editavel inline, salva no blur ou via botao.
  const [notes, setNotes] = useState(lead.notes ?? '')
  const [notesDirty, setNotesDirty] = useState(false)
  useEffect(() => { setNotes(lead.notes ?? ''); setNotesDirty(false) }, [lead.id, lead.notes])

  const saveNotesMutation = useMutation({
    mutationFn: async () => {
      const trimmed = notes.trim()
      const { error } = await db
        .from('leads')
        .update({ notes: trimmed || null })
        .eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: () => {
      setNotesDirty(false)
      toast.success('Nota salva')
      qc.invalidateQueries({ queryKey: ['leads'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Toggle favorito direto no modal (mesmo RPC do card).
  // Otimismo + invalidacao com predicate (mesmo padrao do toggle do card —
  // evita o bug de queries com shape diferente serem atacadas pelo updater).
  const isLeadsListQueryKey = (key: readonly unknown[]) =>
    Array.isArray(key) && key[0] === 'leads' && key.length > 2

  const toggleFavMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await db.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      if (error) throw error
      return data as boolean
    },
    onMutate: async () => {
      await qc.cancelQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      const snapshot = qc.getQueriesData<{ leads: DbLead[]; total: number }>({
        predicate: q => isLeadsListQueryKey(q.queryKey),
      })
      qc.setQueriesData<{ leads: DbLead[]; total: number }>(
        { predicate: q => isLeadsListQueryKey(q.queryKey) },
        (old) => {
          if (!old || !Array.isArray(old.leads)) return old
          return {
            ...old,
            leads: old.leads.map(l =>
              l.id === lead.id
                ? { ...l, is_favorite: !l.is_favorite, favorited_at: !l.is_favorite ? new Date().toISOString() : null }
                : l
            ),
          }
        },
      )
      return { snapshot }
    },
    onSuccess: (newState) => {
      toast.success(newState ? 'Adicionado aos favoritos' : 'Removido dos favoritos')
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.snapshot) ctx.snapshot.forEach(([key, data]) => qc.setQueryData(key, data))
      toast.error('Erro ao atualizar favorito')
    },
    onSettled: () => {
      // Refetch garantido — modal mostra estado novo do lead na proxima abertura
      qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
    },
  })

  // ── CNPJ enrichment ──────────────────────────────────────────────────────────
  const [cnpjInput, setCnpjInput] = useState(lead.cnpj ?? '')
  const [cnpjEnriching, setCnpjEnriching] = useState(false)
  const [cnpjError, setCnpjError] = useState<string | null>(null)
  useEffect(() => { setCnpjInput(lead.cnpj ?? ''); setCnpjError(null) }, [lead.id, lead.cnpj])

  const saveCnpjMutation = useMutation({
    mutationFn: async (fields: Partial<DbLead>) => {
      const { error } = await db.from('leads').update(fields).eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Dados empresariais salvos')
      qc.invalidateQueries({ predicate: q => Array.isArray(q.queryKey) && q.queryKey[0] === 'leads' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  function formatCnpj(raw: string): string {
    const d = raw.replace(/\D/g, '').slice(0, 14)
    if (d.length <= 2) return d
    if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`
    if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`
    if (d.length <= 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`
  }

  async function enrichCnpj() {
    const digits = cnpjInput.replace(/\D/g, '')
    if (digits.length !== 14) { setCnpjError('CNPJ deve ter 14 dígitos'); return }
    setCnpjError(null)
    setCnpjEnriching(true)
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 8000)
      const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${digits}`, { signal: controller.signal })
      clearTimeout(timeout)

      if (res.status === 404) { setCnpjError('CNPJ não encontrado na base da Receita Federal'); return }
      if (res.status === 429) { setCnpjError('Muitas consultas. Aguarde alguns segundos e tente novamente.'); return }
      if (!res.ok) { setCnpjError(`Serviço indisponível (${res.status}). Tente novamente em instantes.`); return }

      const data = await res.json()
      const fields = {
        cnpj: digits,
        company_name: (data.razao_social ?? data.nome_fantasia ?? null) as string | null,
        company_size: (data.porte ?? null) as string | null,
        company_cnae: (data.cnae_fiscal_descricao ?? null) as string | null,
        company_state: (data.uf ?? null) as string | null,
        company_status: (data.descricao_situacao_cadastral ?? null) as string | null,
      }
      saveCnpjMutation.mutate(fields)
      setCnpjInput(formatCnpj(digits))
    } catch (e: unknown) {
      if (e instanceof Error && e.name === 'AbortError') {
        setCnpjError('Tempo limite excedido. O serviço pode estar lento — tente novamente.')
      } else {
        setCnpjError('Erro de rede. Verifique sua conexão e tente novamente.')
      }
    } finally {
      setCnpjEnriching(false)
    }
  }

  const resubscribeMutation = useMutation({
    mutationFn: async (channel: 'email' | 'whatsapp') => {
      const update = channel === 'email'
        ? { unsubscribed_email: false, unsubscribed_at: null, unsubscribed_reason: null }
        : { unsubscribed_whatsapp: false, unsubscribed_at: null, unsubscribed_reason: null }
      const { error } = await db.from('leads').update(update).eq('id', lead.id)
      if (error) throw error
    },
    onSuccess: (_d, channel) => {
      toast.success(`Lead reativado para ${channel === 'email' ? 'e-mail' : 'WhatsApp'}`)
      qc.invalidateQueries({ predicate: q => Array.isArray(q.queryKey) && q.queryKey[0] === 'leads' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: campaigns = [], isLoading: loadingCampaigns } = useQuery<CampaignRow[]>({
    queryKey: ['lead-campaigns', lead.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('campaign_recipients')
        .select('status, created_at, sent_at, campaigns(id, name, channel)')
        .eq('lead_id', lead.id)
        .order('created_at', { ascending: false })
      return (data ?? []) as unknown as CampaignRow[]
    },
  })

  const { data: groups = [], isLoading: loadingGroups } = useQuery<GroupRow[]>({
    queryKey: ['lead-groups-of', lead.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('lead_group_members')
        .select('added_at, lead_groups(id, name, color, icon)')
        .eq('lead_id', lead.id)
        .order('added_at', { ascending: false })
      return (data ?? []) as unknown as GroupRow[]
    },
  })

  // ── Linha do Tempo: todos os eventos com timestamp real ──────────────────
  const timeline = useMemo<TimelineEvent[]>(() => {
    const events: TimelineEvent[] = []

    // Criação do lead
    const sourceIcon = lead.source === 'google_maps'
      ? <GoogleLogo size={10} weight="fill" />
      : lead.source === 'csv'
        ? <FileCsv size={10} weight="fill" />
        : <UserPlus size={10} weight="fill" />
    const sourceLabel = lead.source === 'google_maps' ? 'Via Google Maps'
      : lead.source === 'csv' ? 'Importado via CSV' : 'Cadastrado manualmente'
    events.push({
      id: 'created',
      date: new Date(lead.created_at),
      iconEl: sourceIcon,
      iconBg: 'bg-brand-blue/15 text-brand-blue',
      title: 'Lead criado',
      subtitle: sourceLabel,
    })

    // Favorito
    if (lead.favorited_at) {
      events.push({
        id: 'fav',
        date: new Date(lead.favorited_at),
        iconEl: <Star size={10} weight="fill" />,
        iconBg: 'bg-amber-100 text-amber-500 dark:bg-amber-950/40',
        title: 'Marcado como favorito',
      })
    }

    // Campanhas: adição + envio
    for (const c of campaigns) {
      if (!c.campaigns) continue
      const isEmail = c.campaigns.channel === 'email'
      const campIcon = isEmail
        ? <EnvelopeSimple size={10} weight="fill" />
        : <WhatsappLogo size={10} weight="fill" />
      const campBg = isEmail
        ? 'bg-brand-blue/15 text-brand-blue'
        : 'bg-green-100 text-green-600 dark:bg-green-950/40'

      events.push({
        id: `c-add-${c.campaigns.id}`,
        date: new Date(c.created_at),
        iconEl: campIcon,
        iconBg: campBg,
        title: `Adicionado à campanha`,
        subtitle: c.campaigns.name,
      })

      if (c.sent_at) {
        const statusLabel = c.status === 'abriu' ? 'Abriu o e-mail'
          : c.status === 'clicou' ? 'Clicou no link'
          : 'Mensagem enviada'
        const statusIcon = c.status === 'abriu'
          ? <Eye size={10} weight="fill" />
          : c.status === 'clicou'
            ? <CursorClick size={10} weight="fill" />
            : <CheckCircle size={10} weight="fill" />
        const statusBg = c.status === 'abriu'
          ? 'bg-cyan-100 text-brand-cyan dark:bg-cyan-950/40'
          : c.status === 'clicou'
            ? 'bg-purple-100 text-purple-600 dark:bg-purple-950/40'
            : 'bg-green-100 text-green-600 dark:bg-green-950/40'
        events.push({
          id: `c-sent-${c.campaigns.id}`,
          date: new Date(c.sent_at),
          iconEl: statusIcon,
          iconBg: statusBg,
          title: statusLabel,
          subtitle: c.campaigns.name,
        })
      }
    }

    // Grupos
    for (const g of groups) {
      if (!g.lead_groups || !g.added_at) continue
      events.push({
        id: `g-${g.lead_groups.id}`,
        date: new Date(g.added_at),
        iconEl: <UsersThree size={10} weight="fill" />,
        iconBg: 'bg-muted text-muted-foreground',
        title: 'Adicionado ao grupo',
        subtitle: g.lead_groups.name,
      })
    }

    return events.sort((a, b) => b.date.getTime() - a.date.getTime())
  }, [lead, campaigns, groups])

  function go(path: string) { onClose(); navigate(path) }

  const contactRows: { icon: React.ReactNode; value: string; href?: string }[] = []
  if (lead.phone) contactRows.push({ icon: <Phone size={14} />, value: lead.phone, href: `tel:${lead.phone}` })
  if (lead.email) contactRows.push({ icon: <EnvelopeSimple size={14} />, value: lead.email, href: `mailto:${lead.email}` })
  if (lead.website) contactRows.push({ icon: <Globe size={14} />, value: lead.website.replace(/^https?:\/\//, ''), href: lead.website })
  if (lead.address) contactRows.push({ icon: <MapPin size={14} />, value: lead.address })

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[90vh] bg-card rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">

        {/* Hero */}
        <div className="flex-shrink-0 relative">
          <div className="h-24" style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }} />
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
          >
            <X size={16} />
          </button>
          <div className="px-6 pb-4 -mt-12">
            <div className="w-24 h-24 rounded-2xl overflow-hidden ring-4 ring-card bg-muted shadow-lg">
              {lead.photo_url && !imgFailed ? (
                <img
                  src={lead.photo_url}
                  alt={lead.name}
                  className="w-full h-full object-cover"
                  onError={() => setImgFailed(true)}
                />
              ) : (
                <div className={`w-full h-full flex items-center justify-center text-3xl font-bold ${st.bg} ${st.text}`}>
                  {initial}
                </div>
              )}
            </div>
            <div className="flex items-start justify-between gap-3 mt-3">
              <div className="min-w-0">
                <h3 className="text-lg font-bold leading-tight truncate">{lead.name}</h3>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  {lead.category && <span className="text-sm text-muted-foreground capitalize">{lead.category}</span>}
                  {lead.rating != null && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600">
                      <Star size={11} weight="fill" className="text-amber-400" />
                      {lead.rating.toFixed(1)}
                    </span>
                  )}
                  {lead.source === 'manual' && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">manual</span>
                  )}
                </div>
              </div>
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold flex-shrink-0 ${st.bg} ${st.text}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                {st.label}
              </span>
            </div>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto px-6 pb-5 space-y-5 scrollbar-thin">

          {/* Score */}
          <Section title="Score do lead">
            {(() => {
              const tier = scoreTier(lead.lead_score)
              const meta = TIER_META[tier]
              const score = lead.lead_score
              const factors = lead.score_factors ?? []
              return (
                <div className={`rounded-xl border ${meta.border} ${meta.bg} p-3`}>
                  <div className="flex items-center gap-3">
                    <LeadScoreBadge score={score} size="lg" showLabel />
                    {score != null && (
                      <div className="flex-1 min-w-0">
                        <div className="h-2 bg-black/5 dark:bg-white/10 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${meta.bar} rounded-full transition-all`}
                            style={{ width: `${score}%` }}
                          />
                        </div>
                        {lead.score_updated_at && (
                          <p className="text-[10px] text-muted-foreground/70 mt-1">
                            Atualizado em {new Date(lead.score_updated_at).toLocaleString('pt-BR')}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  {factors.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-black/5 dark:border-white/10 space-y-1">
                      {factors.map((f, i) => (
                        <div key={`${f.factor}-${i}`} className="flex items-center gap-2 text-xs">
                          <span aria-hidden="true">{factorEmoji(f.factor)}</span>
                          <span className="flex-1 text-foreground/80">
                            {factorLabel(f.factor)}
                            {f.count != null && f.count > 1 && (
                              <span className="text-muted-foreground"> ×{f.count}</span>
                            )}
                          </span>
                          <span className={`font-bold tabular-nums ${f.delta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                            {f.delta >= 0 ? '+' : ''}{f.delta}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {score == null && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Score ainda não calculado. Salve uma edição do lead ou recalcule em Configurações.
                    </p>
                  )}
                </div>
              )
            })()}
          </Section>

          {/* Contato */}
          <Section title="Contato">
            {contactRows.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Nenhuma informação de contato</p>
            ) : (
              <div className="space-y-1.5">
                {contactRows.map((r, i) => (
                  <div key={i} className="flex items-center gap-2.5 text-sm">
                    <span className="text-muted-foreground flex-shrink-0">{r.icon}</span>
                    {r.href ? (
                      <a
                        href={r.href}
                        target={r.href.startsWith('http') ? '_blank' : undefined}
                        rel="noopener noreferrer"
                        className="text-foreground hover:text-brand-blue transition-colors truncate"
                      >
                        {r.value}
                      </a>
                    ) : (
                      <span className="text-foreground truncate">{r.value}</span>
                    )}
                  </div>
                ))}
                {(lead.city || lead.state) && (
                  <div className="flex items-center gap-2.5 text-sm">
                    <span className="text-muted-foreground flex-shrink-0"><MapPin size={14} /></span>
                    <span className="text-foreground">
                      {[lead.city, lead.state].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
              </div>
            )}
            {lead.email && lead.email_source === 'rdap' && (
              <p className="text-[10px] text-muted-foreground/70 italic flex items-center gap-1 mt-1">
                <Globe size={9} /> Email obtido automaticamente do domínio
              </p>
            )}
          </Section>

          {/* Tags */}
          {lead.tags && lead.tags.length > 0 && (
            <Section title="Tags">
              <div className="flex flex-wrap gap-1.5">
                {lead.tags.map(tag => (
                  <span key={tag} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan font-medium">
                    <Tag size={9} weight="fill" /> {tag}
                  </span>
                ))}
              </div>
            </Section>
          )}

          {/* Favorito + Notas pessoais (migration 039) */}
          <Section title="Notas pessoais">
            <div className="space-y-2">
              <textarea
                value={notes}
                onChange={(e) => { setNotes(e.target.value); setNotesDirty(true) }}
                onBlur={() => { if (notesDirty) saveNotesMutation.mutate() }}
                placeholder="Anote o que for relevante sobre este lead (ex: reunião 15/05, gostou da proposta, prefere ligar de tarde…)"
                rows={3}
                maxLength={2000}
                className="w-full text-sm px-3 py-2 rounded-lg border bg-background resize-none focus:outline-none focus:ring-2 focus:ring-brand-blue/40 focus:border-brand-blue/40 transition-all"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  onClick={() => toggleFavMutation.mutate()}
                  disabled={toggleFavMutation.isPending}
                  className={`text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    lead.is_favorite
                      ? 'text-amber-500 hover:text-amber-600'
                      : 'text-muted-foreground hover:text-amber-500'
                  }`}
                >
                  <Star size={13} weight={lead.is_favorite ? 'fill' : 'regular'} />
                  {lead.is_favorite ? 'Favorito' : 'Marcar como favorito'}
                </button>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground/60">
                    {notes.length}/2000
                  </span>
                  {notesDirty && (
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => saveNotesMutation.mutate()}
                      disabled={saveNotesMutation.isPending}
                    >
                      {saveNotesMutation.isPending
                        ? <CircleNotch size={12} className="animate-spin" />
                        : <FloppyDisk size={12} />}
                      Salvar
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Section>

          {/* Opt-out / Blacklist (LGPD) */}
          {(lead.unsubscribed_email || lead.unsubscribed_whatsapp) && (
            <Section title="Opt-out / LGPD">
              <div className="space-y-2">
                {lead.unsubscribed_email && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-destructive/8 border border-destructive/20">
                    <div className="flex items-center gap-2 min-w-0">
                      <ProhibitInset size={14} className="text-destructive flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-destructive">E-mail bloqueado</p>
                        <p className="text-[10px] text-muted-foreground">
                          {lead.unsubscribed_reason === 'hard_bounce' ? 'Bounce permanente' : lead.unsubscribed_reason === 'opt_out' ? 'Opt-out manual' : lead.unsubscribed_reason ?? 'Descadastrado'}
                          {lead.unsubscribed_at && ` · ${new Date(lead.unsubscribed_at).toLocaleDateString('pt-BR')}`}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => resubscribeMutation.mutate('email')}
                      disabled={resubscribeMutation.isPending}
                      className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:underline flex-shrink-0"
                    >
                      <ArrowCounterClockwise size={10} /> Reativar
                    </button>
                  </div>
                )}
                {lead.unsubscribed_whatsapp && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-destructive/8 border border-destructive/20">
                    <div className="flex items-center gap-2 min-w-0">
                      <ProhibitInset size={14} className="text-destructive flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-destructive">WhatsApp bloqueado</p>
                        <p className="text-[10px] text-muted-foreground">
                          {lead.unsubscribed_reason === 'opt_out' ? 'Enviou mensagem de STOP' : lead.unsubscribed_reason ?? 'Descadastrado'}
                          {lead.unsubscribed_at && ` · ${new Date(lead.unsubscribed_at).toLocaleDateString('pt-BR')}`}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => resubscribeMutation.mutate('whatsapp')}
                      disabled={resubscribeMutation.isPending}
                      className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:underline flex-shrink-0"
                    >
                      <ArrowCounterClockwise size={10} /> Reativar
                    </button>
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Dados Empresariais (CNPJ) */}
          <Section title="Dados Empresariais (B2B)">
            <div className="space-y-3">
              {/* Dica contextual */}
              {!lead.company_name && (
                <div className="flex gap-2 p-2.5 rounded-lg bg-brand-blue/5 border border-brand-blue/15 text-[11px] text-muted-foreground">
                  <Buildings size={13} className="text-brand-blue flex-shrink-0 mt-0.5" />
                  <span>
                    Se este é um lead B2B, cole o CNPJ da empresa para preencher automaticamente razão social, porte, CNAE e situação cadastral via Receita Federal. Útil para leads importados de ERP, planilha ou LinkedIn.
                  </span>
                </div>
              )}

              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Buildings size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  <input
                    value={cnpjInput}
                    onChange={e => { setCnpjInput(formatCnpj(e.target.value)); setCnpjError(null) }}
                    onKeyDown={e => { if (e.key === 'Enter') enrichCnpj() }}
                    placeholder="00.000.000/0001-00"
                    maxLength={18}
                    className="w-full text-sm pl-9 pr-3 py-2 rounded-lg border bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/40 focus:border-brand-blue/40 transition-all font-mono"
                  />
                </div>
                <button
                  onClick={enrichCnpj}
                  disabled={cnpjEnriching || saveCnpjMutation.isPending}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-brand-blue/10 text-brand-blue hover:bg-brand-blue/20 transition-colors disabled:opacity-50 flex-shrink-0"
                >
                  {cnpjEnriching ? <CircleNotch size={13} className="animate-spin" /> : <MagnifyingGlass size={13} />}
                  {cnpjEnriching ? 'Consultando…' : 'Consultar'}
                </button>
              </div>

              {cnpjError && (
                <div className="flex items-center gap-1.5 p-2 rounded-lg bg-destructive/8 text-[11px] text-destructive">
                  <Warning size={11} className="flex-shrink-0" /> {cnpjError}
                </div>
              )}

              {lead.company_name && (
                <div className="p-3 rounded-xl bg-muted/50 border space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">{lead.company_name}</span>
                    {lead.company_status && (
                      <span className={`flex-shrink-0 px-2 py-0.5 rounded-full font-semibold text-[10px] ${
                        (lead.company_status ?? '').toUpperCase().includes('ATIVA')
                          ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400'
                          : 'bg-red-100 text-destructive dark:bg-red-950/40'
                      }`}>
                        {lead.company_status}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                    {lead.cnpj && (
                      <span className="font-mono text-[10px]">{lead.cnpj}</span>
                    )}
                    {lead.company_size && (
                      <span><span className="font-medium text-foreground/70">Porte:</span> {lead.company_size}</span>
                    )}
                    {lead.company_state && (
                      <span><span className="font-medium text-foreground/70">UF:</span> {lead.company_state}</span>
                    )}
                    {lead.company_cnae && (
                      <span className="w-full truncate"><span className="font-medium text-foreground/70">CNAE:</span> {lead.company_cnae}</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </Section>

          {/* Botao agendar mensagem individual — atalho pra criar campanha de 1 destinatario */}
          {(lead.email || lead.phone) && (
            <button
              onClick={() => {
                onClose()
                navigate(`/campaigns?prefill_lead=${lead.id}`)
              }}
              className="w-full flex items-center gap-3 p-3 rounded-xl border-2 border-dashed border-brand-blue/30 bg-brand-blue/5 hover:bg-brand-blue/10 hover:border-brand-blue/50 transition-all group text-left"
            >
              <div className="w-9 h-9 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                <CalendarBlank size={16} weight="fill" className="text-brand-blue" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground">Agendar mensagem individual</p>
                <p className="text-[11px] text-muted-foreground">Promoção, follow-up ou mensagem especial só pra este contato</p>
              </div>
              <CaretRight size={14} className="text-brand-blue group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}

          {/* Campanhas */}
          <Section title="Campanhas" count={campaigns.length}>
            {loadingCampaigns ? (
              <div className="py-3 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>
            ) : campaigns.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Este lead ainda não foi incluído em nenhuma campanha</p>
            ) : (
              <div className="space-y-1.5">
                {campaigns.map((c, i) => {
                  const camp = c.campaigns
                  if (!camp) return null
                  const rs = RECIPIENT_STATUS[c.status] ?? { label: c.status, cls: 'bg-muted text-muted-foreground' }
                  return (
                    <button
                      key={i}
                      onClick={() => go(`/campaigns/${camp.id}`)}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border bg-muted/20 hover:bg-muted/50 transition-colors text-left"
                    >
                      <div className="w-7 h-7 rounded-lg bg-card border flex items-center justify-center flex-shrink-0">
                        {camp.channel === 'whatsapp'
                          ? <WhatsappLogo size={13} className="text-green-500" weight="fill" />
                          : <EnvelopeSimple size={13} className="text-brand-blue" weight="fill" />}
                      </div>
                      <span className="flex-1 min-w-0 text-sm font-medium truncate">{camp.name}</span>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0 ${rs.cls}`}>
                        {rs.label}
                      </span>
                      <CaretRight size={12} className="text-muted-foreground/40 flex-shrink-0" />
                    </button>
                  )
                })}
              </div>
            )}
          </Section>

          {/* Linha do Tempo */}
          <Section title="Histórico de atividade" count={timeline.length}>
            {timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Nenhuma atividade registrada</p>
            ) : (
              <div className="relative pl-5">
                {/* Linha vertical */}
                <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border/60" />
                <div className="space-y-3">
                  {timeline.map((ev, idx) => (
                    <div key={ev.id} className={`relative flex items-start gap-2.5 ${idx === 0 ? '' : ''}`}>
                      {/* Dot no eixo */}
                      <div className={`absolute -left-5 w-[15px] h-[15px] rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 ${ev.iconBg}`}>
                        {ev.iconEl}
                      </div>
                      <div className="flex-1 min-w-0 pb-1">
                        <p className="text-[12px] font-medium leading-tight">{ev.title}</p>
                        {ev.subtitle && (
                          <p className="text-[11px] text-muted-foreground truncate">{ev.subtitle}</p>
                        )}
                        <p className="text-[10px] text-muted-foreground/60 mt-0.5">
                          {ev.date.toLocaleString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Section>

          {/* Grupos */}
          <Section title="Grupos" count={groups.length}>
            {loadingGroups ? (
              <div className="py-3 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>
            ) : groups.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">Este lead não pertence a nenhum grupo</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {groups.map((g, i) => {
                  const grp = g.lead_groups
                  if (!grp) return null
                  return (
                    <button
                      key={i}
                      onClick={() => go(`/groups/${grp.id}`)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-transform hover:scale-105"
                      style={{ background: `${grp.color}15`, color: grp.color, borderColor: `${grp.color}40` }}
                    >
                      <GroupIcon name={grp.icon} size={13} style={{ color: grp.color }} />
                      {grp.name}
                    </button>
                  )
                })}
              </div>
            )}
          </Section>
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 border-t px-6 py-4 flex justify-between items-center">
          <p className="text-[11px] text-muted-foreground flex items-center gap-1">
            <MegaphoneSimple size={11} />
            {lead.source === 'google_maps' ? 'Capturado via Google Maps' : lead.source === 'csv' ? 'Importado via CSV' : 'Cadastrado manualmente'}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Fechar</Button>
            <Button onClick={onEdit} className="btn-shimmer">
              <PencilSimple size={14} className="mr-1" /> Editar
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
