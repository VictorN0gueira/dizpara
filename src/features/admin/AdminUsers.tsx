import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  UsersThree, Plus, Shield, ShieldCheck, CircleNotch, MagnifyingGlass, X, Check,
  PencilSimple, Key, Trash, Warning, Eye, EyeSlash,
} from '@phosphor-icons/react'
import { useAuth } from '@/app/providers/AuthContext'
import { supabase } from '@/shared/lib/supabase'
import { adminCall, adminRead } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { Plan } from '@/shared/types/database'

interface ProfileRow {
  id: string
  name: string
  role: string
  org_id: string
  created_at: string
}

// Achado da auditoria 2026-10-02: mesmo mapa já existia em AdminOrgDetail.tsx
// (não exportado de lá) -- esta tela mostrava o enum em inglês cru.
const ROLE_LABELS: Record<string, string> = { owner: 'Dono', admin: 'Admin', member: 'Vendedor' }

interface OrgLite { id: string; name: string }
interface AdminRow { user_id: string; notes: string | null; granted_at: string }

export default function AdminUsers() {
  const qc = useQueryClient()
  const { user: currentUser } = useAuth()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [editingUser, setEditingUser] = useState<ProfileRow | null>(null)

  const { data: profiles = [], isLoading: loadingProfiles } = useQuery<ProfileRow[]>({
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

  const { data: platformAdmins = [], isLoading: loadingAdmins } = useQuery<AdminRow[]>({
    queryKey: ['platform-admins-list'],
    queryFn: async () => {
      const { data } = await supabase.from('platform_admins').select('user_id, notes, granted_at')
      return (data ?? []) as AdminRow[]
    },
  })

  // Bug fix: bloqueia render da lista até platform_admins terminar de carregar.
  // Antes, profiles carregava primeiro e adminSet ficava vazio → mostrava
  // "Tornar admin" pra todos, inclusive quem JÁ era admin. Clicar disparava
  // 409 "Usuário já é platform admin" do backend.
  const isLoading = loadingProfiles || loadingAdmins

  const { data: allUsersWithEmail = [] } = useQuery<{ id: string; email: string | null }[]>({
    queryKey: ['admin-all-users-email'],
    queryFn: async () => {
      const result = await adminRead<{ data: { id: string; email: string | null }[] }>('list_all_users_with_email')
      return result.data ?? []
    },
    staleTime: 120_000,
  })
  const emailById = new Map(allUsersWithEmail.map(u => [u.id, u.email]))

  const orgById = new Map(orgs.map(o => [o.id, o.name]))
  const adminSet = new Set(platformAdmins.map(a => a.user_id))
  const adminMeta = new Map(platformAdmins.map(a => [a.user_id, a]))

  const filtered = profiles.filter(p => {
    if (!search.trim()) return true
    const q = search.toLowerCase()
    const email = emailById.get(p.id) ?? ''
    return (
      p.name.toLowerCase().includes(q) ||
      (orgById.get(p.org_id) ?? '').toLowerCase().includes(q) ||
      email.toLowerCase().includes(q)
    )
  })

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ['admin-profiles'] })
    qc.invalidateQueries({ queryKey: ['admin-orgs-lite'] })
    qc.invalidateQueries({ queryKey: ['platform-admins-list'] })
    qc.invalidateQueries({ queryKey: ['all-platform-admin-profiles'] })
    qc.invalidateQueries({ queryKey: ['admin-dashboard-platform-admins'] })
    qc.invalidateQueries({ queryKey: ['admin-dashboard-recent-audit'] })
    qc.invalidateQueries({ queryKey: ['admin-audit'] })
    qc.invalidateQueries({ queryKey: ['admin-stats'] })
    qc.invalidateQueries({ queryKey: ['admin-all-users-email'] })
  }

  const grantMutation = useMutation({
    mutationFn: (userId: string) => adminCall('grant_admin', { user_id: userId }),
    onSuccess: (_data, userId) => {
      toast.success('Usuário promovido a platform admin')
      // Atualiza cache imediatamente — evita UI ficar stale esperando refetch
      qc.setQueryData<AdminRow[]>(['platform-admins-list'], (old = []) => {
        if (old.some(a => a.user_id === userId)) return old
        return [...old, { user_id: userId, notes: null, granted_at: new Date().toISOString() }]
      })
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const revokeMutation = useMutation({
    mutationFn: (userId: string) => adminCall('revoke_admin', { user_id: userId }),
    onSuccess: (_data, userId) => {
      toast.success('Permissão revogada')
      // Atualiza cache imediatamente — evita UI ficar stale esperando refetch
      qc.setQueryData<AdminRow[]>(['platform-admins-list'], (old = []) =>
        (old ?? []).filter(a => a.user_id !== userId)
      )
      invalidateAll()
    },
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
            placeholder="Buscar por nome, email ou organização..."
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
              const isSelf = currentUser?.id === p.id
              const adminInfo = adminMeta.get(p.id)
              return (
                <div key={p.id} className="px-5 py-3 flex items-center gap-3 text-sm">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold truncate">{p.name}</p>
                      {isSelf && (
                        <span className="inline-flex items-center gap-1 text-brand-blue text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-brand-blue/10 border border-brand-blue/30">
                          Você
                        </span>
                      )}
                      {isAdmin && (
                        <span
                          className="inline-flex items-center gap-1 text-purple-500 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/30"
                          title={adminInfo?.granted_at ? `Admin desde ${new Date(adminInfo.granted_at).toLocaleDateString('pt-BR')}${adminInfo.notes ? ` · ${adminInfo.notes}` : ''}` : 'Platform admin'}
                        >
                          <ShieldCheck size={9} weight="fill" /> Platform Admin
                        </span>
                      )}
                      <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{ROLE_LABELS[p.role] ?? p.role}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">
                      <Link
                        to={`/admin/orgs/${p.org_id}`}
                        onClick={e => e.stopPropagation()}
                        className="hover:text-brand-blue hover:underline"
                      >
                        {orgById.get(p.org_id) ?? p.org_id.slice(0, 8)}
                      </Link>
                      {emailById.get(p.id) && (
                        <span className="font-mono ml-1 text-[10px]">· {emailById.get(p.id)}</span>
                      )}
                      {' · '}desde {new Date(p.created_at).toLocaleDateString('pt-BR')}
                      {isAdmin && adminInfo?.granted_at && (
                        <span className="text-purple-500/80"> · admin desde {new Date(adminInfo.granted_at).toLocaleDateString('pt-BR')}</span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditingUser(p)} title="Editar usuário">
                      <PencilSimple size={12} />
                    </Button>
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
                        disabled={revokeMutation.isPending || isSelf}
                        title={isSelf ? 'Você não pode revogar seu próprio acesso admin' : 'Revogar acesso admin'}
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
                </div>
              )
            })}
          </div>
        )}
      </div>

      <UserEditModal
        user={editingUser}
        orgName={editingUser ? orgById.get(editingUser.org_id) ?? '' : ''}
        currentUserId={currentUser?.id ?? null}
        isTargetPlatformAdmin={editingUser ? adminSet.has(editingUser.id) : false}
        adminInfo={editingUser ? adminMeta.get(editingUser.id) ?? null : null}
        onClose={() => setEditingUser(null)}
        onDone={invalidateAll}
        onGrantAdmin={(id) => grantMutation.mutate(id)}
        onRevokeAdmin={(id) => revokeMutation.mutate(id)}
        grantPending={grantMutation.isPending}
        revokePending={revokeMutation.isPending}
      />

      <CreateUserModal open={showCreate} onClose={() => setShowCreate(false)} onCreated={invalidateAll} />
    </div>
  )
}

