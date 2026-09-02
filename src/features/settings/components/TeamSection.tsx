import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import {
  UserPlus, Copy, Check, CircleNotch, Trash, Crown,
  UserCircle, UsersThree, Warning, Link, LockKey, Eye, EyeSlash, ArrowClockwise,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Avatar, AvatarImage, AvatarFallback } from '@/shared/ui/avatar'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { getInitials } from '@/shared/lib/utils'
import { MemberPermissionsPanel } from './MemberPermissionsPanel'
import type { DbOrgMember, DbOrgInvite, PermissionKey } from '@/shared/types/database'

const ROLE_LABELS: Record<string, string> = {
  owner: 'Dono',
  admin: 'Admin',
  member: 'Vendedor',
}

const ROLE_COLORS: Record<string, string> = {
  owner: 'bg-purple-100 text-purple-700',
  admin: 'bg-blue-100 text-blue-700',
  member: 'bg-zinc-100 text-zinc-600',
}

const PLAN_MEMBER_LABELS: Record<string, string> = {
  basico: '1 membro',
  inicial: '3 membros',
  pro: '10 membros',
  business: 'Ilimitados',
}

type InviteMode = 'link' | 'manual'

export function TeamSection() {
  const { org, currentRole, plan, memberLimit } = useOrg()
  const { user } = useAuth()
  const { confirm, dialog } = useAlertDialog()

  const [members, setMembers]     = useState<DbOrgMember[]>([])
  const [invites, setInvites]     = useState<DbOrgInvite[]>([])
  const [loading, setLoading]     = useState(true)
  const [showForm, setShowForm]   = useState(false)
  const [inviteMode, setInviteMode] = useState<InviteMode>('link')

  // Campos modo link
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole]   = useState<'admin' | 'member'>('member')
  const [sending, setSending]     = useState(false)
  const [copiedId, setCopiedId]   = useState<string | null>(null)
  const [generatedLink, setGeneratedLink] = useState<{ id: string; url: string } | null>(null)

  // Campos modo manual
  const [manualName,  setManualName]  = useState('')
  const [manualEmail, setManualEmail] = useState('')
  const [manualPass,  setManualPass]  = useState('')
  const [manualRole,  setManualRole]  = useState<'admin' | 'member'>('member')
  const [showPass,    setShowPass]    = useState(false)
  const [creating,    setCreating]    = useState(false)
  const [openPermissionsId, setOpenPermissionsId] = useState<string | null>(null)
  const [inviteActionId, setInviteActionId] = useState<string | null>(null)

  const loadTeam = useCallback(async () => {
    if (!org) return
    setLoading(true)
    try {
      const [membersRes, invitesRes] = await Promise.all([
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase.rpc as any)('get_org_members', { p_org_id: org.id }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase.rpc as any)('get_org_invites', { p_org_id: org.id }),
      ])

      if (membersRes.error) {
        toast.error('Não foi possível carregar os membros da equipe')
        return
      }
      if (invitesRes.error) {
        toast.error('Não foi possível carregar os convites pendentes')
        return
      }

      setMembers((membersRes.data ?? []) as DbOrgMember[])
      setInvites((invitesRes.data ?? []) as DbOrgInvite[])
    } finally {
      setLoading(false)
    }
  }, [org?.id])

  useEffect(() => { loadTeam() }, [loadTeam])

  async function savePermissions(memberId: string, permissions: Partial<Record<PermissionKey, boolean>>) {
    // update_member_permissions existe no banco mas não está no Database
    // gerado (src/types/database.ts) — mesmo padrão de Settings.tsx (profiles.niche).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.rpc as any)('update_member_permissions', {
      p_member_id: memberId,
      p_permissions: permissions,
    })
    if (error) {
      toast.error('Não foi possível salvar as permissões')
      return
    }
    setMembers(prev => prev.map(m =>
      m.id === memberId ? { ...m, permissions } : m
    ))
    setOpenPermissionsId(null)
    toast.success('Permissões atualizadas')
  }

  function resetForm() {
    setInviteEmail('')
    setManualName('')
    setManualEmail('')
    setManualPass('')
    setShowPass(false)
    setShowForm(false)
  }

  async function handleInviteLink() {
    if (!inviteEmail.trim()) { toast.error('Informe o email'); return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim())) {
      toast.error('Email inválido'); return
    }
    setSending(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { toast.error('Sessão expirada'); return }

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/invite-member`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ email: inviteEmail.trim().toLowerCase(), role: inviteRole }),
        },
      )
      const json = await res.json()
      if (!res.ok) {
        if (json.error === 'already_pending') {
          toast.error(json.message ?? 'Este e-mail já tem um convite pendente. Use "Reenviar" ou "Copiar link" na lista abaixo.')
        } else {
          toast.error(json.error ?? 'Erro ao criar convite')
        }
        return
      }

      const fakeId = crypto.randomUUID()
      setGeneratedLink({ id: fakeId, url: json.invite_url })
      resetForm()
      toast.success('Convite criado! Copie o link abaixo.')
      await loadTeam()
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setSending(false)
    }
  }

  async function callInviteAction(inviteId: string, action: 'get_link' | 'resend') {
    setInviteActionId(inviteId)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { toast.error('Sessão expirada'); return }

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/invite-member`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ action, invite_id: inviteId }),
        },
      )
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.message ?? json.error ?? 'Erro ao processar convite')
        return
      }

      if (action === 'get_link') {
        await navigator.clipboard.writeText(json.invite_url)
        toast.success('Link copiado!')
      } else {
        toast.success('Convite reenviado!')
        await loadTeam()
      }
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setInviteActionId(null)
    }
  }

  async function handleCreateManual() {
    if (!manualName.trim() || manualName.trim().length < 2) { toast.error('Nome deve ter ao menos 2 caracteres'); return }
    if (!manualEmail.trim()) { toast.error('Informe o email'); return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(manualEmail.trim())) {
      toast.error('Email inválido'); return
    }
    if (manualPass.length < 8) { toast.error('Senha deve ter ao menos 8 caracteres'); return }

    setCreating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { toast.error('Sessão expirada'); return }

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-org-member`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({
            email: manualEmail.trim().toLowerCase(),
            name: manualName.trim(),
            password: manualPass,
            role: manualRole,
          }),
        },
      )
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error ?? 'Erro ao criar membro')
        return
      }

      toast.success('Membro criado com sucesso! Ele já pode fazer login.')
      resetForm()
      await loadTeam()
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setCreating(false)
    }
  }

  async function copyLink(id: string, url: string) {
    await navigator.clipboard.writeText(url)
    setCopiedId(id)
    toast.success('Link copiado!')
    setTimeout(() => setCopiedId(c => (c === id ? null : c)), 2000)
  }

  async function cancelInvite(inviteId: string, inviteEmail: string) {
    confirm({
      title: `Cancelar convite de ${inviteEmail}?`,
      description: 'O link de convite será invalidado. Você pode criar um novo convite a qualquer momento.',
      confirmLabel: 'Cancelar convite',
      variant: 'destructive',
      onConfirm: async () => {
        const { error } = await supabase
          .from('org_invites')
          .delete()
          .eq('id', inviteId)
        if (error) {
          toast.error('Erro ao cancelar convite')
        } else {
          toast.success('Convite cancelado')
          await loadTeam()
        }
      },
    })
  }

  async function removeMember(memberId: string, memberName: string) {
    // Achado 16.5: remove_org_member apaga auth.users em CASCADE — leads.
    // assigned_to e org_activity_log.actor_id têm ON DELETE SET NULL
    // (migrations 137/170), então excluir o membro desatribui todos os
    // leads dele silenciosamente e apaga a autoria dele em TODO o
    // histórico do Activity Log, retroativamente. O confirm original não
    // avisava nada disso. Busca a contagem real de leads antes de mostrar
    // o aviso.
    const { count: assignedLeadsCount } = await supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('assigned_to', memberId)

    const leadsWarning = assignedLeadsCount && assignedLeadsCount > 0
      ? ` ${assignedLeadsCount} lead${assignedLeadsCount !== 1 ? 's' : ''} atribuído${assignedLeadsCount !== 1 ? 's' : ''} a ${memberName} ${assignedLeadsCount !== 1 ? 'ficarão' : 'ficará'} sem responsável.`
      : ''

    confirm({
      title: `Remover ${memberName}?`,
      description: `O acesso desse membro será revogado imediatamente e a conta será excluída — irreversível.${leadsWarning} A autoria dele no histórico de atividades também será perdida.`,
      confirmLabel: 'Remover membro',
      variant: 'destructive',
      onConfirm: async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase.rpc as any)('remove_org_member', { p_member_id: memberId })
        if (error) {
          toast.error(error.message ?? 'Erro ao remover membro')
        } else {
          toast.success('Membro removido')
          await loadTeam()
        }
      },
    })
  }

  async function changeRole(memberId: string, newRole: string) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.rpc as any)('update_member_role', {
      p_member_id: memberId,
      p_new_role: newRole,
    })
    if (error) {
      toast.error(error.message ?? 'Erro ao alterar papel')
    } else {
      toast.success('Papel atualizado')
      await loadTeam()
    }
  }

  const atLimit = members.length >= memberLimit

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}

      {/* Header */}
      <div className="px-6 py-4 border-b flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Equipe</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {members.length} de {memberLimit === 9999 ? '∞' : memberLimit} membro{memberLimit !== 1 ? 's' : ''} · {PLAN_MEMBER_LABELS[plan] ?? plan}
          </p>
        </div>
        {currentRole === 'owner' && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => { setShowForm(v => !v); setInviteMode('link') }}
            disabled={atLimit}
            title={atLimit ? `Limite do plano ${PLAN_MEMBER_LABELS[plan]} atingido` : 'Adicionar membro'}
          >
            <UserPlus size={13} />
            Adicionar
          </Button>
        )}
      </div>

      <div className="px-6 py-4 space-y-4">
        {/* Alerta de limite */}
        {atLimit && currentRole === 'owner' && (
          <div className="flex items-start gap-2.5 rounded-xl bg-amber-500/8 border border-amber-500/20 px-3.5 py-3">
            <Warning size={14} className="text-amber-600 flex-shrink-0 mt-0.5" weight="fill" />
            <p className="text-xs text-amber-800">
              Limite de {memberLimit} membro{memberLimit !== 1 ? 's' : ''} atingido no plano {plan}.{' '}
              <span className="font-medium">Faça upgrade para adicionar mais.</span>
            </p>
          </div>
        )}

        {/* Formulário de adição */}
        {showForm && currentRole === 'owner' && (
          <div className="border rounded-xl p-4 bg-muted/30 space-y-3">
            {/* Tabs: Link vs Manual */}
            <div className="flex gap-1 p-0.5 bg-muted rounded-lg">
              <button
                type="button"
                onClick={() => setInviteMode('link')}
                className={[
                  'flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-semibold transition-colors',
                  inviteMode === 'link'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                <Link size={12} />
                Convite por link
              </button>
              <button
                type="button"
                onClick={() => setInviteMode('manual')}
                className={[
                  'flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-semibold transition-colors',
                  inviteMode === 'manual'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                <LockKey size={12} />
                Criar com senha
              </button>
            </div>

            {inviteMode === 'link' ? (
              <>
                <p className="text-xs text-muted-foreground">
                  O membro recebe um link para criar a própria senha e entrar na equipe.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Email</Label>
                    <Input
                      type="email"
                      placeholder="vendedor@empresa.com"
                      value={inviteEmail}
                      onChange={e => setInviteEmail(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleInviteLink()}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Papel</Label>
                    <RoleToggle value={inviteRole} onChange={setInviteRole} />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={handleInviteLink} disabled={sending}>
                    {sending
                      ? <><CircleNotch size={13} className="animate-spin" />Gerando link...</>
                      : <><Link size={13} />Gerar link de convite</>}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={resetForm}>Cancelar</Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  O membro já entra com as credenciais definidas aqui. Ideal para criar contas rapidamente.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Nome completo</Label>
                    <Input
                      placeholder="Ana Silva"
                      value={manualName}
                      onChange={e => setManualName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Email</Label>
                    <Input
                      type="email"
                      placeholder="vendedor@empresa.com"
                      value={manualEmail}
                      onChange={e => setManualEmail(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Senha inicial</Label>
                    <div className="relative">
                      <Input
                        type={showPass ? 'text' : 'password'}
                        placeholder="Mín. 8 caracteres"
                        value={manualPass}
                        onChange={e => setManualPass(e.target.value)}
                        className="pr-9"
                      />
                      <button
                        type="button"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        onClick={() => setShowPass(p => !p)}
                      >
                        {showPass ? <EyeSlash size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Papel</Label>
                    <RoleToggle value={manualRole} onChange={setManualRole} />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={handleCreateManual} disabled={creating}>
                    {creating
                      ? <><CircleNotch size={13} className="animate-spin" />Criando...</>
                      : <><UserPlus size={13} />Criar membro</>}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={resetForm}>Cancelar</Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Link gerado recentemente */}
        {generatedLink && (
          <div className="border border-green-200 rounded-xl p-3.5 bg-green-50 flex items-center gap-2.5">
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-green-800 mb-0.5">Link de convite gerado</p>
              <p className="text-xs text-green-700 font-mono truncate">{generatedLink.url}</p>
            </div>
            <button
              onClick={() => copyLink(generatedLink.id, generatedLink.url)}
              className="flex-shrink-0 p-1.5 rounded-lg hover:bg-green-100 transition-colors"
              title="Copiar link"
            >
              {copiedId === generatedLink.id
                ? <Check size={14} className="text-green-700" />
                : <Copy size={14} className="text-green-700" />}
            </button>
            <button
              onClick={() => setGeneratedLink(null)}
              className="flex-shrink-0 p-1.5 rounded-lg hover:bg-green-100 transition-colors text-green-600"
              title="Fechar"
            >
              ×
            </button>
          </div>
        )}

        {/* Lista de membros */}
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
            <CircleNotch size={14} className="animate-spin" />
            Carregando equipe...
          </div>
        ) : members.length === 0 ? (
          <div className="py-8 text-center">
            <UsersThree size={28} className="mx-auto text-muted-foreground/40 mb-2" />
            <p className="text-sm text-muted-foreground">Nenhum membro ainda.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {members.map(m => {
              const isMe = m.id === user?.id
              const isOwner = m.role === 'owner'
              // Apenas o dono da org pode alterar papéis ou remover membros
              const canChangeRole = !isOwner && !isMe && currentRole === 'owner'
              const canRemove = !isOwner && !isMe && currentRole === 'owner'

              const permissionsOpen = openPermissionsId === m.id

              return (
                <div key={m.id}>
                  <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border bg-background">
                    <Avatar className="h-8 w-8 flex-shrink-0">
                      {m.avatar_url && <AvatarImage src={m.avatar_url} alt={m.name} className="object-cover" />}
                      <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white text-xs font-bold">
                        {getInitials(m.name || m.email || 'U')}
                      </AvatarFallback>
                    </Avatar>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold truncate">{m.name || 'Sem nome'}</p>
                        {isMe && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-brand-navy/8 text-brand-navy font-semibold">você</span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground truncate">{m.email}</p>
                    </div>

                    {/* Badge de papel */}
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold flex-shrink-0 ${ROLE_COLORS[m.role]}`}>
                      {isOwner && <Crown size={9} className="inline mr-0.5 -mt-0.5" weight="fill" />}
                      {ROLE_LABELS[m.role] ?? m.role}
                    </span>

                    {/* Ações */}
                    {(canChangeRole || canRemove || (!isOwner && currentRole === 'owner')) && (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {/* Botão de permissões — apenas dono, para membros não-dono */}
                        {currentRole === 'owner' && !isOwner && (
                          <button
                            onClick={() => setOpenPermissionsId(permissionsOpen ? null : m.id)}
                            className={`p-1.5 rounded-lg transition-colors ${
                              permissionsOpen
                                ? 'text-brand-blue bg-brand-blue/10'
                                : 'text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/8'
                            }`}
                            title="Permissões"
                          >
                            <LockKey size={13} weight={permissionsOpen ? 'fill' : 'regular'} />
                          </button>
                        )}
                        {canChangeRole && (
                          <CustomSelect
                            value={m.role}
                            onValueChange={val => changeRole(m.id, val)}
                            size="sm"
                            options={[
                              { value: 'member', label: 'Vendedor' },
                              { value: 'admin', label: 'Admin' },
                            ]}
                          />
                        )}
                        {canRemove && (
                          <button
                            onClick={() => removeMember(m.id, m.name || m.email)}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/8 transition-colors"
                            title="Remover membro"
                          >
                            <Trash size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {permissionsOpen && (
                    <MemberPermissionsPanel
                      member={m}
                      onSave={savePermissions}
                      onClose={() => setOpenPermissionsId(null)}
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Convites pendentes */}
        {invites.length > 0 && (
          <div className="mt-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              Convites pendentes ({invites.length})
            </p>
            <div className="space-y-1.5">
              {invites.map(inv => (
                <div
                  key={inv.id}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-dashed bg-muted/20"
                >
                  <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center flex-shrink-0">
                    <UserCircle size={16} className="text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{inv.email}</p>
                    <p className="text-xs text-muted-foreground">
                      Aguardando aceite · expira {new Date(inv.expires_at).toLocaleDateString('pt-BR')}
                    </p>
                  </div>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold flex-shrink-0 ${ROLE_COLORS[inv.role]}`}>
                    {ROLE_LABELS[inv.role]}
                  </span>
                  {currentRole === 'owner' && (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        onClick={() => callInviteAction(inv.id, 'get_link')}
                        disabled={inviteActionId === inv.id}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                        title="Copiar link do convite"
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        onClick={() => callInviteAction(inv.id, 'resend')}
                        disabled={inviteActionId === inv.id}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                        title="Reenviar e-mail de convite"
                      >
                        <ArrowClockwise size={13} className={inviteActionId === inv.id ? 'animate-spin' : ''} />
                      </button>
                      <button
                        onClick={() => cancelInvite(inv.id, inv.email)}
                        className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/8 transition-colors"
                        title="Cancelar convite"
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Info para não-donos */}
        {currentRole !== 'owner' && (
          <div className="py-4 text-center">
            <p className="text-sm text-muted-foreground">
              Apenas o dono da organização pode gerenciar membros da equipe.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

function RoleToggle({
  value,
  onChange,
}: {
  value: 'admin' | 'member'
  onChange: (v: 'admin' | 'member') => void
}) {
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        {(['member', 'admin'] as const).map(r => (
          <button
            key={r}
            type="button"
            onClick={() => onChange(r)}
            className={[
              'flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors',
              value === r
                ? 'bg-brand-navy text-white border-brand-navy'
                : 'bg-background text-muted-foreground border-border hover:border-brand-navy/30',
            ].join(' ')}
          >
            {r === 'member' ? 'Vendedor' : 'Admin'}
          </button>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground">
        {value === 'member'
          ? 'Acessa apenas leads atribuídos'
          : 'Acesso completo (exceto owner)'}
      </p>
    </div>
  )
}
