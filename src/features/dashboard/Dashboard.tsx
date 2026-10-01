import { useState, useEffect, lazy, Suspense } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  Users,
  MegaphoneSimple,
  PlugsConnected,
  ArrowRight,
  Plus,
  TrendUp,
  Lightning,
  MapPin,
  Star,
  Phone,
  EnvelopeSimple,
  Brain,
  ChartBar,
  House,
  Fire,
} from '@phosphor-icons/react'
const LeadsAreaChart = lazy(() =>
  import('@/shared/components/charts/LazyCharts').then(m => ({ default: m.LeadsAreaChart }))
)
const LeadsBarChart = lazy(() =>
  import('@/shared/components/charts/LazyCharts').then(m => ({ default: m.LeadsBarChart }))
)
import { format, subDays } from 'date-fns'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { formatNumber } from '@/shared/lib/utils'
import type { DbCampaign } from '@/shared/types/database'
import { useAuth } from '@/app/providers/AuthContext'
import { OnboardingChecklist } from '@/features/dashboard/components/OnboardingChecklist'
import { BrazilStateGrid } from '@/shared/components/charts/BrazilStateGrid'

const AnalyticsTab = lazy(() =>
  import('@/shared/components/analytics/AnalyticsTab').then(m => ({ default: m.AnalyticsTab }))
)