// Email regex coerente com o validador da Edge Function (admin-auth.ts isValidEmail)
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

function CreateUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [userName, setUserName] = useState('')
  const [orgName, setOrgName] = useState('')
  const [plan, setPlan] = useState<Plan>('inicial')
  const [leadsLimit, setLeadsLimit] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  function reset() {
    setEmail(''); setPassword(''); setUserName(''); setOrgName('')
    setPlan('inicial'); setLeadsLimit(''); setShowPwd(false)
  }

  function genStrongPassword() {
    // 16 chars: alfanumérico + símbolos seguros. Usa crypto pra entropia real.
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*'
    const arr = new Uint32Array(16)
    crypto.getRandomValues(arr)
    let out = ''
    for (let i = 0; i < arr.length; i++) out += alphabet[arr[i] % alphabet.length]
    setPassword(out)
    setShowPwd(true)
  }

  async function submit() {
    const emailTrim = email.trim().toLowerCase()
    if (!EMAIL_RE.test(emailTrim)) {
      toast.error('Email inválido')
      return
    }
    if (password.length < 8 || password.length > 128) {
      toast.error('Senha deve ter entre 8 e 128 caracteres')
      return
    }
    if (userName.trim().length > 80 || orgName.trim().length > 80) {
      toast.error('Nome muito longo (máx 80 chars)')
      return
    }
    if (leadsLimit.trim()) {
      const n = Number(leadsLimit)
      if (!Number.isFinite(n) || n < 0 || n > 10_000_000) {
        toast.error('Leads limit inválido (0 a 10.000.000)')
        return
      }
    }
    setSubmitting(true)
    try {
      const payload: Record<string, unknown> = {
        email: emailTrim,
        password,
        user_name: userName.trim() || undefined,
        org_name: orgName.trim() || undefined,
        plan,
      }
      if (leadsLimit.trim()) payload.leads_limit = Number(leadsLimit)
      await adminCall('create_user_org', payload)
      toast.success(`Usuário criado: ${emailTrim}`)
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
            <Input
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="usuario@exemplo.com"
              type="email"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Senha inicial (mín. 8)</label>
            <div className="flex gap-1">
              <Input
                value={password}
                onChange={e => setPassword(e.target.value)}
                type={showPwd ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                className="flex-1 font-mono"
              />
              <Button type="button" size="sm" variant="ghost" onClick={() => setShowPwd(v => !v)} title={showPwd ? 'Ocultar' : 'Mostrar'}>
                {showPwd ? <EyeSlash size={12} /> : <Eye size={12} />}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={genStrongPassword} title="Gerar senha forte">
                <Key size={12} />
              </Button>
            </div>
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
              <CustomSelect
                value={plan}
                onValueChange={v => setPlan(v as Plan)}
                options={[
                  { value: 'inicial', label: 'Starter' },
                  { value: 'pro', label: 'Pro' },
                  { value: 'business', label: 'Business' },
                ]}
                className="h-9"
              />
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

function UserEditModal({
  user, orgName, currentUserId, isTargetPlatformAdmin, adminInfo, onClose, onDone,
  onGrantAdmin, onRevokeAdmin, grantPending, revokePending,
}: {
  user: ProfileRow | null
  orgName: string
  currentUserId: string | null
  isTargetPlatformAdmin: boolean
  adminInfo: AdminRow | null
  onClose: () => void
  onDone: () => void
  onGrantAdmin: (id: string) => void
  onRevokeAdmin: (id: string) => void
  grantPending: boolean
  revokePending: boolean
}) {
  const qc = useQueryClient()
  const { confirm, dialog: adminDialog } = useAlertDialog()
  const [name, setName] = useState('')
  const [role, setRole] = useState('member')
  const [newPassword, setNewPassword] = useState('')
  const [resetReason, setResetReason] = useState('')
  const [showPasswordSection, setShowPasswordSection] = useState(false)
  const [showDeleteSection, setShowDeleteSection] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deleteReason, setDeleteReason] = useState('')
  const [showPasswordPreview, setShowPasswordPreview] = useState(false)

  // Sincroniza form quando um usuário diferente é aberto
  useEffect(() => {
    if (user) {
      setName(user.name)
      setRole(user.role)
      setNewPassword('')
      setResetReason('')
      setShowPasswordSection(false)
      setShowDeleteSection(false)
      setDeleteConfirmText('')
      setShowPasswordPreview(false)
    }
  }, [user?.id])

  function invalidateAudit() {
    qc.invalidateQueries({ queryKey: ['admin-audit'] })
  }

  const profileMutation = useMutation({
    mutationFn: () => adminCall('update_user_profile', {
      user_id: user!.id, name: name.trim(), role,
    }),
    onSuccess: () => { toast.success('Perfil atualizado'); invalidateAudit(); onDone(); onClose() },
    onError: (e: Error) => toast.error(e.message),
  })

  const passwordMutation = useMutation({
    mutationFn: () => {
      if (resetReason.trim().length < 5) throw new Error('Motivo obrigatório (mín. 5 caracteres)')
      return adminCall('reset_user_password', {
        user_id: user!.id, new_password: newPassword, reason: resetReason.trim(),
      })
    },
    onSuccess: () => {
      toast.success('Senha redefinida — comunique ao usuário')
      setNewPassword('')
      setResetReason('')
      setShowPasswordSection(false)
      invalidateAudit()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (deleteReason.trim().length < 5) throw new Error('Motivo obrigatório (mín. 5 caracteres)')
      return adminCall('delete_user', { user_id: user!.id, reason: deleteReason.trim() })
    },
    onSuccess: () => { toast.success('Usuário excluído'); setDeleteReason(''); invalidateAudit(); onDone(); onClose() },
    onError: (e: Error) => toast.error(e.message),
  })

  if (!user) return null
  const isSelf = currentUserId === user.id
  // Bloqueio cross-admin (alinhado com a Edge Function): edit/password/delete
  // só liberados se target NÃO é platform admin OU é o próprio usuário logado.
  const isLocked = isTargetPlatformAdmin && !isSelf
  const canDelete = !isSelf && !isLocked

  return (
    <Dialog open={!!user} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        {adminDialog}
        <DialogHeader>
          <DialogTitle>Editar usuário</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="bg-muted/40 rounded-lg p-3 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="font-semibold">{user.name}</p>
              {isTargetPlatformAdmin && (
                <span className="inline-flex items-center gap-1 text-purple-500 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/30">
                  <ShieldCheck size={9} weight="fill" /> Platform Admin
                </span>
              )}
            </div>
            <p className="text-muted-foreground">{orgName || 'org desconhecida'}</p>
            {isSelf && (
              <p className="mt-1 text-amber-600 font-medium flex items-center gap-1">
                <Warning size={11} weight="fill" /> Este é você mesmo
              </p>
            )}
          </div>

          {/* Platform admin controls (acesso à plataforma DizPara, não a role na org) */}
          <div className="space-y-2 pt-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Acesso ao painel admin
            </p>
            {isTargetPlatformAdmin ? (
              <div className="bg-purple-500/5 border border-purple-500/30 rounded-lg p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <ShieldCheck size={14} weight="fill" className="text-purple-500 flex-shrink-0 mt-0.5" />
                  <div className="flex-1 text-xs">
                    <p className="font-semibold text-purple-500">Já é platform admin</p>
                    <p className="text-muted-foreground">
                      Pode criar usuários, mudar planos, suspender orgs.
                      {adminInfo?.granted_at && ` Desde ${new Date(adminInfo.granted_at).toLocaleDateString('pt-BR')}.`}
                      {adminInfo?.notes && ` Nota: ${adminInfo.notes}`}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => confirm({
                    title: 'Revogar acesso de platform admin?',
                    description: `${user.name} perderá acesso ao painel admin. Reversível, mas registrado na auditoria.`,
                    confirmLabel: 'Revogar',
                    variant: 'destructive',
                    onConfirm: () => onRevokeAdmin(user.id),
                  })}
                  disabled={revokePending || isSelf}
                  title={isSelf ? 'Você não pode revogar seu próprio acesso admin. Peça a outro admin.' : undefined}
                  className="w-full"
                >
                  {revokePending ? <CircleNotch size={12} className="animate-spin" /> : <X size={12} />}
                  Revogar acesso admin
                </Button>
                {isSelf && (
                  <p className="text-[11px] text-amber-600 flex items-center gap-1">
                    <Warning size={10} weight="fill" /> Você não pode revogar seu próprio acesso. Peça a outro admin.
                  </p>
                )}
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => confirm({
                  title: 'Promover a platform admin?',
                  description: `${user.name} terá acesso total ao painel admin (criar usuários, mudar planos, suspender orgs). Esta ação é registrada.`,
                  confirmLabel: 'Promover',
                  onConfirm: () => onGrantAdmin(user.id),
                })}
                disabled={grantPending}
                className="w-full"
              >
                {grantPending ? <CircleNotch size={12} className="animate-spin" /> : <Shield size={12} />}
                Tornar platform admin
              </Button>
            )}
          </div>

          {isLocked && (
            <div className="bg-amber-500/5 border border-amber-500/30 rounded-lg p-3 text-xs space-y-1">
              <p className="font-semibold text-amber-600 flex items-center gap-1">
                <Warning size={11} weight="fill" /> Perfil bloqueado
              </p>
              <p className="text-muted-foreground">
                Edição/senha/exclusão bloqueadas porque este usuário é platform admin. Revogue o acesso admin primeiro pra mexer no perfil dele.
              </p>
            </div>
          )}

          {/* Perfil */}
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Perfil</p>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Nome</label>
              <Input value={name} onChange={e => setName(e.target.value)} disabled={isLocked} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Role na org</label>
              <CustomSelect
                value={role}
                onValueChange={setRole}
                disabled={isLocked}
                options={[
                  { value: 'owner', label: ROLE_LABELS.owner },
                  { value: 'admin', label: ROLE_LABELS.admin },
                  { value: 'member', label: ROLE_LABELS.member },
                ]}
                className="h-9"
              />
            </div>
            <Button
              size="sm"
              onClick={() => profileMutation.mutate()}
              disabled={isLocked || profileMutation.isPending || (!name.trim() || (name.trim() === user.name && role === user.role))}
            >
              {profileMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <Check size={12} />}
              Salvar perfil
            </Button>
          </div>

          {/* Senha */}
          <div className="space-y-2 pt-3 border-t">
            {!showPasswordSection ? (
              <Button size="sm" variant="outline" onClick={() => setShowPasswordSection(true)} disabled={isLocked}>
                <Key size={12} /> Redefinir senha
              </Button>
            ) : (
              <div className="space-y-2">
                <label className="text-xs font-semibold flex items-center gap-1">
                  <Key size={11} /> Nova senha (mín. 8 chars)
                </label>
                <div className="flex gap-1">
                  <Input
                    type={showPasswordPreview ? 'text' : 'password'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    placeholder="Comunique ao usuário depois — não fica salva"
                    autoFocus
                    autoComplete="new-password"
                    spellCheck={false}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowPasswordPreview(v => !v)}
                    title={showPasswordPreview ? 'Ocultar' : 'Mostrar'}
                  >
                    {showPasswordPreview ? <EyeSlash size={12} /> : <Eye size={12} />}
                  </Button>
                </div>
                <label className="text-xs font-semibold">Motivo da redefinição (mín. 5 caracteres)</label>
                <Input
                  value={resetReason}
                  onChange={e => setResetReason(e.target.value)}
                  placeholder="Ex: usuário perdeu acesso, pediu suporte por e-mail"
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => passwordMutation.mutate()} disabled={passwordMutation.isPending || newPassword.length < 8 || resetReason.trim().length < 5}>
                    {passwordMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <Check size={12} />} Aplicar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { setShowPasswordSection(false); setNewPassword(''); setResetReason('') }}>
                    Cancelar
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Delete */}
          {canDelete && (
            <div className="space-y-2 pt-3 border-t border-red-500/20">
              {!showDeleteSection ? (
                <Button size="sm" variant="destructive" onClick={() => setShowDeleteSection(true)}>
                  <Trash size={12} /> Excluir usuário
                </Button>
              ) : (
                <div className="space-y-2 bg-red-500/5 border border-red-500/30 rounded-lg p-3">
                  <p className="text-xs font-semibold text-red-500 flex items-center gap-1">
                    <Warning size={12} weight="fill" /> Excluir &quot;{user.name}&quot;?
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    O usuário não conseguirá mais logar. Se for o único da org, use &quot;Excluir org&quot; em vez disso.
                  </p>
                  <label className="text-[11px] font-semibold block">Motivo (obrigatório, mín. 5 caracteres):</label>
                  <Input
                    value={deleteReason}
                    onChange={e => setDeleteReason(e.target.value)}
                    placeholder="Motivo da exclusão"
                  />
                  <label className="text-[11px] font-semibold block">
                    Digite <span className="font-mono bg-muted px-1 rounded">EXCLUIR</span> pra confirmar:
                  </label>
                  <Input
                    value={deleteConfirmText}
                    onChange={e => setDeleteConfirmText(e.target.value)}
                    placeholder="EXCLUIR"
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => deleteMutation.mutate()}
                      disabled={deleteMutation.isPending || deleteConfirmText !== 'EXCLUIR' || deleteReason.trim().length < 5}
                    >
                      {deleteMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <Trash size={12} />}
                      Excluir
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setShowDeleteSection(false); setDeleteConfirmText(''); setDeleteReason('') }}>
                      Cancelar
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Fechar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
