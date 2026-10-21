import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Pulse, Clock, WhatsappLogo, Bug, EnvelopeSimple, HardDrives, CircleNotch, Warning, CheckCircle, XCircle, MagnifyingGlass, PaperPlaneTilt, CurrencyDollar, Receipt, ShieldCheck, Plugs } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { CronHealthTable } from '@/features/admin/components/CronHealthTable'
import { WhatsAppHealthGrid } from '@/features/admin/components/WhatsAppHealthGrid'
import { ErrorFeed } from '@/features/admin/components/ErrorFeed'
import { PlacesApiUsagePanel } from '@/features/admin/components/PlacesApiUsagePanel'
import { CampaignPipelineHealthPanel } from '@/features/admin/components/CampaignPipelineHealthPanel'
import { AiUsagePanel } from '@/features/admin/components/AiUsagePanel'
import { WhatsAppOfficialCostPanel } from '@/features/admin/components/WhatsAppOfficialCostPanel'
import { TransactionalSendHealthSection } from '@/features/admin/components/TransactionalSendHealthSection'

const REFETCH_INTERVAL_MS = 30_000
// Cron de backup roda 1x/dia — 26h de folga (2h de tolerância) antes de
// avisar que ele pode ter parado, mesmo que o último registro ainda diga
// status='success' (o problema aqui é o cron não ter rodado de novo).
const BACKUP_STALE_HOURS = 26

// Contrato exato de admin_email_health() (migration 431).
interface EmailHealth {
  sent_24h: number
  failed_24h: number
  sent_7d: number
  failed_7d: number
}

// Contrato exato de admin_whatsapp_campaign_health() (migration 509).
interface WhatsappCampaignHealth {
  sent_24h: number
  failed_24h: number
  sent_7d: number
  failed_7d: number
}

// Contrato exato de admin_waba_health() (migration 540).
interface WabaHealthRow {
  org_id: string
  org_name: string
  instance_id: string
  instance_name: string
  quality_rating: string | null
  messaging_limit_tier: string | null
  billing_status: string
  billing_checked_at: string | null
  risk_rank: number
}

// Contrato exato de admin_system_stats() (migration 431).
interface SystemStats {
  db_size_pretty: string
  last_backup_at: string | null
  last_backup_status: string | null
  last_backup_size_bytes: number | null
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unitIndex = -1
  do {
    value /= 1024
    unitIndex++
  } while (value >= 1024 && unitIndex < units.length - 1)
  return `${value.toFixed(1)} ${units[unitIndex]}`
}

function successRate(sent: number, failed: number): string {
  const total = sent + failed
  if (total === 0) return '—'
  return `${((sent / total) * 100).toFixed(1)}%`
}

// Cada seção é um card isolado com sua própria RPC — se uma falhar, só ela
// mostra o estado de erro (Step 7 do plano); as outras continuam vivas.
function SectionCard({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="bg-card border rounded-2xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="font-bold text-sm">{title}</h2>
      </div>
      {children}
    </div>
  )
}

