import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  UsersThree, Plus, Shield, ShieldCheck, CircleNotch, MagnifyingGlass, X, Check,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { adminCall } from '@/lib/admin'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import type { Plan } from '@/types/database'

interface ProfileRow {
  id: string
  name: string
  role: string
  org_id: string
  created_at: string
}

interface OrgLite { id: string; name: string }
interface AdminRow { user_id: string; notes: string | null; granted_at: string }

export default function AdminUsers() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [showCreate, setShowCreate] = useState(false)

  const { data: profiles = [], isLoading } = useQuery<ProfileRow[]>({
    queryKey: ['admin-profiles'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, role, org_id, created_at')
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as ProfileRow[]
    },
  })

  const { data: orgs = [] } = useQuery<OrgLite[]>({
    queryKey: ['admin-orgs-lite'],
    queryFn: async () => {
      const { data } = await supabase.from('organizations').select('id, name')
      return (data ?? []) as OrgLite[]
    },
  })

  const { data: platformAdmins = [] } = useQuery<AdminRow[]>({
    queryKey: ['platform-admins-list'],
    queryFn: async () => {
      const { data } = await supabase.from('platform_admins').select('user_id, notes, granted_at')
      return (data ?? []) as AdminRow[]
    },
  })

  const orgById = new Map(orgs.map(o => [o.id, o.name]))
  const adminSet = new Set(platformAdmins.map(a => a.user_id))

  const filtered = profiles.filter(p => {
    if (!search.trim()) return true
    const q = search.toLowerCase()
    return p.name.toLowerCase().includes(q) || (orgById.get(p.org_id) ?? '').toLowerCase().includes(q)
  })

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ['admin-profiles'] })
    qc.invalidateQueries({ queryKey: ['platform-admins-list'] })
  }

  const grantMutation = useMutation({
    mutationFn: (userId: string) => adminCall('grant_admin', { user_id: userId }),
    onSuccess: () => { toast.success('Usuário promovido a platform admin'); invalidateAll() },
    onError: (e: Error) => toast.error(e.message),
  })

  const revokeMutation = useMutation({
    mutationFn: (userId: string) => adminCall('revoke_admin', { user_id: userId }),
    onSuccess: () => { toast.success('Permissão revogada'); invalidateAll() },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="max-w-6xl space-y-5">
      {dialog}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
            <UsersThree size={20} weight="fill" className="text-purple-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Usuários</h1>
            <p className="text-sm text-muted-foreground">{profiles.length} no total · {platformAdmins.length} platform admin{platformAdmins.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <Plus size={14} /> Criar usuário + org
        </Button>
      </div>

      <div className="bg-card border rounded-2xl p-3">
        <div className="relative">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar por nome ou organização..."
            className="pl-9 h-9"
          />
        </div>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum usuário</div>
        ) : (
          <div className="divide-y">
            {filtered.map(p => {
              const isAdmin = adminSet.has(p.id)
              return (
                <div key={p.id} className="px-5 py-3 flex items-center gap-3 text-sm">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold truncate">{p.name}</p>
                      {isAdmin && (
                        <span className="inline-flex items-center gap-1 text-purple-500 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/30">
                          <ShieldCheck size={9} weight="fill" /> Platform Admin
                        </span>
                      )}
                      <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground capitalize">{p.role}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {orgById.get(p.org_id) ?? p.org_id} · desde {new Date(p.created_at).toLocaleDateString('pt-BR')}
                    </p>
                  </div>
                  {isAdmin ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => confirm({
                        title: 'Revogar acesso de platform admin?',
                        description: `${p.name} perderá acesso ao painel admin. Reversível, mas registrado na auditoria.`,
                        confirmLabel: 'Revogar',
                        variant: 'destructive',
                        onConfirm: () => revokeMutation.mutate(p.id),
                      })}
                      disabled={revokeMutation.isPending}
                    >
                      <X size={12} /> Revogar admin
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => confirm({
                        title: 'Promover a platform admin?',
                        description: `${p.name} terá acesso total ao painel admin (criar usuários, mudar planos, suspender orgs). Esta ação é registrada.`,
                        confirmLabel: 'Promover',
                        onConfirm: () => grantMutation.mutate(p.id),
                      })}
                      disabled={grantMutation.isPending}
                    >
                      <Shield size={12} /> Tornar admin
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <CreateUserModal open={showCreate} onClose={() => setShowCreate(false)} onCreated={invalidateAll} />
    </div>
  )
}

function CreateUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [userName, setUserName] = useState('')
  const [orgName, setOrgName] = useState('')
  const [plan, setPlan] = useState<Plan>('inicial')
  const [leadsLimit, setLeadsLimit] = useState('')
  const [submitting, setSubmitting] = useState(false)

  function reset() {
    setEmail(''); setPassword(''); setUserName(''); setOrgName('')
    setPlan('inicial'); setLeadsLimit('')
  }

  async function submit() {
    if (!email.trim() || !password.trim()) {
      toast.error('Email e senha obrigatórios')
      return
    }
    if (password.length < 8) {
      toast.error('Senha precisa ter ao menos 8 caracteres')
      return
    }
    setSubmitting(true)
    try {
      const payload: Record<string, unknown> = {
        email: email.trim(),
        password,
        user_name: userName.trim() || undefined,
        org_name: orgName.trim() || undefined,
        plan,
      }
      if (leadsLimit.trim()) payload.leads_limit = Number(leadsLimit)
      await adminCall('create_user_org', payload)
      toast.success('Usuário e organização criados')
      reset()
      onCreated()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Criar usuário + organização</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold">Email do usuário</label>
            <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="usuario@exemplo.com" type="email" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Senha inicial (mín. 8)</label>
            <Input value={password} onChange={e => setPassword(e.target.value)} type="password" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Nome do usuário (opcional)</label>
            <Input value={userName} onChange={e => setUserName(e.target.value)} placeholder="Deixe em branco para usar o email" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Nome da organização (opcional)</label>
            <Input value={orgName} onChange={e => setOrgName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold">Plano</label>
              <select value={plan} onChange={e => setPlan(e.target.value as Plan)} className="w-full h-9 px-3 rounded-md border bg-background text-sm">
                <option value="inicial">Inicial</option>
                <option value="pro">Pro</option>
                <option value="business">Business</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Leads limit (opcional)</label>
              <Input type="number" min={0} value={leadsLimit} onChange={e => setLeadsLimit(e.target.value)} placeholder="default do plano" />
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground bg-purple-500/5 border border-purple-500/20 rounded-lg p-2">
            ⚡ Criação bypass Stripe — usado pra testers e parceiros. A subscription fica como "active" com ID admin_grant_*.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <Check size={14} />} Criar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
