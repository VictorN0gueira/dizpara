import { useState } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ArrowLeft, Buildings, CircleNotch, Prohibit, CheckCircle, PencilSimple,
  CreditCard, Users, Lightning, Warning,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { adminCall } from '@/lib/admin'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { Plan } from '@/types/database'

interface OrgDetail {
  id: string
  name: string
  slug: string
  plan: Plan
  leads_used: number
  leads_limit: number
  leads_cycle_start: string | null
  suspended_at: string | null
  suspended_reason: string | null
  created_at: string
}

interface SubDetail {
  org_id: string
  plan: Plan
  status: string
  stripe_subscription_id: string | null
  current_period_end: string | null
  grace_period_end: string | null
}

interface UserRow {
  id: string
  name: string
  role: string
  created_at: string
}

const PLAN_OPTIONS: Plan[] = ['inicial', 'pro', 'business']

export default function AdminOrgDetail() {
  const { id: orgId = '' } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()

  const [editPlan, setEditPlan] = useState(false)
  const [newPlan, setNewPlan] = useState<Plan>('inicial')
  const [newLimit, setNewLimit] = useState('')
  const [editLeads, setEditLeads] = useState(false)
  const [leadsLimitInput, setLeadsLimitInput] = useState('')

  const { data: org, isLoading } = useQuery<OrgDetail | null>({
    queryKey: ['admin-org', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('organizations')
        .select('id, name, slug, plan, leads_used, leads_limit, leads_cycle_start, suspended_at, suspended_reason, created_at')
        .eq('id', orgId)
        .maybeSingle()
      if (error) throw error
      return data as OrgDetail | null
    },
    enabled: !!orgId,
  })

  const { data: sub } = useQuery<SubDetail | null>({
    queryKey: ['admin-org-sub', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('subscriptions')
        .select('org_id, plan, status, stripe_subscription_id, current_period_end, grace_period_end')
        .eq('org_id', orgId)
        .maybeSingle()
      return data as SubDetail | null
    },
    enabled: !!orgId,
  })

  const { data: users = [] } = useQuery<UserRow[]>({
    queryKey: ['admin-org-users', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('profiles')
        .select('id, name, role, created_at')
        .eq('org_id', orgId)
      return (data ?? []) as UserRow[]
    },
    enabled: !!orgId,
  })

  function invalidate() {
    qc.invalidateQueries({ queryKey: ['admin-org', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-org-sub', orgId] })
    qc.invalidateQueries({ queryKey: ['admin-orgs'] })
    qc.invalidateQueries({ queryKey: ['admin-stats'] })
  }

  const planMutation = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = { org_id: orgId, plan: newPlan }
      if (newLimit.trim()) payload.leads_limit = Number(newLimit)
      return adminCall('update_org_plan', payload)
    },
    onSuccess: () => {
      toast.success('Plano atualizado')
      invalidate()
      setEditPlan(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const leadsMutation = useMutation({
    mutationFn: () => adminCall('update_org_leads', { org_id: orgId, leads_limit: Number(leadsLimitInput) }),
    onSuccess: () => {
      toast.success('Limite de leads atualizado')
      invalidate()
      setEditLeads(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const suspendMutation = useMutation({
    mutationFn: (reason: string) => adminCall('suspend_org', { org_id: orgId, reason }),
    onSuccess: () => { toast.success('Org suspensa'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  const unsuspendMutation = useMutation({
    mutationFn: () => adminCall('unsuspend_org', { org_id: orgId }),
    onSuccess: () => { toast.success('Org reativada'); invalidate() },
    onError: (e: Error) => toast.error(e.message),
  })

  if (isLoading) {
    return <div className="flex justify-center py-10"><CircleNotch size={24} className="animate-spin text-muted-foreground/50" /></div>
  }
  if (!org) {
    return (
      <div className="text-center py-10 text-sm text-muted-foreground">
        Organização não encontrada. <Link to="/admin/orgs" className="underline">Voltar</Link>
      </div>
    )
  }

  const percent = org.leads_limit > 0 ? Math.min(100, Math.round((org.leads_used / org.leads_limit) * 100)) : 0

  return (
    <div className="max-w-5xl space-y-5">
      {dialog}

      {/* Header */}
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="sm" onClick={() => navigate('/admin/orgs')} className="mt-1">
          <ArrowLeft size={14} />
        </Button>
        <div className="w-12 h-12 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center flex-shrink-0">
          <Buildings size={22} weight="fill" className="text-purple-500" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-bold">{org.name}</h1>
            {org.suspended_at ? (
              <span className="inline-flex items-center gap-1 text-red-500 text-xs font-medium px-2 py-0.5 rounded-full bg-red-500/10 border border-red-500/30">
                <Prohibit size={11} weight="fill" /> Suspensa
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30">
                <CheckCircle size={11} weight="fill" /> Ativa
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {org.slug} · criada em {new Date(org.created_at).toLocaleDateString('pt-BR')}
          </p>
        </div>
      </div>

      {/* Plano + leads */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Plano e limites</p>
          </div>
        </div>
        <div className="divide-y">
          {/* Plano */}
          <div className="px-6 py-4 flex items-center gap-4">
            <CreditCard size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Plano atual</p>
              <p className="text-xs text-muted-foreground">
                Muda também o leads_limit (a menos que você informe um valor explícito)
              </p>
            </div>
            {editPlan ? (
              <div className="flex items-center gap-2">
                <select value={newPlan} onChange={e => setNewPlan(e.target.value as Plan)} className="h-9 px-3 rounded-md border bg-background text-sm">
                  {PLAN_OPTIONS.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
                <Input
                  type="number"
                  min={0}
                  value={newLimit}
                  onChange={e => setNewLimit(e.target.value)}
                  placeholder="leads_limit (opcional)"
                  className="h-9 w-44"
                />
                <Button size="sm" onClick={() => {
                  confirm({
                    title: `Mudar plano para "${newPlan}"?`,
                    description: `O plano de ${org.name} mudará de ${org.plan} → ${newPlan}. Esta ação é registrada na auditoria.`,
                    confirmLabel: 'Confirmar mudança',
                    onConfirm: () => planMutation.mutate(),
                  })
                }} disabled={planMutation.isPending}>
                  Salvar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditPlan(false)}>Cancelar</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="capitalize font-semibold text-sm">{org.plan}</span>
                <Button size="sm" variant="outline" onClick={() => { setEditPlan(true); setNewPlan(org.plan); setNewLimit('') }}>
                  <PencilSimple size={12} /> Mudar
                </Button>
              </div>
            )}
          </div>

          {/* Leads limit */}
          <div className="px-6 py-4 flex items-center gap-4">
            <Lightning size={18} className="text-muted-foreground" />
            <div className="flex-1">
              <p className="text-sm font-semibold">Limite de leads do ciclo</p>
              <p className="text-xs text-muted-foreground">
                {org.leads_used.toLocaleString('pt-BR')} usados de {org.leads_limit.toLocaleString('pt-BR')} ({percent}%)
              </p>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden mt-2 max-w-xs">
                <div className={`h-full ${percent > 90 ? 'bg-red-500' : percent > 70 ? 'bg-amber-500' : 'bg-brand-cyan'}`} style={{ width: `${percent}%` }} />
              </div>
            </div>
            {editLeads ? (
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  value={leadsLimitInput}
                  onChange={e => setLeadsLimitInput(e.target.value)}
                  className="h-9 w-32"
                />
                <Button size="sm" onClick={() => leadsMutation.mutate()} disabled={leadsMutation.isPending || !leadsLimitInput.trim()}>
                  Salvar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditLeads(false)}>Cancelar</Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => { setEditLeads(true); setLeadsLimitInput(String(org.leads_limit)) }}>
                <PencilSimple size={12} /> Ajustar
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Subscription */}
      {sub && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Assinatura</p>
          </div>
          <div className="p-6 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <Field label="Status" value={sub.status} />
            <Field label="Plano (sub)" value={sub.plan} />
            <Field label="Stripe ID" value={sub.stripe_subscription_id ?? '—'} mono small />
            <Field label="Próximo ciclo" value={sub.current_period_end ? new Date(sub.current_period_end).toLocaleDateString('pt-BR') : '—'} />
          </div>
        </div>
      )}

      {/* Usuários */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b flex items-center gap-2">
          <Users size={14} className="text-muted-foreground" />
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Usuários ({users.length})
          </p>
        </div>
        {users.length === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground">Nenhum usuário</div>
        ) : (
          <div className="divide-y">
            {users.map(u => (
              <div key={u.id} className="px-6 py-3 flex items-center justify-between text-sm">
                <div>
                  <p className="font-medium">{u.name}</p>
                  <p className="text-[11px] text-muted-foreground">criado em {new Date(u.created_at).toLocaleDateString('pt-BR')}</p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground capitalize">{u.role}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Zona de risco */}
      <div className="bg-card border border-red-500/30 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-red-500/20 bg-red-500/5">
          <p className="text-xs font-semibold uppercase tracking-wider text-red-500 flex items-center gap-2">
            <Warning size={14} weight="fill" /> Zona de risco
          </p>
        </div>
        <div className="p-6">
          {org.suspended_at ? (
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold">Reativar organização</p>
                <p className="text-xs text-muted-foreground">
                  Suspensa em {new Date(org.suspended_at).toLocaleString('pt-BR')}
                  {org.suspended_reason && ` — Motivo: ${org.suspended_reason}`}
                </p>
              </div>
              <Button onClick={() => unsuspendMutation.mutate()} disabled={unsuspendMutation.isPending}>
                <CheckCircle size={14} /> Reativar
              </Button>
            </div>
          ) : (
            <SuspendForm onSuspend={(reason) => {
              confirm({
                title: `Suspender ${org.name}?`,
                description: 'Os usuários da org perderão acesso até reativação. Esta ação é reversível e registrada na auditoria.',
                confirmLabel: 'Suspender',
                variant: 'destructive',
                onConfirm: () => suspendMutation.mutate(reason),
              })
            }} />
          )}
        </div>
      </div>
    </div>
  )
}

function Field({ label, value, mono, small }: { label: string; value: string; mono?: boolean; small?: boolean }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold mb-1">{label}</p>
      <p className={`${mono ? 'font-mono' : ''} ${small ? 'text-xs break-all' : 'text-sm'}`}>{value}</p>
    </div>
  )
}

function SuspendForm({ onSuspend }: { onSuspend: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  return (
    <div className="flex items-end gap-3">
      <div className="flex-1">
        <p className="text-sm font-semibold mb-1">Suspender organização</p>
        <p className="text-xs text-muted-foreground mb-2">
          Bloqueia o acesso de todos os usuários da org. Reversível.
        </p>
        <Input
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="Motivo (ex: inadimplência, abuso, solicitação do cliente...)"
          className="h-9"
        />
      </div>
      <Button variant="destructive" onClick={() => onSuspend(reason.trim() || 'Suspensa por administrador')}>
        <Prohibit size={14} /> Suspender
      </Button>
    </div>
  )
}