function EmailHealthSection() {
  const { data, isLoading, isError } = useQuery<EmailHealth | null>({
    queryKey: ['admin-email-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_email_health' as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return (row ?? null) as EmailHealth | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar a saúde de e-mail.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="rounded-xl border p-3">
        <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimas 24h</p>
        <p className="text-xl font-bold">{successRate(data.sent_24h, data.failed_24h)}</p>
        <p className="text-xs text-muted-foreground">{data.sent_24h} enviados · {data.failed_24h} falharam</p>
      </div>
      <div className="rounded-xl border p-3">
        <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimos 7 dias</p>
        <p className="text-xl font-bold">{successRate(data.sent_7d, data.failed_7d)}</p>
        <p className="text-xs text-muted-foreground">{data.sent_7d} enviados · {data.failed_7d} falharam</p>
      </div>
    </div>
  )
}

function WhatsappCampaignHealthSection() {
  const { data, isLoading, isError } = useQuery<WhatsappCampaignHealth | null>({
    queryKey: ['admin-whatsapp-campaign-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_whatsapp_campaign_health' as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return (row ?? null) as WhatsappCampaignHealth | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar a saúde de campanha WhatsApp.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="rounded-xl border p-3">
        <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimas 24h</p>
        <p className="text-xl font-bold">{successRate(data.sent_24h, data.failed_24h)}</p>
        <p className="text-xs text-muted-foreground">{data.sent_24h} enviados · {data.failed_24h} falharam</p>
      </div>
      <div className="rounded-xl border p-3">
        <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Últimos 7 dias</p>
        <p className="text-xl font-bold">{successRate(data.sent_7d, data.failed_7d)}</p>
        <p className="text-xs text-muted-foreground">{data.sent_7d} enviados · {data.failed_7d} falharam</p>
      </div>
    </div>
  )
}

// Saúde cross-org das WABAs (blindagem da conta Tech Provider — ver
// docs/superpowers/plans/2026-09-30-whatsapp-meta-pricing-oct2026.md,
// Task C1b). Prioriza risco (quality_rating RED/billing bloqueado primeiro)
// via `risk_rank`, já ordenado pela própria RPC (migration 540).
function WabaHealthSection() {
  const { data, isLoading, isError } = useQuery<WabaHealthRow[]>({
    queryKey: ['admin-waba-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_waba_health' as never)
      if (error) throw error
      return (data ?? []) as WabaHealthRow[]
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar a saúde das WABAs.
      </div>
    )
  }
  if (data.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhuma WABA conectada.</p>
  }

  return (
    <div className="divide-y border rounded-2xl overflow-hidden bg-card">
      {data.map(row => (
        <Link
          key={row.instance_id}
          to={`/admin/orgs/${row.org_id}`}
          className="px-4 py-3 flex items-center gap-3 hover:bg-muted/30 transition-colors"
        >
          <span
            className={`h-2 w-2 rounded-full flex-shrink-0 ${row.risk_rank === 0 ? 'bg-red-500' : row.risk_rank === 1 ? 'bg-amber-500' : 'bg-muted-foreground/30'}`}
            role="img"
            aria-label={row.risk_rank === 0 ? 'Risco alto' : row.risk_rank === 1 ? 'Risco médio' : 'Sem risco aparente'}
            title={row.risk_rank === 0 ? 'Risco alto' : row.risk_rank === 1 ? 'Risco médio' : 'Sem risco aparente'}
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{row.org_name} — {row.instance_name}</p>
            <p className="text-xs text-muted-foreground">
              qualidade: {row.quality_rating ?? 'desconhecida'} · tier: {row.messaging_limit_tier ?? 'desconhecido'} · pagamento: {row.billing_status}
            </p>
          </div>
        </Link>
      ))}
    </div>
  )
}

// Contrato exato de admin_integrations_overview() (migration 623, Fase 10 do plano mestre
// do servidor MCP). Painel nunca mostrou tokens de API nem webhooks antes desta fase.
interface IntegrationsOverview {
  api_tokens_active: number
  api_tokens_revoked: number
  mcp_connections_active: number
  mcp_connections_revoked: number
  webhook_endpoints_active: number
  webhook_endpoints_paused: number
  webhook_endpoints_disabled: number
  webhook_backlog: number
  webhook_failed_24h: number
  orgs_with_mcp_enabled: number
}

function IntegrationsSection() {
  const { data, isLoading, isError } = useQuery<IntegrationsOverview | null>({
    queryKey: ['admin-integrations-overview'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_integrations_overview' as never)
      if (error) throw error
      return (data ?? null) as IntegrationsOverview | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar as integrações.
      </div>
    )
  }

  const hasBacklogOrFailures = data.webhook_backlog > 0 || data.webhook_failed_24h > 0

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Tokens de API</p>
          <p className="text-xl font-bold">{data.api_tokens_active}</p>
          <p className="text-xs text-muted-foreground">{data.api_tokens_revoked} revogados</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Conexões MCP</p>
          <p className="text-xl font-bold">{data.mcp_connections_active}</p>
          <p className="text-xs text-muted-foreground">{data.mcp_connections_revoked} revogadas · {data.orgs_with_mcp_enabled} {data.orgs_with_mcp_enabled === 1 ? 'org habilitada' : 'orgs habilitadas'}</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Webhooks</p>
          <p className="text-xl font-bold">{data.webhook_endpoints_active}</p>
          <p className="text-xs text-muted-foreground">{data.webhook_endpoints_paused} pausados · {data.webhook_endpoints_disabled} desativados</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Entregas de webhook</p>
          <p className="text-xl font-bold">{data.webhook_backlog}</p>
          <p className="text-xs text-muted-foreground">na fila · {data.webhook_failed_24h} esgotadas (24h)</p>
        </div>
      </div>
      {hasBacklogOrFailures && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          <Warning size={14} className="flex-shrink-0" />
          Há entregas de webhook na fila ou esgotadas nas últimas 24h — veja a organização afetada em Organizações.
        </div>
      )}
    </div>
  )
}

function BackupSection() {
  const { data, isLoading, isError } = useQuery<SystemStats | null>({
    queryKey: ['admin-system-stats'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_system_stats' as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return (row ?? null) as SystemStats | null
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  if (isLoading) {
    return <div className="py-6 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (isError || !data) {
    return (
      <div className="py-6 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={18} className="text-amber-500" />
        Não foi possível carregar dados de banco/backup.
      </div>
    )
  }

  const backupAgeHours = data.last_backup_at
    ? (Date.now() - new Date(data.last_backup_at).getTime()) / 3_600_000
    : null
  const isFailed = data.last_backup_status === 'failed'
  const isStale = backupAgeHours !== null && backupAgeHours > BACKUP_STALE_HOURS

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Tamanho do banco</p>
          <p className="text-xl font-bold">{data.db_size_pretty}</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-[11px] text-muted-foreground uppercase tracking-wide">Último backup</p>
          <p className="text-sm font-semibold flex items-center gap-1.5">
            {isFailed ? (
              <XCircle size={14} weight="fill" className="text-red-500 flex-shrink-0" />
            ) : (
              <CheckCircle size={14} weight="fill" className="text-green-500 flex-shrink-0" />
            )}
            {data.last_backup_at ? new Date(data.last_backup_at).toLocaleString('pt-BR') : 'Nenhum backup registrado'}
          </p>
          {data.last_backup_size_bytes != null && (
            <p className="text-xs text-muted-foreground">{formatBytes(data.last_backup_size_bytes)}</p>
          )}
        </div>
      </div>
      {isStale && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          <Warning size={14} className="flex-shrink-0" />
          Último backup há mais de {BACKUP_STALE_HOURS}h — o cron de backup pode não estar rodando, mesmo com status de sucesso.
        </div>
      )}
    </div>
  )
}

export default function AdminSystem() {
  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
          <Pulse size={20} weight="fill" className="text-purple-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Sistema</h1>
          <p className="text-sm text-muted-foreground">Saúde operacional ao vivo — crons, WhatsApp, erros, e-mail e backup</p>
        </div>
      </div>

      <SectionCard icon={<Clock size={16} className="text-blue-500" />} title="Crons">
        <CronHealthTable />
      </SectionCard>

      <SectionCard icon={<WhatsappLogo size={16} weight="fill" className="text-green-500" />} title="WhatsApp">
        <div className="space-y-4">
          <WhatsAppHealthGrid />
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Campanha</p>
            <WhatsappCampaignHealthSection />
          </div>
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Automação (Gatilhos/Fluxos)</p>
            <TransactionalSendHealthSection channel="whatsapp" />
          </div>
        </div>
      </SectionCard>

      <SectionCard icon={<Bug size={16} className="text-red-500" />} title="Erros (ao vivo)">
        <ErrorFeed />
      </SectionCard>

      <SectionCard icon={<MagnifyingGlass size={16} className="text-amber-500" />} title="Uso da Places API">
        <PlacesApiUsagePanel />
      </SectionCard>

      <SectionCard icon={<PaperPlaneTilt size={16} className="text-indigo-500" />} title="Pipeline de Campanhas">
        <CampaignPipelineHealthPanel />
      </SectionCard>

      <SectionCard icon={<CurrencyDollar size={16} className="text-fuchsia-500" />} title="Custo de IA">
        <AiUsagePanel />
      </SectionCard>

      <SectionCard icon={<Receipt size={16} className="text-teal-500" />} title="Custo WhatsApp Oficial">
        <WhatsAppOfficialCostPanel />
      </SectionCard>

      <SectionCard icon={<ShieldCheck size={16} className="text-emerald-500" />} title="Saúde das WABAs (Tech Provider)">
        <WabaHealthSection />
      </SectionCard>

      <SectionCard icon={<Plugs size={16} className="text-sky-500" />} title="Integrações (API, Webhooks, MCP)">
        <IntegrationsSection />
      </SectionCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SectionCard icon={<EnvelopeSimple size={16} className="text-cyan-500" />} title="E-mail">
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Campanha</p>
              <EmailHealthSection />
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Transacional</p>
              <TransactionalSendHealthSection channel="email" />
            </div>
          </div>
        </SectionCard>
        <SectionCard icon={<HardDrives size={16} className="text-violet-500" />} title="Banco / Backup">
          <BackupSection />
        </SectionCard>
      </div>
    </div>
  )
}
