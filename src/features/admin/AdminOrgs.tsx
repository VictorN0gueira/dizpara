import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { usePlatformAdmin } from '@/shared/hooks/usePlatformAdmin'
import {
  Buildings, MagnifyingGlass, CircleNotch, Prohibit, CheckCircle, ArrowRight,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { Plan } from '@/shared/types/database'
import { PLAN_DISPLAY_NAMES } from '@/shared/lib/planFeatures'

interface AdminOrgRow {
  id: string
  name: string
  slug: string
  plan: Plan
  leads_used: number
  leads_limit: number
  suspended_at: string | null
  suspended_reason: string | null
  created_at: string
}

interface AdminSubRow {
  org_id: string
  status: string
  stripe_subscription_id: string | null
}

const planBadgeClasses: Record<Plan, string> = {
  basico:   'bg-zinc-500/10 text-zinc-600 border-zinc-500/30',
  inicial:  'bg-zinc-500/10 text-zinc-600 border-zinc-500/30',
  pro:      'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  business: 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30',
}

export default function AdminOrgs() {
  const { data: isAdmin } = usePlatformAdmin()
  const [search, setSearch] = useState('')
  const [planFilter, setPlanFilter] = useState<'all' | Plan>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all')
  const [sortBy, setSortBy] = useState<'created_desc' | 'created_asc' | 'leads_pct' | 'name_asc'>('created_desc')

  const { data: orgs = [], isLoading } = useQuery<AdminOrgRow[]>({
    queryKey: ['admin-orgs'],
    enabled: !!isAdmin,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('organizations')
        .select('id, name, slug, plan, leads_used, leads_limit, suspended_at, suspended_reason, created_at')
        .order('created_at', { ascending: false })
        .limit(500)
      if (error) throw error
      return (data ?? []) as AdminOrgRow[]
    },
  })

  const { data: subs = [] } = useQuery<AdminSubRow[]>({
    queryKey: ['admin-subs'],
    enabled: !!isAdmin,
    queryFn: async () => {
      const { data } = await supabase.from('subscriptions').select('org_id, status, stripe_subscription_id')
      return (data ?? []) as AdminSubRow[]
    },
  })

  const subByOrg = new Map(subs.map(s => [s.org_id, s]))

  const filtered = orgs.filter(o => {
    if (planFilter !== 'all' && o.plan !== planFilter) return false
    if (statusFilter === 'suspended' && !o.suspended_at) return false
    if (statusFilter === 'active' && o.suspended_at) return false
    if (search.trim() && !o.name.toLowerCase().includes(search.trim().toLowerCase()) &&
        !o.slug.toLowerCase().includes(search.trim().toLowerCase())) return false
    return true
  })

  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'created_asc') return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    if (sortBy === 'leads_pct') {
      const pa = a.leads_limit > 0 ? a.leads_used / a.leads_limit : 0
      const pb = b.leads_limit > 0 ? b.leads_used / b.leads_limit : 0
      return pb - pa
    }
    if (sortBy === 'name_asc') return a.name.localeCompare(b.name, 'pt-BR')
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  })

  return (
    <div className="max-w-7xl space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
          <Buildings size={20} weight="fill" className="text-purple-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Organizações</h1>
          <p className="text-sm text-muted-foreground">
            {filtered.length !== orgs.length
              ? `${filtered.length} de ${orgs.length} org${orgs.length !== 1 ? 's' : ''}`
              : `${orgs.length} org${orgs.length !== 1 ? 's' : ''} cadastrada${orgs.length !== 1 ? 's' : ''}`}
            {orgs.length >= 500 && (
              <span className="ml-2 text-amber-600 dark:text-amber-400 text-xs">(limite de exibição atingido — existem mais)</span>
            )}
          </p>
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-card border rounded-2xl p-3 flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[200px]">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar por nome ou slug..."
            className="pl-9 h-9"
          />
        </div>
        <CustomSelect
          value={planFilter}
          onValueChange={v => setPlanFilter(v as 'all' | Plan)}
          options={[
            { value: 'all', label: 'Todos os planos' },
            { value: 'inicial', label: 'Starter' },
            { value: 'pro', label: 'Pro' },
            { value: 'business', label: 'Business' },
          ]}
          className="h-9 w-44"
        />
        <CustomSelect
          value={statusFilter}
          onValueChange={v => setStatusFilter(v as 'all' | 'active' | 'suspended')}
          options={[
            { value: 'all', label: 'Todos os status' },
            { value: 'active', label: 'Ativas' },
            { value: 'suspended', label: 'Suspensas' },
          ]}
          className="h-9 w-40"
        />
        <CustomSelect
          value={sortBy}
          onValueChange={v => setSortBy(v as typeof sortBy)}
          options={[
            { value: 'created_desc', label: 'Mais recentes' },
            { value: 'created_asc', label: 'Mais antigas' },
            { value: 'leads_pct', label: '% Leads ↓' },
            { value: 'name_asc', label: 'Nome A→Z' },
          ]}
          className="h-9 w-40"
        />
      </div>

      {/* Tabela */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Nenhuma organização encontrada com os filtros atuais.
          </div>
        ) : (
          <div className="divide-y">
            <div className="hidden md:grid grid-cols-12 gap-3 px-5 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground bg-muted/30">
              <div className="col-span-3">Organização</div>
              <div className="col-span-2">Plano</div>
              <div className="col-span-3">Uso de leads</div>
              <div className="col-span-2">Subscription</div>
              <div className="col-span-1">Status</div>
              <div className="col-span-1 text-right">Ações</div>
            </div>
            {sorted.map(o => {
              const sub = subByOrg.get(o.id)
              const percent = o.leads_limit > 0 ? Math.min(100, Math.round((o.leads_used / o.leads_limit) * 100)) : 0
              // "Aguardando assinatura" = subscription criada pelo trigger handle_new_user
              // (status='trialing' SEM stripe_subscription_id). Mesmo conceito do
              // isAwaitingFirstSubscription no Billing — user ainda nao pagou nada.
              const isAwaitingFirstSub = sub?.status === 'trialing' && !sub?.stripe_subscription_id
              return (
                <Link
                  key={o.id}
                  to={`/admin/orgs/${o.id}`}
                  className="grid grid-cols-12 gap-3 px-5 py-3 items-center hover:bg-muted/40 transition-colors text-sm"
                >
                  <div className="col-span-12 md:col-span-3 min-w-0">
                    <p className="font-semibold truncate">{o.name}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{o.slug}</p>
                  </div>
                  <div className="col-span-6 md:col-span-2">
                    {isAwaitingFirstSub ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-amber-500/10 text-amber-600 border-amber-500/30">
                        Sem plano
                      </span>
                    ) : (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${planBadgeClasses[o.plan]}`}>
                        {PLAN_DISPLAY_NAMES[o.plan]}
                      </span>
                    )}
                  </div>
                  <div className="col-span-6 md:col-span-3">
                    {isAwaitingFirstSub ? (
                      <span className="text-[11px] text-muted-foreground italic">
                        — sem plano ativo —
                      </span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
                          <div className={`h-full ${percent > 90 ? 'bg-red-500' : percent > 70 ? 'bg-amber-500' : 'bg-brand-cyan'}`} style={{ width: `${percent}%` }} />
                        </div>
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {o.leads_used.toLocaleString('pt-BR')}/{o.leads_limit.toLocaleString('pt-BR')}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="col-span-6 md:col-span-2">
                    {isAwaitingFirstSub ? (
                      <span className="text-[11px] text-amber-600 font-medium">Aguardando assinatura</span>
                    ) : sub ? (
                      <span className="text-xs">
                        <span className="font-mono">{sub.status}</span>
                        {sub.stripe_subscription_id?.startsWith('admin_') && (
                          <span className="ml-1 text-purple-500" title="Acesso concedido por admin">⚡</span>
                        )}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </div>
                  <div className="col-span-6 md:col-span-1">
                    {o.suspended_at ? (
                      <span title={o.suspended_reason ?? ''} className="inline-flex items-center gap-1 text-red-500 text-xs font-medium">
                        <Prohibit size={12} weight="fill" /> Suspensa
                      </span>
                    ) : isAwaitingFirstSub ? (
                      <span className="inline-flex items-center gap-1 text-amber-600 text-xs font-medium">
                        <Prohibit size={12} weight="fill" /> Bloqueada
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-medium">
                        <CheckCircle size={12} weight="fill" /> Ativa
                      </span>
                    )}
                  </div>
                  <div className="col-span-12 md:col-span-1 flex justify-end">
                    <ArrowRight size={14} className="text-muted-foreground" />
                  </div>
                </Link>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
