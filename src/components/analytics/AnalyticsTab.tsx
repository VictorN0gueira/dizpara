import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { startOfMonth, subMonths, endOfMonth, subDays, format } from 'date-fns'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { KPICards } from './KPICards'
import { ConversionFunnel } from './ConversionFunnel'
import { LeadsBySource } from './LeadsBySource'
import { TopCampaigns } from './TopCampaigns'
import { TeamActivity } from './TeamActivity'
import { AIQualifyStats } from './AIQualifyStats'

type Period = '7d' | '30d' | '90d' | 'mes' | 'mes_ant'

const PERIODS: { value: Period; label: string }[] = [
  { value: '7d',      label: '7 dias' },
  { value: '30d',     label: '30 dias' },
  { value: '90d',     label: '90 dias' },
  { value: 'mes',     label: 'Este mês' },
  { value: 'mes_ant', label: 'Mês passado' },
]

function getPeriodDates(period: Period): { start: string; end: string } {
  const now = new Date()
  switch (period) {
    case '7d':
      return {
        start: format(subDays(now, 6), "yyyy-MM-dd'T'00:00:00xxx"),
        end:   format(now,              "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case '30d':
      return {
        start: format(subDays(now, 29), "yyyy-MM-dd'T'00:00:00xxx"),
        end:   format(now,              "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case '90d':
      return {
        start: format(subDays(now, 89), "yyyy-MM-dd'T'00:00:00xxx"),
        end:   format(now,              "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case 'mes':
      return {
        start: format(startOfMonth(now), "yyyy-MM-dd'T'00:00:00xxx"),
        end:   format(now,               "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case 'mes_ant': {
      const prev = subMonths(now, 1)
      return {
        start: format(startOfMonth(prev), "yyyy-MM-dd'T'00:00:00xxx"),
        end:   format(endOfMonth(prev),   "yyyy-MM-dd'T'23:59:59xxx"),
      }
    }
  }
}

interface MemberProfile {
  id: string
  name: string
}

export function AnalyticsTab() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const [period, setPeriod]               = useState<Period>('30d')
  const [selectedMember, setSelectedMember] = useState<string | null>(null)

  const orgId = org?.id

  // Dates derived from period selection
  const { start, end } = getPeriodDates(period)
  const userId = isAdmin ? selectedMember : null  // members always see own data via RPC

  // ── Supabase Realtime — invalida todos os analytics quando dados mudam ──────
  useEffect(() => {
    if (!orgId) return

    const channel = supabase
      .channel(`analytics-${orgId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leads',     filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['analytics', orgId] }),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'campaigns', filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['analytics', orgId] }),
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [orgId, qc])

  // ── Membros (admin: para o dropdown de filtro) ───────────────────────────────
  const { data: members } = useQuery<MemberProfile[]>({
    queryKey: ['org-members', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('profiles')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      return (data ?? []) as MemberProfile[]
    },
    enabled: !!orgId && isAdmin,
    staleTime: 60_000,
  })

  // ── KPIs ────────────────────────────────────────────────────────────────────
  const kpiQuery = useQuery({
    queryKey: ['analytics', orgId, 'kpis', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_kpis', {
        p_start: start, p_end: end, p_user_id: userId,
      })
      if (error) throw error
      return data as { leads_count: number; conversion_rate: number; best_campaign_name: string | null; best_campaign_delivery: number | null; ai_quals_used: number }
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Funil ───────────────────────────────────────────────────────────────────
  const funnelQuery = useQuery({
    queryKey: ['analytics', orgId, 'funnel', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_funnel', {
        p_start: start, p_end: end, p_user_id: userId,
      })
      if (error) throw error
      return (data ?? []) as { stage: string; count: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Origens ─────────────────────────────────────────────────────────────────
  const sourcesQuery = useQuery({
    queryKey: ['analytics', orgId, 'sources', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_sources', {
        p_start: start, p_end: end, p_user_id: userId,
      })
      if (error) throw error
      return (data ?? []) as { source: string; count: number; pct: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Campanhas ────────────────────────────────────────────────────────────────
  const campaignsQuery = useQuery({
    queryKey: ['analytics', orgId, 'campaigns', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_top_campaigns', {
        p_start: start, p_end: end, p_user_id: userId, p_limit: 5,
      })
      if (error) throw error
      return (data ?? []) as { id: string; name: string; channel: string; sent_count: number; delivery_pct: number; open_pct: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Time (só admin quando nenhum membro específico selecionado) ──────────────
  const teamQuery = useQuery({
    queryKey: ['analytics', orgId, 'team', period],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_team', {
        p_start: start, p_end: end,
      })
      if (error) throw error
      return (data ?? []) as { user_id: string; member_name: string; leads_assigned: number; campaigns_created: number }[]
    },
    enabled: !!orgId && isAdmin && selectedMember === null,
    staleTime: 30_000,
  })

  // ── IA Qualify ───────────────────────────────────────────────────────────────
  const aiQuery = useQuery({
    queryKey: ['analytics', orgId, 'ai', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_ai_qualify', {
        p_start: start, p_end: end, p_user_id: userId,
      })
      if (error) throw error
      return data as { hot: number; warm: number; cold: number; total: number; avg: number }
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  const anyLoading = kpiQuery.isLoading || funnelQuery.isLoading || sourcesQuery.isLoading

  return (
    <div className="space-y-6">

      {/* Toolbar: período + filtro de membro */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Período */}
        <div className="flex items-center gap-1 bg-muted/50 rounded-xl p-1">
          {PERIODS.map(p => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all
                ${period === p.value
                  ? 'bg-white dark:bg-zinc-800 text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Filtro de vendedor (admin only) */}
        {isAdmin && (
          <select
            value={selectedMember ?? ''}
            onChange={e => setSelectedMember(e.target.value || null)}
            className="text-xs font-medium border rounded-lg px-3 py-2 bg-card text-foreground
              focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
          >
            <option value="">Todos os vendedores</option>
            {(members ?? []).map(m => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        )}
      </div>

      {/* KPI cards */}
      <KPICards data={kpiQuery.data ?? null} loading={anyLoading} />

      {/* Funil + Origens (lado a lado em telas grandes) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ConversionFunnel data={funnelQuery.data ?? null} loading={funnelQuery.isLoading} />
        <LeadsBySource    data={sourcesQuery.data ?? null} loading={sourcesQuery.isLoading} />
      </div>

      {/* Top campanhas */}
      <TopCampaigns data={campaignsQuery.data ?? null} loading={campaignsQuery.isLoading} />

      {/* Atividade do time (admin, visão geral) */}
      {isAdmin && selectedMember === null && (
        <TeamActivity data={teamQuery.data ?? null} loading={teamQuery.isLoading} />
      )}

      {/* IA Qualify */}
      <AIQualifyStats data={aiQuery.data ?? null} loading={aiQuery.isLoading} />

    </div>
  )
}
