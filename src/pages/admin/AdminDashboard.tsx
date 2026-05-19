import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  Crown, Buildings, CurrencyDollar, Users, TrendUp, ArrowRight, CircleNotch,
  ShieldCheck, ListChecks,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { fetchMrr, formatBRL, type MrrSnapshot } from '@/lib/admin'

interface OrgStats {
  total_orgs: number
  active_orgs: number
  suspended_orgs: number
  total_leads_used: number
  total_users: number
}

interface PlatformAdminInfo {
  user_id: string
  granted_at: string
  notes: string | null
  name: string | null
}

interface RecentAuditEntry {
  id: string
  action: string
  created_at: string
  admin_id: string | null
  target_org_id: string | null
}

export default function AdminDashboard() {
  const { user: currentUser } = useAuth()
  const { data: stats, isLoading: loadingStats } = useQuery<OrgStats>({
    queryKey: ['admin-stats'],
    queryFn: async () => {
      const [orgsRes, profsRes] = await Promise.all([
        supabase.from('organizations').select('id, leads_used, suspended_at'),
        supabase.from('profiles').select('id', { count: 'exact', head: true }),
      ])
      const orgs = (orgsRes.data ?? []) as { id: string; leads_used: number; suspended_at: string | null }[]
      return {
        total_orgs: orgs.length,
        suspended_orgs: orgs.filter(o => o.suspended_at).length,
        active_orgs: orgs.filter(o => !o.suspended_at).length,
        total_leads_used: orgs.reduce((s, o) => s + (o.leads_used ?? 0), 0),
        total_users: profsRes.count ?? 0,
      }
    },
    staleTime: 60_000,
  })

  const { data: mrr, isLoading: loadingMrr, error: mrrError } = useQuery<MrrSnapshot>({
    queryKey: ['admin-mrr'],
    queryFn: fetchMrr,
    staleTime: 60_000,
    retry: 1,
  })

  const { data: platformAdmins = [] } = useQuery<PlatformAdminInfo[]>({
    queryKey: ['admin-dashboard-platform-admins'],
    queryFn: async () => {
      const { data: pa } = await supabase
        .from('platform_admins')
        .select('user_id, granted_at, notes')
        .order('granted_at', { ascending: true })
      const rows = (pa ?? []) as { user_id: string; granted_at: string; notes: string | null }[]
      if (rows.length === 0) return []
      const ids = rows.map(r => r.user_id)
      const { data: profs } = await supabase.from('profiles').select('id, name').in('id', ids)
      const nameById = new Map((profs ?? []).map((p: { id: string; name: string }) => [p.id, p.name]))
      return rows.map(r => ({ ...r, name: nameById.get(r.user_id) ?? null }))
    },
    staleTime: 60_000,
  })

  const { data: recentAudit = [] } = useQuery<RecentAuditEntry[]>({
    queryKey: ['admin-dashboard-recent-audit'],
    queryFn: async () => {
      const { data } = await supabase
        .from('admin_audit_log')
        .select('id, action, created_at, admin_id, target_org_id')
        .order('created_at', { ascending: false })
        .limit(8)
      return (data ?? []) as RecentAuditEntry[]
    },
    staleTime: 30_000,
  })

  return (
    <div className="max-w-6xl space-y-6">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
          <Crown size={22} weight="fill" className="text-purple-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Painel Admin</h1>
          <p className="text-sm text-muted-foreground">Visão geral da plataforma DizPara</p>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          icon={Buildings}
          label="Organizações"
          value={loadingStats ? '…' : stats?.total_orgs.toLocaleString('pt-BR')}
          hint={stats ? `${stats.active_orgs} ativas · ${stats.suspended_orgs} suspensas` : ''}
          color="cyan"
        />
        <KpiCard
          icon={CurrencyDollar}
          label="MRR Mensal"
          value={loadingMrr ? '…' : mrr ? formatBRL(mrr.mrr_total_cents) : '—'}
          hint={mrr ? `${mrr.active_count} subs ativas no Stripe` : 'erro ao carregar'}
          color="lime"
        />
        <KpiCard
          icon={Users}
          label="Usuários totais"
          value={loadingStats ? '…' : stats?.total_users.toLocaleString('pt-BR')}
          hint="em todas as orgs"
          color="blue"
        />
        <KpiCard
          icon={TrendUp}
          label="Leads consumidos"
          value={loadingStats ? '…' : stats?.total_leads_used.toLocaleString('pt-BR')}
          hint="ciclo atual"
          color="purple"
        />
      </div>

      {/* MRR breakdown */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">MRR por plano</p>
        </div>
        {loadingMrr ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : !mrr ? (
          <div className="py-8 px-6 text-sm">
            <p className="text-red-500 font-semibold mb-1">Erro ao carregar MRR do Stripe</p>
            <p className="text-muted-foreground font-mono text-xs break-words">
              {mrrError instanceof Error ? mrrError.message : 'Sem detalhes do erro'}
            </p>
            <p className="text-[11px] text-muted-foreground/60 mt-2">
              Verifique: STRIPE_SECRET_KEY nas secrets da Edge Function + se há subscriptions ativas no modo configurado (test/live).
            </p>
          </div>
        ) : (
          <div className="divide-y">
            {Object.entries(mrr.by_plan).sort(([a],[b]) => a.localeCompare(b)).map(([plan, info]) => (
              <div key={plan} className="px-6 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="capitalize font-semibold">{plan}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                    {info.count} {info.count === 1 ? 'sub' : 'subs'}
                  </span>
                </div>
                <span className="font-mono text-sm font-semibold">{formatBRL(info.mrr_cents)}</span>
              </div>
            ))}
            <div className="px-6 py-3 flex items-center justify-between bg-muted/30">
              <span className="text-xs text-muted-foreground">
                Trialing: {mrr.trialing_count} · Cancelados (30d): {mrr.canceled_last_30d}
              </span>
              <span className="text-xs text-muted-foreground">
                Atualizado {new Date(mrr.generated_at).toLocaleTimeString('pt-BR')}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Platform admins + recent activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck size={14} className="text-purple-500" weight="fill" />
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Platform Admins ({platformAdmins.length})
              </p>
            </div>
            <Link to="/admin/users" className="text-[11px] text-purple-500 hover:underline">Gerenciar →</Link>
          </div>
          {platformAdmins.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">Nenhum admin registrado</div>
          ) : (
            <div className="divide-y">
              {platformAdmins.map(a => {
                const isSelf = currentUser?.id === a.user_id
                return (
                  <div key={a.user_id} className="px-6 py-3 flex items-center gap-3 text-sm">
                    <div className="w-7 h-7 rounded-full bg-purple-500/10 border border-purple-500/30 flex items-center justify-center flex-shrink-0">
                      <Crown size={11} weight="fill" className="text-purple-500" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-medium truncate">{a.name ?? a.user_id.slice(0, 8)}</p>
                        {isSelf && (
                          <span className="inline-flex items-center gap-1 text-brand-blue text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-brand-blue/10 border border-brand-blue/30">
                            Você
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground truncate">
                        desde {new Date(a.granted_at).toLocaleDateString('pt-BR')}
                        {a.notes && ` · ${a.notes}`}
                      </p>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListChecks size={14} className="text-muted-foreground" />
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Últimas ações
              </p>
            </div>
            <Link to="/admin/audit" className="text-[11px] text-purple-500 hover:underline">Ver tudo →</Link>
          </div>
          {recentAudit.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">Sem registros ainda</div>
          ) : (
            <div className="divide-y">
              {recentAudit.map(r => (
                <div key={r.id} className="px-6 py-2.5 flex items-center gap-3 text-xs">
                  <span className="font-mono text-[10px] text-muted-foreground truncate">{r.action}</span>
                  <div className="flex-1" />
                  <span className="text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
                    {new Date(r.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Quick links */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <QuickLink to="/admin/orgs"  icon={Buildings}  label="Organizações"  desc="Listar, editar plano e suspender" />
        <QuickLink to="/admin/users" icon={Users}      label="Usuários"      desc="Criar conta + promover admin" />
        <QuickLink to="/admin/audit" icon={Crown}      label="Auditoria"     desc="Histórico de ações" />
      </div>
    </div>
  )
}

function KpiCard({
  icon: Icon, label, value, hint, color,
}: {
  icon: React.ElementType
  label: string
  value: string | undefined
  hint: string
  color: 'cyan' | 'lime' | 'blue' | 'purple'
}) {
  const colorMap = {
    cyan: 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30',
    lime: 'bg-brand-lime/10 text-brand-lime border-brand-lime/40',
    blue: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
    purple: 'bg-purple-500/10 text-purple-500 border-purple-500/30',
  }
  return (
    <div className="bg-card border rounded-2xl p-5 space-y-3">
      <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${colorMap[color]}`}>
        <Icon size={18} weight="fill" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground font-medium">{label}</p>
        <p className="text-2xl font-bold tracking-tight tabular-nums">{value ?? '—'}</p>
        {hint && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{hint}</p>}
      </div>
    </div>
  )
}

function QuickLink({ to, icon: Icon, label, desc }: { to: string; icon: React.ElementType; label: string; desc: string }) {
  return (
    <Link to={to} className="bg-card border rounded-2xl p-5 hover:border-purple-500/40 hover:bg-purple-500/5 transition-colors group flex items-start gap-3">
      <div className="w-9 h-9 rounded-xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center flex-shrink-0">
        <Icon size={16} weight="fill" className="text-purple-500" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-sm">{label}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
      </div>
      <ArrowRight size={14} className="text-muted-foreground group-hover:text-purple-500 transition-colors flex-shrink-0 mt-1" />
    </Link>
  )
}
