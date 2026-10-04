import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { startOfMonth, subMonths, endOfMonth, subDays, format, getDaysInMonth } from 'date-fns'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { SelectOption } from '@/shared/ui/custom-select'
import { KPICards } from './KPICards'
import { LeadsOverTime } from './LeadsOverTime'
import { ConversionFunnel } from './ConversionFunnel'
import { LeadsBySource } from './LeadsBySource'
import { TopCampaigns } from './TopCampaigns'
import { TeamActivity } from './TeamActivity'
import { AIQualifyStats } from './AIQualifyStats'
import { InstanceStats } from './InstanceStats'
import { ReplyRateBySegment } from './ReplyRateBySegment'

type Period = '7d' | '30d' | '90d' | 'mes' | 'mes_ant'

const PERIODS: { value: Period; label: string }[] = [
  { value: '7d',      label: '7 dias' },
  { value: '30d',     label: '30 dias' },
  { value: '90d',     label: '90 dias' },
  { value: 'mes',     label: 'Este mês' },
  { value: 'mes_ant', label: 'Mês passado' },
]

function getPrevPeriodDates(period: Period): { prevStart: string; prevEnd: string } {
  const now = new Date()
  switch (period) {
    case '7d':
      return {
        prevStart: format(subDays(now, 13), "yyyy-MM-dd'T'00:00:00xxx"),
        prevEnd:   format(subDays(now, 7),  "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case '30d':
      return {
        prevStart: format(subDays(now, 59), "yyyy-MM-dd'T'00:00:00xxx"),
        prevEnd:   format(subDays(now, 30), "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case '90d':
      return {
        prevStart: format(subDays(now, 179), "yyyy-MM-dd'T'00:00:00xxx"),
        prevEnd:   format(subDays(now, 90),  "yyyy-MM-dd'T'23:59:59xxx"),
      }
    case 'mes': {
      // Fase 12.3 (MÉDIO): comparava o mês atual PARCIAL (só até hoje) contra
      // o mês anterior INTEIRO — no dia 3 do mês, 3 dias de dado comparados
      // com ~30 sempre davam uma queda artificial de ~90%, sem nenhuma
      // relação com tendência real ("mês parcial vs mês completo" é o erro
      // clássico de comparação month-to-date). Trunca o mês anterior no MESMO
      // dia relativo, limitado ao último dia real desse mês (ex.: comparar
      // dia 31 com fevereiro usa o dia 28/29).
      const prev = subMonths(now, 1)
      const dayOfMonth = Math.min(now.getDate(), getDaysInMonth(prev))
      const prevEndDate = new Date(prev.getFullYear(), prev.getMonth(), dayOfMonth, 23, 59, 59)
      return {
        prevStart: format(startOfMonth(prev), "yyyy-MM-dd'T'00:00:00xxx"),
        prevEnd:   format(prevEndDate,        "yyyy-MM-dd'T'23:59:59xxx"),
      }
    }
    case 'mes_ant': {
      const prev = subMonths(now, 2)
      return {
        prevStart: format(startOfMonth(prev), "yyyy-MM-dd'T'00:00:00xxx"),
        prevEnd:   format(endOfMonth(prev),   "yyyy-MM-dd'T'23:59:59xxx"),
      }
    }
  }
}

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
  avatar_url: string | null
}

export function AnalyticsTab() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const [period, setPeriod]                 = useState<Period>('30d')
  const [selectedMember, setSelectedMember] = useState<string>('__geral__')

  const orgId   = org?.id
  const { start, end } = getPeriodDates(period)

  const isGeral = selectedMember === '__geral__'
  // Members see their own data; admin pode filtrar por membro
  const userId = isAdmin ? (isGeral ? null : selectedMember) : null

  const { prevStart, prevEnd } = getPrevPeriodDates(period)

  // ── Supabase Realtime ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!orgId) return

    const channel = supabase
      .channel(`analytics-${orgId}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'leads',     filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['analytics', orgId] }),
      )
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'campaigns', filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['analytics', orgId] }),
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          console.debug('[Analytics] Realtime conectado')
        }
      })

    return () => { supabase.removeChannel(channel) }
  }, [orgId, qc])

  // ── Membros ───────────────────────────────────────────────────────────────
  const { data: members = [] } = useQuery<MemberProfile[]>({
    queryKey: ['org-members-avatar', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, avatar_url')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      return (data ?? []) as MemberProfile[]
    },
    enabled: !!orgId && isAdmin,
    staleTime: 60_000,
  })

  const memberOptions: SelectOption[] = [
    { value: '__geral__', label: 'Geral' },
    ...members.map(m => ({ value: m.id, label: m.name })),
  ]

  // Mapa id → avatar_url para enriquecer TeamActivity
  const avatarMap = Object.fromEntries(members.map(m => [m.id, m.avatar_url]))

  // ── KPIs ──────────────────────────────────────────────────────────────────
  const kpiQuery = useQuery({
    queryKey: ['analytics', orgId, 'kpis', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_kpis', {
        p_start: start, p_end: end, p_user_id: userId,
        p_prev_start: prevStart, p_prev_end: prevEnd,
      } as never)
      if (error) throw error
      return data as {
        leads_count: number; conversion_rate: number
        best_campaign_name: string | null; best_campaign_delivery: number | null
        ai_quals_used: number
        prev_leads_count: number; prev_conversion_rate: number; prev_ai_quals_used: number
      }
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Funil ─────────────────────────────────────────────────────────────────
  const funnelQuery = useQuery({
    queryKey: ['analytics', orgId, 'funnel', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_funnel', {
        p_start: start, p_end: end, p_user_id: userId,
      } as never)
      if (error) throw error
      return (data ?? []) as { stage: string; count: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Origens ───────────────────────────────────────────────────────────────
  const sourcesQuery = useQuery({
    queryKey: ['analytics', orgId, 'sources', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_sources', {
        p_start: start, p_end: end, p_user_id: userId,
      } as never)
      if (error) throw error
      return (data ?? []) as { source: string; count: number; pct: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Top campanhas ─────────────────────────────────────────────────────────
  const campaignsQuery = useQuery({
    queryKey: ['analytics', orgId, 'campaigns', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_top_campaigns', {
        p_start: start, p_end: end, p_user_id: userId, p_limit: 5,
      } as never)
      if (error) throw error
      return (data ?? []) as {
        id: string; name: string; channel: string
        sent_count: number; delivery_pct: number; open_pct: number
      }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Time (admin, visão geral) ─────────────────────────────────────────────
  const teamQuery = useQuery({
    queryKey: ['analytics', orgId, 'team', period],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_team', {
        p_start: start, p_end: end,
      } as never)
      if (error) throw error
      return (data ?? []) as {
        user_id: string; member_name: string
        leads_assigned: number; campaigns_created: number
      }[]
    },
    enabled: !!orgId && isAdmin && isGeral,
    staleTime: 30_000,
  })

  // ── IA Qualify ────────────────────────────────────────────────────────────
  const aiQuery = useQuery({
    queryKey: ['analytics', orgId, 'ai', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_ai_qualify', {
        p_start: start, p_end: end, p_user_id: userId,
      } as never)
      if (error) throw error
      return data as { hot: number; warm: number; cold: number; total: number; avg: number }
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Instâncias WhatsApp ───────────────────────────────────────────────────
  const instanceStatsQuery = useQuery({
    queryKey: ['analytics', orgId, 'instances', period],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_instance_campaign_stats', {
        p_start: start,
        p_end: end,
      } as never)
      if (error) throw error
      return (data ?? []) as {
        instance_id: string; instance_name: string; phone_number: string
        sent_count: number; failed_count: number; campaign_count: number
      }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Fluxos PLUS ──────────────────────────────────────────────────────────
  const flowRunsQuery = useQuery({
    queryKey: ['analytics', orgId, 'flow-runs', period],
    queryFn: async () => {
      // Fase 12.3 (MÉDIO): buscar linhas e contar no JS batia no limite
      // default de 1000 do PostgREST — orgs com mais de 1000 execuções de
      // fluxo no período viam contadores truncados. 3 COUNTs agregados no
      // banco (head:true) não têm esse teto.
      const baseQuery = () => supabase
        .from('flow_automation_runs')
        .select('*', { count: 'exact', head: true })
        .eq('org_id', orgId!)
        .gte('started_at', start)
        .lte('started_at', end)
      const [totalRes, successRes, errorRes] = await Promise.all([
        baseQuery(),
        baseQuery().eq('status', 'success'),
        baseQuery().eq('status', 'error'),
      ])
      if (totalRes.error) throw totalRes.error
      if (successRes.error) throw successRes.error
      if (errorRes.error) throw errorRes.error
      const total = totalRes.count ?? 0
      const success = successRes.count ?? 0
      const errored = errorRes.count ?? 0
      const successRate = total > 0 ? Math.round((success / total) * 100) : 0
      return { total, success, error: errored, successRate }
    },
    enabled: !!orgId && isAdmin,
    staleTime: 30_000,
  })

  // ── Leads no tempo ───────────────────────────────────────────────────────
  const leadsOTQuery = useQuery({
    queryKey: ['analytics', orgId, 'leads-ot', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_leads_over_time', {
        p_start: start, p_end: end, p_user_id: userId,
      } as never)
      if (error) throw error
      return (data ?? []) as { day: string; count: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // ── Fase 8.7 — taxa de resposta por categoria/região/origem ──────────────
  const replyRateQuery = useQuery({
    queryKey: ['analytics', orgId, 'reply-rate', period, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_reply_rate', {
        p_start: start, p_end: end, p_user_id: userId,
      } as never)
      if (error) throw error
      return (data ?? []) as { dimension: 'categoria' | 'regiao' | 'origem'; value: string; contacted: number; replied: number; reply_rate: number }[]
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  // Enriquecer team rows com avatar_url
  const teamWithAvatars = (teamQuery.data ?? []).map(row => ({
    ...row,
    avatar_url: avatarMap[row.user_id] ?? null,
  }))

  const anyLoading = kpiQuery.isLoading || funnelQuery.isLoading || sourcesQuery.isLoading

  return (
    <div className="space-y-5">

      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        {/* Seletor de período */}
        <div className="flex items-center gap-1 bg-muted/50 rounded-xl p-1 overflow-x-auto scrollbar-hide flex-shrink-0">
          {PERIODS.map(p => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap flex-shrink-0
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
          <div className="w-full sm:w-52">
            <CustomSelect
              value={selectedMember}
              onValueChange={setSelectedMember}
              options={memberOptions}
              size="sm"
            />
          </div>
        )}
      </div>

      {/* Gráfico de evolução de leads no tempo */}
      <LeadsOverTime
        data={leadsOTQuery.data ?? null}
        loading={leadsOTQuery.isLoading}
        startDate={start.slice(0, 10)}
        endDate={end.slice(0, 10)}
      />

      {/* KPI cards */}
      <KPICards data={kpiQuery.data ?? null} loading={anyLoading} />

      {/* Funil + Origens */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <ConversionFunnel data={funnelQuery.data ?? null} loading={funnelQuery.isLoading} />
        <LeadsBySource    data={sourcesQuery.data ?? null} loading={sourcesQuery.isLoading} />
      </div>

      {/* Top campanhas */}
      <TopCampaigns data={campaignsQuery.data ?? null} loading={campaignsQuery.isLoading} />

      {/* Estatísticas por conexão WhatsApp */}
      <InstanceStats data={instanceStatsQuery.data ?? null} loading={instanceStatsQuery.isLoading} />

      {/* Onde a base responde melhor */}
      <ReplyRateBySegment data={replyRateQuery.data ?? null} loading={replyRateQuery.isLoading} />

      {/* Atividade do time */}
      {isAdmin && isGeral && (
        <TeamActivity data={teamWithAvatars} loading={teamQuery.isLoading} />
      )}

      {/* IA Qualify */}
      <AIQualifyStats data={aiQuery.data ?? null} loading={aiQuery.isLoading} />

      {/* Fluxos PLUS */}
      {isAdmin && flowRunsQuery.data && flowRunsQuery.data.total > 0 && (
        <div className="bg-card border rounded-2xl p-5">
          <div className="mb-3">
            <p className="text-sm font-semibold">Fluxos PLUS</p>
            <p className="text-xs text-muted-foreground mt-0.5">Execuções de automações no período</p>
          </div>
          <div className="flex gap-6">
            <div>
              <p className="text-2xl font-bold tabular-nums">{flowRunsQuery.data.total.toLocaleString('pt-BR')}</p>
              <p className="text-xs text-muted-foreground">execuções</p>
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums text-green-600 dark:text-green-400">
                {flowRunsQuery.data.successRate}%
              </p>
              <p className="text-xs text-muted-foreground">taxa de sucesso</p>
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{flowRunsQuery.data.success.toLocaleString('pt-BR')}</p>
              <p className="text-xs text-muted-foreground">com sucesso</p>
            </div>
            {flowRunsQuery.data.error > 0 && (
              <div>
                <p className="text-2xl font-bold tabular-nums text-red-600 dark:text-red-400">
                  {flowRunsQuery.data.error.toLocaleString('pt-BR')}
                </p>
                <p className="text-xs text-muted-foreground">com erro</p>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  )
}