const campaignStatusMap: Record<string, { label: string; color: string }> = {
  rascunho: { label: 'Rascunho', color: 'bg-muted-foreground/20 text-muted-foreground' },
  agendada: { label: 'Agendada', color: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400' },
  enviando: { label: 'Enviando', color: 'bg-brand-cyan/10 text-brand-cyan' },
  concluida: { label: 'Concluída', color: 'bg-green-100 text-green-700 dark:bg-green-950/50 dark:text-green-400' },
  pausada: { label: 'Pausada', color: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400' },
  erro: { label: 'Erro', color: 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-400' },
}

interface StatCardProps {
  title: string
  value: string | number
  subtitle?: string
  icon: React.ElementType
  iconBg: string
  iconColor: string
}

function StatCard({ title, value, subtitle, icon: Icon, iconBg, iconColor }: StatCardProps) {
  return (
    <div className="bg-card border rounded-xl p-5 hover:shadow-sm transition-shadow">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{title}</p>
        <div className={`w-8 h-8 rounded-lg ${iconBg} flex items-center justify-center`}>
          <Icon size={16} weight="fill" className={iconColor} />
        </div>
      </div>
      <p className="text-2xl font-bold text-foreground">{value}</p>
      {subtitle && <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>}
    </div>
  )
}

type GeoView = 'heatmap' | 'bars'

function GeoCard({ leadsByState }: { leadsByState: { state: string; count: number }[] }) {
  const [view, setView] = useState<GeoView>('heatmap')

  return (
    <>
      <div className="flex items-center justify-between p-5 pb-0">
        <div>
          <h3 className="font-semibold text-sm">Distribuição Geográfica</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Leads capturados por estado (últimos 30 dias)</p>
        </div>
        <div className="flex items-center gap-1 bg-muted/60 rounded-lg p-0.5">
          <button
            onClick={() => setView('heatmap')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition-all ${view === 'heatmap' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <MapPin size={11} weight={view === 'heatmap' ? 'fill' : 'regular'} />
            Mapa
          </button>
          <button
            onClick={() => setView('bars')}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition-all ${view === 'bars' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <ChartBar size={11} weight={view === 'bars' ? 'fill' : 'regular'} />
            Barras
          </button>
        </div>
      </div>

      <div className="p-5">
        {leadsByState.length > 0 ? (
          view === 'heatmap' ? (
            <BrazilStateGrid data={leadsByState} />
          ) : (
            <Suspense fallback={<div className="h-[200px] animate-pulse bg-muted/30 rounded-lg" />}>
              <LeadsBarChart data={leadsByState} />
            </Suspense>
          )
        ) : (
          <div className="h-[200px] flex items-center justify-center">
            <div className="text-center">
              <div className="w-14 h-14 rounded-2xl bg-brand-blue/10 flex items-center justify-center mx-auto mb-3">
                <MapPin size={24} className="text-brand-blue" />
              </div>
              <p className="text-sm font-medium">Nenhum dado geográfico</p>
              <p className="text-xs text-muted-foreground mt-1">Capture leads para ver a distribuição por estado</p>
            </div>
          </div>
        )}
      </div>
    </>
  )
}

type DashTab = 'resumo' | 'analytics'

export default function DashboardPage() {
  const { user } = useAuth()
  const { org, leadsUsed, leadsLimit, plan, extraAiQualifications, isAdmin } = useOrg()
  const qc = useQueryClient()
  const [activeTab, setActiveTab] = useState<DashTab>('resumo')

  const { data: campaigns } = useQuery<Pick<DbCampaign, 'id' | 'name' | 'status' | 'sent_count' | 'failed_count' | 'created_at' | 'completed_at'>[]>({
    queryKey: ['campaigns-recent', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name, status, sent_count, failed_count, created_at, completed_at')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
        .limit(5)
      if (error) throw error
      return (data ?? []) as Pick<DbCampaign, 'id' | 'name' | 'status' | 'sent_count' | 'failed_count' | 'created_at' | 'completed_at'>[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  const { data: campaignStats } = useQuery({
    queryKey: ['campaigns-alltime-stats', org?.id],
    queryFn: async () => {
      // RPC agrega no banco (1 row) em vez de puxar todas as campanhas e somar no JS
      const { data, error } = await supabase.rpc('campaign_stats')
      if (error) throw error
      return {
        sentTotal: (data?.totalEnviados ?? 0) as number,
        failedTotal: (data?.totalFailed ?? 0) as number,
        concluded: (data?.concluidas ?? 0) as number,
      }
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  const { data: leadsByDay } = useQuery({
    queryKey: ['leads-by-day', org?.id],
    queryFn: async () => {
      // RPC agrega no banco (30 rows) em vez de puxar 10k rows e processar no JS
      const { data, error } = await supabase.rpc('get_leads_by_day_30')
      if (error) throw error

      // Garante todos os 30 dias no array, mesmo os sem leads
      const map: Record<string, number> = {}
      for (let i = 29; i >= 0; i--) {
        map[format(subDays(new Date(), i), 'dd/MM')] = 0
      }
      for (const row of (data ?? []) as { date: string; leads: number }[]) {
        if (row.date in map) map[row.date] = Number(row.leads)
      }
      return Object.entries(map).map(([date, leads]) => ({ date, leads }))
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  const { data: leadsByState } = useQuery({
    queryKey: ['leads-by-state', org?.id],
    queryFn: async () => {
      // RPC agrega no banco (10 rows) em vez de puxar 10k rows e processar no JS
      const { data, error } = await supabase.rpc('get_leads_by_state_30')
      if (error) throw error
      return (data ?? []) as { state: string; count: number }[]
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  // Distribuição de score da base — via RPC de agregação (não traz todas
  // as rows; o limite de 1000 do Supabase distorceria orgs grandes).
  const { data: scoreDistribution } = useQuery({
    queryKey: ['leads-score-distribution', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('lead_score_stats')
      if (error) throw error
      return {
        hot: data?.hot ?? 0,
        warm: data?.warm ?? 0,
        cold: data?.cold ?? 0,
        total: data?.total ?? 0,
        avg: data?.avg ?? 0,
      }
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  const { data: connectionsCount } = useQuery({
    queryKey: ['connections-count', org?.id],
    queryFn: async () => {
      // Fase 17.6 (Ultimate Code Review, achado real via varredura de menu):
      // select('*') em email_configs pede TODAS as colunas, incluindo
      // smtp_password — que não tem GRANT de SELECT pra authenticated
      // (correto, nunca deveria voltar pro cliente). Postgres recusa a
      // query inteira com 403 mesmo sendo um head:true/count só. O widget
      // "Conexões" do Dashboard mostrava 0 e-mails conectados sempre,
      // mesmo com contas verificadas. select('id') pede uma coluna com
      // GRANT normal — count exato sem tocar em nada sensível.
      const [{ count: emailCount }, { count: waCount }] = await Promise.all([
        supabase.from('email_configs').select('id', { count: 'exact', head: true }).eq('is_verified', true),
        supabase.from('whatsapp_instances').select('id', { count: 'exact', head: true }).eq('status', 'connected'),
      ])
      return { email: emailCount ?? 0, whatsapp: waCount ?? 0 }
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  // Top 5 favoritos por score (migration 039)
  const { data: topFavorites = [] } = useQuery<Array<{
    id: string; name: string; email: string | null; phone: string | null;
    lead_score: number | null; category: string | null
  }>>({
    queryKey: ['dashboard-top-favorites', org?.id, user?.id],
    queryFn: async () => {
      // Fase 9 da auditoria: leads.is_favorite/favorited_at são colunas mortas
      // desde a migration 152 (favoritos moveram pra lead_favorites, por
      // usuário) — este widget mostrava sempre os mesmos leads "congelados"
      // de antes da migration. RLS de lead_favorites já escopa pro usuário atual.
      const { data: favRows } = await supabase.from('lead_favorites').select('lead_id')
      const favIds = (favRows ?? []).map(r => r.lead_id as string)
      if (favIds.length === 0) return []

      const { data } = await supabase
        .from('leads')
        .select('id, name, email, phone, lead_score, category')
        .in('id', favIds)
        // Oportunidades do Radar pendentes/recusadas não são leads de verdade —
        // mesmo filtro do Leads.tsx (podem ter sido favoritadas via o bug do
        // Pipeline que não filtrava por radar_status).
        .or('radar_status.is.null,radar_status.eq.aceito')
        .order('lead_score', { ascending: false, nullsFirst: false })
        .limit(5)
      return (data ?? []) as Array<{
        id: string; name: string; email: string | null; phone: string | null;
        lead_score: number | null; category: string | null
      }>
    },
    enabled: !!org?.id && !!user?.id,
    staleTime: 60_000,
  })

  // Leads quentes (score >= 71) capturados nos últimos 7 dias
  const { data: hotLeadsRecent = [] } = useQuery<Array<{
    id: string; name: string; lead_score: number; category: string | null; city: string | null
  }>>({
    queryKey: ['hot-leads-recent', org?.id, format(subDays(new Date(), 7), 'yyyy-MM-dd')],
    queryFn: async () => {
      const since7d = subDays(new Date(), 7)
      const { data } = await supabase
        .from('leads')
        .select('id, name, lead_score, category, city')
        .eq('org_id', org!.id)
        .gte('lead_score', 71)
        .gte('created_at', since7d.toISOString())
        // Oportunidades do Radar pendentes/recusadas não são leads de verdade.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .order('lead_score', { ascending: false, nullsFirst: false })
        .limit(5)
      return (data ?? []) as Array<{
        id: string; name: string; lead_score: number; category: string | null; city: string | null
      }>
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  const { data: aiQuota } = useQuery<{ count: number; limit: number; plan: string; pct: number; resets_in?: number }>({
    queryKey: ['ai-quota-today', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_my_ai_quota')
      if (error) throw error
      return data as { count: number; limit: number; plan: string; pct: number }
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  const { data: flowRuns24h } = useQuery({
    queryKey: ['flow-runs-24h', org?.id],
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      // Fase 12.3 (MÉDIO): buscar as linhas e contar no JS batia no limite
      // default de 1000 do PostgREST — qualquer org com mais de 1000 execuções
      // de fluxo em 24h via os contadores truncados e errados. 3 COUNTs
      // agregados no banco (head:true, sem trazer nenhuma linha) não têm
      // esse teto.
      const baseQuery = () => supabase
        .from('flow_automation_runs')
        .select('*', { count: 'exact', head: true })
        .eq('org_id', org!.id)
        .gte('started_at', since)
      const [totalRes, successRes, errorRes] = await Promise.all([
        baseQuery(),
        baseQuery().eq('status', 'success'),
        baseQuery().eq('status', 'error'),
      ])
      if (totalRes.error) throw totalRes.error
      if (successRes.error) throw successRes.error
      if (errorRes.error) throw errorRes.error
      return {
        total: totalRes.count ?? 0,
        success: successRes.count ?? 0,
        error: errorRes.count ?? 0,
      }
    },
    enabled: !!org?.id && isAdmin,
    staleTime: 60_000,
  })

  useEffect(() => {
    if (!org?.id || !isAdmin) return
    const channel = supabase
      .channel(`dashboard-flow-runs-${org.id}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'flow_automation_runs',
        filter: `org_id=eq.${org.id}`,
      }, () => qc.invalidateQueries({ queryKey: ['flow-runs-24h', org.id] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, isAdmin, qc])

  const sentCampaigns = campaignStats?.concluded ?? 0
  const totalSent = campaignStats?.sentTotal ?? 0
  const totalFailed = campaignStats?.failedTotal ?? 0
  const deliveryRate = totalSent + totalFailed > 0
    ? Math.round((totalSent / (totalSent + totalFailed)) * 100)
    : 0

  const planLabels: Record<string, string> = { basico: 'Básico', inicial: 'Starter', pro: 'Pro', business: 'Business' }
  const firstName = (user?.user_metadata?.name as string | undefined)?.split(' ')[0] ?? 'usuário'

  const maxLeads = Math.max(...(leadsByDay?.map(d => d.leads) ?? [0]), 1)

  return (
    <div className="space-y-6">

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b">
        {([
          { value: 'resumo',    label: 'Resumo',    icon: House    },
          { value: 'analytics', label: 'Analytics', icon: ChartBar },
        ] as { value: DashTab; label: string; icon: React.ElementType }[]).map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            onClick={() => setActiveTab(value)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors
              ${activeTab === value
                ? 'border-brand-blue text-brand-blue'
                : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            <Icon size={15} weight={activeTab === value ? 'fill' : 'regular'} />
            {label}
          </button>
        ))}
      </div>

      {/* Aba Analytics */}
      {activeTab === 'analytics' && (
        <Suspense fallback={
          <div className="space-y-6">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-24 rounded-2xl bg-muted animate-pulse" />
            ))}
          </div>
        }>
          <AnalyticsTab />
        </Suspense>
      )}

      {/* Aba Resumo — conteúdo original abaixo (oculto quando Analytics ativo) */}
      {activeTab === 'resumo' && <>

      <OnboardingChecklist />

      {/* Welcome */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wider">Bem-vindo de volta</p>
          <h2 className="text-2xl font-bold mt-1">{firstName}</h2>
          <div className="flex items-center gap-2 mt-1.5">
            <span className="text-sm text-muted-foreground">{org?.name}</span>
            <span className="w-1 h-1 rounded-full bg-muted-foreground/30 inline-block" />
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-navy/8 text-brand-navy text-xs font-semibold border border-brand-navy/15 dark:bg-brand-blue/10 dark:text-brand-blue dark:border-brand-blue/20">
              <Lightning size={10} weight="fill" />
              {planLabels[plan]}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/leads">
            <Button variant="outline" size="sm">
              <Users size={15} />
              Capturar leads
            </Button>
          </Link>
          <Link to="/campaigns">
            <Button size="sm">
              <Plus size={15} weight="bold" />
              Nova campanha
            </Button>
          </Link>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Leads capturados"
          value={formatNumber(leadsUsed)}
          subtitle={`de ${formatNumber(leadsLimit)} neste mês`}
          icon={Users}
          iconBg="bg-brand-cyan/10"
          iconColor="text-brand-cyan"
        />
        <StatCard
          title="Campanhas enviadas"
          value={sentCampaigns}
          subtitle="campanhas concluídas"
          icon={MegaphoneSimple}
          iconBg="bg-brand-blue/10"
          iconColor="text-brand-blue"
        />
        <StatCard
          // Fase 12.2 (ALTO): "Taxa de entrega" também é usado em
          // CampaignSummaryCard com um denominador DIFERENTE (sent/total_
          // recipients, em vez de sent/(sent+failed) aqui) — a mesma
          // campanha em andamento mostrava números completamente diferentes
          // sob o mesmo nome. Renomeado pra deixar claro que esta métrica é
          // "das mensagens que tentamos enviar, quantas tiveram sucesso" —
          // não "quanto da campanha já foi entregue".
          title="Taxa de sucesso nos envios"
          value={`${deliveryRate}%`}
          subtitle={`${formatNumber(totalSent)} mensagens`}
          icon={TrendUp}
          iconBg="bg-green-100 dark:bg-green-950/40"
          iconColor="text-green-600 dark:text-green-400"
        />
        <StatCard
          title="Conexões ativas"
          value={(connectionsCount?.email ?? 0) + (connectionsCount?.whatsapp ?? 0)}
          subtitle={`${connectionsCount?.email ?? 0} email · ${connectionsCount?.whatsapp ?? 0} WhatsApp`}
          icon={PlugsConnected}
          iconBg="bg-amber-100 dark:bg-amber-950/40"
          iconColor="text-amber-600 dark:text-amber-400"
        />
      </div>

      {/* Card de leads quentes recentes — aparece quando há leads hot nos últimos 7 dias */}
      {hotLeadsRecent.length > 0 && (
        <div className="bg-card border border-emerald-200 dark:border-emerald-900/50 rounded-xl p-5 bg-emerald-50/40 dark:bg-emerald-950/20">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 flex items-center justify-center">
                <Fire size={14} weight="fill" className="text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">
                  Leads Quentes
                </p>
                <p className="text-[11px] text-muted-foreground">Capturados nos últimos 7 dias com score ≥ 71</p>
              </div>
            </div>
            <Link
              to="/leads?sortBy=score&minScore=71"
              className="flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Ver todos <ArrowRight size={12} weight="bold" />
            </Link>
          </div>
          <div className="space-y-2">
            {hotLeadsRecent.map(lead => (
              <Link
                key={lead.id}
                to={`/leads?id=${lead.id}`}
                className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-emerald-100/60 dark:hover:bg-emerald-950/40 transition-colors group"
              >
                <div className="w-7 h-7 rounded-full bg-emerald-100 dark:bg-emerald-900/60 flex items-center justify-center flex-shrink-0">
                  <span className="text-xs font-black text-emerald-700 dark:text-emerald-300">
                    {lead.name.charAt(0).toUpperCase()}
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition-colors">
                    {lead.name}
                  </p>
                  {(lead.category || lead.city) && (
                    <p className="text-[11px] text-muted-foreground truncate">
                      {[lead.category, lead.city].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {lead.lead_score}
                  </span>
                  <Fire size={11} weight="fill" className="text-emerald-500" />
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Card de quota de IA — sempre visível quando o plano permite */}
      {aiQuota && aiQuota.limit > 0 && (() => {
        const pct = aiQuota.pct
        const isWarning = pct >= 80 && pct < 100
        const isExhausted = pct >= 100
        const barColor = isExhausted
          ? 'bg-red-500'
          : isWarning
          ? 'bg-amber-500'
          : 'bg-violet-500'
        const borderColor = isExhausted
          ? 'border-red-500/30 bg-red-500/5'
          : isWarning
          ? 'border-amber-500/30 bg-amber-500/5'
          : 'border-border'
        const textColor = isExhausted ? 'text-red-600 dark:text-red-400' : isWarning ? 'text-amber-600 dark:text-amber-400' : 'text-violet-600 dark:text-violet-400'

        return (
          <div className={`bg-card border rounded-xl p-5 transition-all ${borderColor}`}>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                  isExhausted ? 'bg-red-100 dark:bg-red-950/40' : isWarning ? 'bg-amber-100 dark:bg-amber-950/40' : 'bg-violet-100 dark:bg-violet-950/40'
                }`}>
                  <Brain size={16} weight="fill" className={textColor} />
                </div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">IA — Qualificações esta semana</p>
              </div>
              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                isExhausted
                  ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
                  : isWarning
                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
                  : 'bg-muted text-muted-foreground'
              }`}>
                {isExhausted ? 'Esgotado' : isWarning ? `${pct}% usado` : 'Normal'}
              </span>
            </div>

            <div className="flex items-end justify-between mb-2">
              <p className="text-2xl font-bold">
                {aiQuota.count}
                <span className="text-base font-normal text-muted-foreground">/{aiQuota.limit}</span>
              </p>
              <p className="text-xs text-muted-foreground mb-0.5">
                {(aiQuota.resets_in ?? 7) <= 1 ? 'Renova amanhã (segunda)' : `Renova em ${aiQuota.resets_in ?? 7} dias`}
              </p>
            </div>

            {/* Barra de progresso */}
            <div className="h-1.5 bg-muted rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                style={{ width: `${Math.min(pct, 100)}%` }}
              />
            </div>

            {isExhausted && extraAiQualifications === 0 && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-2">
                Limite semanal atingido. Novos leads continuam chegando, mas a qualificação automática retoma na próxima segunda-feira.
              </p>
            )}
            {isExhausted && extraAiQualifications > 0 && (
              <p className="text-xs text-violet-600 dark:text-violet-400 mt-2">
                Cota do plano esgotada — usando seus {extraAiQualifications.toLocaleString('pt-BR')} extras.
              </p>
            )}
            {isWarning && !isExhausted && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">
                Restam apenas {aiQuota.limit - aiQuota.count} qualificações hoje.
              </p>
            )}
            {extraAiQualifications > 0 && !isExhausted && (
              <p className="text-xs text-violet-600 dark:text-violet-400 mt-2">
                + {extraAiQualifications.toLocaleString('pt-BR')} qualificações extras disponíveis
              </p>
            )}
          </div>
        )
      })()}

      {/* Widget: qualidade da base (lead scoring) */}
      {scoreDistribution && scoreDistribution.total > 0 && (
        <div className="bg-card border rounded-2xl p-5">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
            <div>
              <p className="text-sm font-semibold">Qualidade da sua base de leads</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Score médio: <strong className="text-foreground">{scoreDistribution.avg}/100</strong> ·
                {' '}{scoreDistribution.total.toLocaleString('pt-BR')} leads avaliados
              </p>
            </div>
            <Link to="/leads" className="text-xs font-semibold text-brand-blue hover:underline">
              Ver leads quentes →
            </Link>
          </div>
          {/* Barra de distribuição empilhada */}
          {(() => {
            const { hot, warm, cold, total } = scoreDistribution
            const pct = (n: number) => total > 0 ? (n / total) * 100 : 0
            return (
              <>
                <div className="flex h-3 rounded-full overflow-hidden bg-muted">
                  {hot > 0 && <div className="bg-emerald-500" style={{ width: `${pct(hot)}%` }} />}
                  {warm > 0 && <div className="bg-amber-500" style={{ width: `${pct(warm)}%` }} />}
                  {cold > 0 && <div className="bg-sky-500" style={{ width: `${pct(cold)}%` }} />}
                </div>
                <div className="flex flex-wrap gap-4 mt-3 text-xs">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                    🔥 Quentes: <strong>{hot.toLocaleString('pt-BR')}</strong>
                    <span className="text-muted-foreground">({Math.round(pct(hot))}%)</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                    ☀️ Mornos: <strong>{warm.toLocaleString('pt-BR')}</strong>
                    <span className="text-muted-foreground">({Math.round(pct(warm))}%)</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                    ❄️ Frios: <strong>{cold.toLocaleString('pt-BR')}</strong>
                    <span className="text-muted-foreground">({Math.round(pct(cold))}%)</span>
                  </span>
                </div>
              </>
            )
          })()}
        </div>
      )}

      {/* Widget: Fluxos PLUS — execuções das últimas 24h */}
      {isAdmin && flowRuns24h && flowRuns24h.total > 0 && (
        <div className="bg-card border rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center">
                <Lightning size={14} weight="fill" className="text-violet-600 dark:text-violet-400" />
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Fluxos PLUS</p>
                <p className="text-[11px] text-muted-foreground">Execuções nas últimas 24h</p>
              </div>
            </div>
            <Link to="/automations?tab=fluxos" className="text-xs font-semibold text-brand-blue hover:underline flex items-center gap-1">
              Ver fluxos <ArrowRight size={11} />
            </Link>
          </div>
          <div className="flex gap-6">
            <div>
              <p className="text-2xl font-bold tabular-nums">{flowRuns24h.total}</p>
              <p className="text-xs text-muted-foreground">execuções</p>
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums text-green-600 dark:text-green-400">{flowRuns24h.success}</p>
              <p className="text-xs text-muted-foreground">sucesso</p>
            </div>
            {flowRuns24h.error > 0 && (
              <div>
                <p className="text-2xl font-bold tabular-nums text-red-600 dark:text-red-400">{flowRuns24h.error}</p>
                <p className="text-xs text-muted-foreground">erro</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Widget Top 5 Favoritos (migration 039) — so renderiza se tem favoritos */}
      {topFavorites.length > 0 && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/30 flex items-center justify-center">
                <Star size={18} weight="fill" className="text-amber-500" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Seus favoritos mais quentes</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Top 5 por score · ideal pra promoções e follow-ups</p>
              </div>
            </div>
            <Link to="/leads?fav=true" className="text-xs text-brand-blue hover:underline font-semibold flex items-center gap-1">
              Ver todos <ArrowRight size={11} />
            </Link>
          </div>
          <div className="divide-y">
            {topFavorites.map(f => (
              <Link
                key={f.id}
                to={`/leads?fav=true`}
                className="flex items-center gap-3 px-5 py-3 hover:bg-muted/30 transition-colors group"
              >
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-amber-400 to-amber-600 text-white text-xs font-black flex items-center justify-center flex-shrink-0 shadow-sm">
                  {f.name.trim().charAt(0).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold truncate">{f.name}</p>
                    <Star size={11} weight="fill" className="text-amber-400 flex-shrink-0" />
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                    {f.category && <span className="truncate">{f.category}</span>}
                    {f.phone && <span className="flex items-center gap-0.5"><Phone size={9} /> {f.phone}</span>}
                    {f.email && <span className="flex items-center gap-0.5 truncate"><EnvelopeSimple size={9} /> {f.email}</span>}
                  </div>
                </div>
                {f.lead_score !== null && (
                  <div className="flex-shrink-0 text-xs font-bold tabular-nums px-2.5 py-1 rounded-lg bg-brand-cyan/10 text-brand-cyan">
                    {f.lead_score}
                  </div>
                )}
                <ArrowRight size={13} className="text-muted-foreground/40 group-hover:text-brand-blue group-hover:translate-x-0.5 transition-all flex-shrink-0" />
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Charts + Recent campaigns */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Leads por dia */}
        <div className="lg:col-span-2 bg-card border rounded-2xl overflow-hidden">
          <div className="flex items-center justify-between p-5 pb-0">
            <div>
              <h3 className="font-semibold text-sm">Leads capturados</h3>
              <p className="text-xs text-muted-foreground mt-0.5">Últimos 30 dias</p>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/50 px-2.5 py-1 rounded-full">
              <div className="w-2 h-2 rounded-full bg-brand-cyan" />
              Leads/dia
            </div>
          </div>

          <div className="p-5">
            {leadsByDay && leadsByDay.some(d => d.leads > 0) ? (
              <Suspense fallback={<div className="h-[200px] animate-pulse bg-muted/30 rounded-lg" />}>
                <LeadsAreaChart data={leadsByDay} maxLeads={maxLeads} />
              </Suspense>
            ) : (
              <div className="h-[200px] flex items-center justify-center">
                <div className="text-center">
                  <div className="w-14 h-14 rounded-2xl bg-brand-cyan/10 flex items-center justify-center mx-auto mb-3">
                    <Users size={24} className="text-brand-cyan" />
                  </div>
                  <p className="text-sm font-medium">Nenhum lead ainda</p>
                  <p className="text-xs text-muted-foreground mt-1 mb-3">Comece capturando leads pelo Google Maps</p>
                  <Link to="/leads">
                    <Button size="sm" variant="outline" className="text-xs">
                      Buscar leads
                      <ArrowRight size={12} />
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Campanhas recentes — col-3 da linha 1 */}
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="flex items-center justify-between p-5 pb-3 border-b">
            <h3 className="font-semibold text-sm">Campanhas recentes</h3>
            <Link to="/campaigns">
              <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground hover:text-foreground">
                Ver todas
                <ArrowRight size={11} />
              </Button>
            </Link>
          </div>

          <div className="divide-y">
            {campaigns && campaigns.length > 0 ? (
              campaigns.map((c) => {
                const s = campaignStatusMap[c.status]
                const rate = c.sent_count + c.failed_count > 0
                  ? Math.round((c.sent_count / (c.sent_count + c.failed_count)) * 100)
                  : null

                return (
                  <Link key={c.id} to={`/campaigns/${c.id}`}>
                    <div className="flex items-center gap-3 px-4 py-3 hover:bg-muted/30 transition-colors">
                      <div className="w-8 h-8 rounded-lg bg-brand-blue/10 flex items-center justify-center flex-shrink-0">
                        <MegaphoneSimple size={14} weight="fill" className="text-brand-blue" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{c.name}</p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium ${s.color}`}>
                            {s.label}
                          </span>
                          {rate !== null && (
                            <span className="text-[10px] text-muted-foreground">{rate}% entregues</span>
                          )}
                        </div>
                      </div>
                      <ArrowRight size={12} className="text-muted-foreground/40 flex-shrink-0" />
                    </div>
                  </Link>
                )
              })
            ) : (
              <div className="py-10 text-center px-4">
                <div className="w-12 h-12 rounded-2xl bg-brand-blue/10 flex items-center justify-center mx-auto mb-3">
                  <MegaphoneSimple size={20} className="text-brand-blue" />
                </div>
                <p className="text-sm font-medium">Nenhuma campanha</p>
                <p className="text-xs text-muted-foreground mt-1 mb-3">Crie sua primeira campanha</p>
                <Link to="/campaigns">
                  <Button size="sm" variant="outline" className="text-xs">
                    Criar campanha
                    <Plus size={12} />
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Leads por Estado — linha 2, largura total */}
        <div className="lg:col-span-3 bg-card border rounded-2xl overflow-hidden">
          <GeoCard leadsByState={leadsByState ?? []} />
        </div>
      </div>

      </> /* fim aba Resumo */}

    </div>
  )
}
