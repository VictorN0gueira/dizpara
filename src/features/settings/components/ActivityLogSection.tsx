import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import {
  MegaphoneSimple, UsersThree, CreditCard, ClipboardText,
  Funnel, Gear, Clock, ArrowLeft, ArrowRight, Warning,
  User, Broadcast, Code,
} from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { DbOrgMember } from '@/shared/types/database'
import { apiEventDetail, apiEventLabel, isViaApi } from '../lib/activityEventLabels'

// ─── Types ─────────────────────────────────────────────────────────────────
type LogEntry = {
  log_id: string
  event_type: string
  entity_name: string | null
  metadata: Record<string, unknown>
  created_at: string
  actor_id: string | null
  actor_name: string | null
  actor_role: string | null
  total_count: number
}

type Filters = {
  categoryPrefix: string
  actorId: string
  period: string
}

// ─── Event config ───────────────────────────────────────────────────────────
type EventConf = { label: string; badge: string; icon: React.ReactNode }

const EVENT_CONFIG: Record<string, EventConf> = {
  campaign_created:      { label: 'Campanha criada',        badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20', icon: <MegaphoneSimple size={13} weight="bold" /> },
  campaign_sent:         { label: 'Campanha enviada',       badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20', icon: <MegaphoneSimple size={13} weight="bold" /> },
  campaign_deleted:      { label: 'Campanha excluída',      badge: 'bg-red-500/10 text-red-700 border-red-500/20',            icon: <MegaphoneSimple size={13} weight="bold" /> },
  leads_imported:        { label: 'Leads importados',       badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',         icon: <Funnel size={13} weight="bold" /> },
  lead_deleted:          { label: 'Lead excluído',          badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',         icon: <Funnel size={13} weight="bold" /> },
  leads_bulk_deleted:    { label: 'Leads excluídos',        badge: 'bg-blue-500/10 text-blue-700 border-blue-500/20',         icon: <Funnel size={13} weight="bold" /> },
  form_created:          { label: 'Formulário criado',      badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',            icon: <ClipboardText size={13} weight="bold" /> },
  form_deleted:          { label: 'Formulário excluído',    badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',            icon: <ClipboardText size={13} weight="bold" /> },
  form_submitted:        { label: 'Formulário preenchido',  badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20',            icon: <ClipboardText size={13} weight="bold" /> },
  plan_purchased:        { label: 'Plano renovado',         badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',   icon: <CreditCard size={13} weight="bold" /> },
  extra_leads_purchased: { label: 'Leads extras comprados', badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',   icon: <CreditCard size={13} weight="bold" /> },
  extra_ai_purchased:    { label: 'IA extras comprados',    badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20',   icon: <CreditCard size={13} weight="bold" /> },
  member_invited:        { label: 'Membro convidado',       badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',   icon: <UsersThree size={13} weight="bold" /> },
  member_removed:        { label: 'Membro removido',        badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',   icon: <UsersThree size={13} weight="bold" /> },
  member_role_changed:   { label: 'Papel alterado',         badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20',   icon: <UsersThree size={13} weight="bold" /> },
  member_transferred_out: { label: 'Membro transferido (saída)',   badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20', icon: <UsersThree size={13} weight="bold" /> },
  member_transferred_in:  { label: 'Membro transferido (entrada)', badge: 'bg-orange-500/10 text-orange-700 border-orange-500/20', icon: <UsersThree size={13} weight="bold" /> },
  radar_monitor_created: { label: 'Monitor do Radar criado',   badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',       icon: <Broadcast size={13} weight="bold" /> },
  radar_monitor_deleted: { label: 'Monitor do Radar removido', badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',       icon: <Broadcast size={13} weight="bold" /> },
  radar_scan_completed:  { label: 'Radar varreu',             badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',       icon: <Broadcast size={13} weight="bold" /> },
  radar_leads_accepted:  { label: 'Oportunidades aceitas',     badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',       icon: <Broadcast size={13} weight="bold" /> },
  radar_leads_archived:  { label: 'Oportunidades recusadas',   badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20',       icon: <Broadcast size={13} weight="bold" /> },
  radar_monitors_paused_downgrade: { label: 'Monitores pausados (downgrade)', badge: 'bg-cyan-500/10 text-cyan-700 border-cyan-500/20', icon: <Broadcast size={13} weight="bold" /> },
  extra_whatsapp_campaigns_purchased: { label: 'Campanhas WhatsApp extras compradas', badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20', icon: <CreditCard size={13} weight="bold" /> },
  whatsapp_campaign_quota_consumed:   { label: 'Vaga de campanha WhatsApp usada',     badge: 'bg-amber-500/10 text-amber-700 border-amber-500/20',     icon: <MegaphoneSimple size={13} weight="bold" /> },
  whatsapp_campaign_quota_released:   { label: 'Vaga de campanha WhatsApp devolvida', badge: 'bg-green-500/10 text-green-700 border-green-500/20',     icon: <MegaphoneSimple size={13} weight="bold" /> },
}

// Eventos feitos pela API pública (`api_*`) e por tokens/webhooks: selo próprio, rótulo legível.
const API_BADGE = 'bg-indigo-500/10 text-indigo-700 border-indigo-500/20'

function eventConf(eventType: string): EventConf {
  const known = EVENT_CONFIG[eventType]
  if (known) return known
  const apiLabel = apiEventLabel(eventType)
  if (apiLabel) return { label: apiLabel, badge: API_BADGE, icon: <Code size={13} weight="bold" /> }
  return { label: eventType, badge: 'bg-muted text-muted-foreground border-border', icon: <Gear size={13} /> }
}

// Os prefixos que NÃO incluíam `api_*` escondiam do filtro tudo o que a API faz (só "Todos os tipos" mostrava).
const CATEGORIES = [
  { label: 'Todos os tipos', prefix: '' },
  { label: 'Campanhas',      prefix: 'campaign|api_campaign' },
  { label: 'Leads',          prefix: 'leads|lead|api_lead|api_tag|api_group' },
  { label: 'Formulários',    prefix: 'form|api_form' },
  { label: 'Radar',          prefix: 'radar' },
  { label: 'Plano e cota',   prefix: 'plan|extra|whatsapp_campaign_quota' },
  { label: 'Equipe',         prefix: 'member' },
  { label: 'API e integrações', prefix: 'api_' },
]

const PERIODS = [
  { label: 'Todo período',    value: 'all' },
  { label: 'Hoje',            value: 'today' },
  { label: 'Últimos 7 dias',  value: '7d' },
  { label: 'Últimos 30 dias', value: '30d' },
  { label: 'Últimos 90 dias', value: '90d' },
]

const PAGE_SIZE = 20

// ─── Helpers ─────────────────────────────────────────────────────────────────
function getFromDate(period: string): string | null {
  if (period === 'all') return null
  const now = new Date()
  if (period === 'today') { now.setHours(0, 0, 0, 0); return now.toISOString() }
  const days = period === '7d' ? 7 : period === '30d' ? 30 : 90
  return new Date(now.getTime() - days * 86_400_000).toISOString()
}

function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1)   return 'agora'
  if (mins < 60)  return `há ${mins}min`
  const hrs = Math.floor(diff / 3_600_000)
  if (hrs < 24)   return `há ${hrs}h`
  const days = Math.floor(diff / 86_400_000)
  if (days === 1) return 'ontem'
  if (days < 7)   return `há ${days} dias`
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
}

function formatExact(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

// Sobrescreve entity_name para eventos onde o banco pode ter encoding ruim.
// Para leads_bulk_deleted, o trigger novo armazena apenas o número; o texto
// legível é montado aqui no frontend para garantir encoding correto.
function renderEntityName(entry: LogEntry): string | null {
  if (entry.event_type === 'leads_bulk_deleted') {
    // Number(entry.entity_name) nunca é null/undefined (vira NaN se a
    // conversão falhar), então o `?? 0` nunca disparava aqui — um
    // entity_name inválido mostrava "NaN leads excluídos" em vez de 0.
    const parsedFromEntityName = Number(entry.entity_name)
    const count = (entry.metadata.count as number | undefined) ??
      (Number.isNaN(parsedFromEntityName) ? 0 : parsedFromEntityName)
    return `${count} leads excluídos`
  }
  return entry.entity_name
}

function renderDetail(entry: LogEntry): string {
  const m = entry.metadata
  switch (entry.event_type) {
    case 'campaign_sent':         return `${m.sent ?? 0} enviados · ${m.channel}`
    case 'campaign_created':
    case 'campaign_deleted':      return (m.channel as string) ?? ''
    case 'leads_imported':        return `${m.count} leads · ${m.source}`
    case 'radar_monitor_created':
    case 'radar_monitor_deleted': return (m.location as string) ?? ''
    case 'radar_scan_completed':  return `${m.found ?? 0} novo(s) · ${m.location ?? ''}`
    case 'radar_leads_accepted':  return `${m.count ?? 0} aceito(s)`
    case 'radar_leads_archived':  return `${m.count ?? 0} recusado(s)`
    case 'radar_monitors_paused_downgrade': return `${m.paused ?? 0} pausado(s) · plano ${m.plan ?? ''}`
    case 'form_submitted':        return (m.lead_name as string) ?? ''
    case 'plan_purchased':        return `Plano ${m.plan}`
    case 'extra_leads_purchased': return `+${m.count} leads extras`
    case 'extra_ai_purchased':    return `+${m.count} qualificações`
    case 'member_invited':        return `Como ${m.role}`
    case 'member_role_changed':   return `${m.from} → ${m.to}`
    case 'member_transferred_out': return `Foi para outra org · ${m.campaigns_paused ?? 0} campanha(s) pausada(s)`
    case 'member_transferred_in':  return `Entrou como ${m.new_role}`
    case 'whatsapp_campaign_quota_consumed': {
      const origem = m.source === 'extra' ? 'pacote extra' : 'plano'
      return m.limit != null ? `${origem} · ${m.used ?? '?'}/${m.limit} no ciclo` : origem
    }
    case 'whatsapp_campaign_quota_released':
      return `Voltou pro ${m.source === 'extra' ? 'pacote extra' : 'plano'} · o envio não chegou a sair`
    default:                      return apiEventDetail(entry.event_type, m)
  }
}


function oldestVisibleDate(): string {
  // Eventos operacionais vivem 60 dias; essa é a data de corte que os usuários enxergam
  return new Date(Date.now() - 60 * 86_400_000).toLocaleDateString('pt-BR', {
    day: '2-digit', month: 'long', year: 'numeric',
  })
}

// ─── Component ───────────────────────────────────────────────────────────────
export function ActivityLogSection() {
  const { org } = useOrg()
  const [page, setPage] = useState(0)
  const [filters, setFilters] = useState<Filters>({
    categoryPrefix: '',
    actorId: '',
    period: '30d',
  })

  function setFilter<K extends keyof Filters>(key: K, val: Filters[K]) {
    setFilters(f => ({ ...f, [key]: val }))
    setPage(0)
  }

  const fromDate = getFromDate(filters.period)

  // Load org members for the actor filter dropdown
  const { data: members = [], isError: membersError } = useQuery<DbOrgMember[]>({
    queryKey: ['org-members-list', org?.id],
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase.rpc as any)('get_org_members', { p_org_id: org!.id })
      if (error) throw error
      return (data ?? []) as DbOrgMember[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  const { data: rows = [], isLoading, isError } = useQuery<LogEntry[]>({
    queryKey: ['org-activity-log', org?.id, page, filters.actorId, filters.period, filters.categoryPrefix],
    queryFn: async () => {
      const actorParam =
        filters.actorId === '' ? null
        : filters.actorId === '__system__' ? '00000000-0000-0000-0000-000000000000'
        : filters.actorId || null

      // Fase 13 da auditoria (13.9): o filtro de categoria agora vai pro RPC
      // (array de prefixos startsWith, mesma semântica que matchesCategory
      // já tinha) em vez de só filtrar as PAGE_SIZE linhas já paginadas —
      // sem isso, paginação e "Nenhuma atividade" mentiam sobre o total real.
      const prefixesParam = filters.categoryPrefix ? filters.categoryPrefix.split('|') : null

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase.rpc as any)('get_org_activity_log', {
        p_limit:               PAGE_SIZE,
        p_offset:              page * PAGE_SIZE,
        p_event_type_prefixes: prefixesParam,
        p_actor_id:            actorParam,
        p_from:                fromDate,
        p_to:                  null,
      })
      if (error) throw error
      return (data ?? []) as LogEntry[]
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  const totalCount = rows[0]?.total_count ?? 0
  const totalPages = Math.ceil(totalCount / PAGE_SIZE)
  const hasPrev = page > 0
  const hasNext = page + 1 < totalPages

  const hasActiveFilters =
    filters.categoryPrefix !== '' ||
    filters.actorId !== '' ||
    filters.period !== '30d'

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b flex items-center gap-2">
        <Clock size={18} className="text-muted-foreground" weight="duotone" />
        <div>
          <h3 className="font-semibold text-sm">Histórico de Atividades</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Registros recentes da sua organização, inclusive o que foi feito pela API
          </p>
        </div>
      </div>

      {/* Retention banner */}
      <div className="px-5 py-2.5 bg-muted/40 border-b flex flex-wrap items-center gap-x-1 gap-y-1 text-[11px] text-muted-foreground">
        <Warning size={13} className="shrink-0 text-amber-500" weight="fill" />
        <span>
          Eventos operacionais ficam por <span className="font-medium text-foreground">60 dias</span>.
          Pagamentos e alterações de equipe ficam por <span className="font-medium text-foreground">1 ano</span>.
          Registros anteriores a <span className="font-medium text-foreground">{oldestVisibleDate()}</span> são removidos automaticamente.
        </span>
      </div>

      {/* Filters */}
      <div className="px-5 py-3 border-b flex flex-wrap items-center gap-2">
        <CustomSelect
          size="sm"
          value={filters.categoryPrefix || '__all__'}
          onValueChange={val => setFilter('categoryPrefix', val === '__all__' ? '' : val)}
          options={CATEGORIES.map(c => ({ value: c.prefix || '__all__', label: c.label }))}
        />

        <CustomSelect
          size="sm"
          value={filters.period}
          onValueChange={val => setFilter('period', val)}
          options={PERIODS.map(p => ({ value: p.value, label: p.label }))}
        />

        <CustomSelect
          size="sm"
          value={filters.actorId || '__all__'}
          onValueChange={val => setFilter('actorId', val === '__all__' ? '' : val)}
          disabled={membersError}
          options={[
            { value: '__all__', label: 'Todos os usuários' },
            { value: '__system__', label: '⚙ Sistema' },
            ...members.map(m => ({ value: m.id, label: m.name })),
          ]}
        />

        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            onClick={() => { setFilters({ categoryPrefix: '', actorId: '', period: '30d' }); setPage(0) }}
          >
            Limpar filtros
          </Button>
        )}

        {totalCount > 0 && (
          <span className="ml-auto text-[11px] text-muted-foreground">
            {filters.categoryPrefix ? `${rows.length} de ` : ''}{totalCount} evento{totalCount !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16 text-sm text-muted-foreground gap-2">
          <div className="h-4 w-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
          Carregando...
        </div>
      ) : isError ? (
        <div className="flex items-center justify-center py-16 text-sm text-destructive gap-2">
          <Warning size={16} weight="fill" />
          Erro ao carregar histórico
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-2 text-center">
          <Clock size={32} className="text-muted-foreground/40" weight="duotone" />
          <p className="text-sm font-medium text-muted-foreground">Nenhuma atividade encontrada</p>
          <p className="text-xs text-muted-foreground/70 max-w-xs">
            Os eventos aparecerão aqui conforme a equipe usar a plataforma.
          </p>
        </div>
      ) : (
        // Scroll interno: max 420px de altura, thead fixo com sticky top-0
        <div className="overflow-x-auto overflow-y-auto max-h-[420px]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="border-b bg-card">
                <th className="text-left px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground bg-muted/30">Evento</th>
                <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground bg-muted/30">Quem</th>
                <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground bg-muted/30">Detalhes</th>
                <th className="text-right px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground bg-muted/30">Data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {rows.map(entry => {
                const conf = eventConf(entry.event_type)
                const displayName = renderEntityName(entry)
                const detail      = renderDetail(entry)

                return (
                  <tr key={entry.log_id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-5 py-3">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${conf.badge}`}>
                        {conf.icon}
                        {conf.label}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {entry.actor_id ? (
                        <div className="flex items-center gap-1.5">
                          <div className="h-5 w-5 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <User size={11} className="text-primary" weight="bold" />
                          </div>
                          <span className="text-xs truncate max-w-[120px]" title={entry.actor_name ?? ''}>
                            {entry.actor_name ?? 'Usuário'}
                          </span>
                          {isViaApi(entry.metadata) && (
                            <span
                              className="shrink-0 rounded-md border border-indigo-500/20 bg-indigo-500/10 px-1 py-px text-[10px] font-semibold text-indigo-700"
                              title="Feito por um token de API em nome deste usuário"
                            >
                              via API
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <div className="h-5 w-5 rounded-full bg-muted flex items-center justify-center shrink-0">
                            <Gear size={11} className="text-muted-foreground" weight="bold" />
                          </div>
                          <span className="text-xs text-muted-foreground">Sistema</span>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-0.5">
                        {displayName && (
                          <span className="text-xs font-medium truncate max-w-[200px]" title={displayName}>
                            {displayName}
                          </span>
                        )}
                        {detail && (
                          <span className="text-[11px] text-muted-foreground">{detail}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <span className="text-xs text-muted-foreground cursor-default" title={formatExact(entry.created_at)}>
                        {formatRelative(entry.created_at)}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="px-5 py-3 border-t flex items-center justify-between">
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" disabled={!hasPrev} onClick={() => setPage(p => p - 1)}>
            <ArrowLeft size={13} />
            Anterior
          </Button>
          <span className="text-xs text-muted-foreground">Página {page + 1} de {totalPages}</span>
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" disabled={!hasNext} onClick={() => setPage(p => p + 1)}>
            Próxima
            <ArrowRight size={13} />
          </Button>
        </div>
      )}
    </div>
  )
}
