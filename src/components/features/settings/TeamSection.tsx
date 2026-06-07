import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import {
  UserPlus, Copy, Check, CircleNotch, Trash, Crown,
  UserCircle, UsersThree, Warning, Link,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { getInitials } from '@/lib/utils'
import type { DbOrgMember, DbOrgInvite } from '@/types/database'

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

export function TeamSection() {
  const { org, isAdmin, currentRole, plan, memberLimit } = useOrg()
  const { user } = useAuth()
  const { confirm, dialog } = useAlertDialog()

  const [members, setMembers]     = useState<DbOrgMember[]>([])
  const [invites, setInvites]     = useState<DbOrgInvite[]>([])
  const [loading, setLoading]     = useState(true)
  const [showForm, setShowForm]   = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole]   = useState<'admin' | 'member'>('member')
  const [sending, setSending]     = useState(false)
  const [copiedId, setCopiedId]   = useState<string | null>(null)
  const [generatedLink, setGeneratedLink] = useState<{ id: string; url: string } | null>(null)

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
      setMembers((membersRes.data ?? []) as DbOrgMember[])
      setInvites((invitesRes.data ?? []) as DbOrgInvite[])
    } finally {
      setLoading(false)
    }
  }, [org?.id])

  useEffect(() => { loadTeam() }, [loadTeam])

  async function handleInvite() {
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
        toast.error(json.error ?? 'Erro ao criar convite')
        return
      }

      // Gera um id para controle de cópia individual
      const fakeId = crypto.randomUUID()
      setGeneratedLink({ id: fakeId, url: json.invite_url })
      setInviteEmail('')
      setShowForm(false)
      toast.success('Convite criado! Copie o link abaixo.')
      await loadTeam()
    } catch {
      toast.error('Erro de conexão. Tente novamente.')
    } finally {
      setSending(false)
    }
  }

  async function copyLink(id: string, url: string) {
    await navigator.clipboard.writeText(url)
    setCopiedId(id)
    toast.success('Link copiado!')
    setTimeout(() => setCopiedId(c => (c === id ? null : c)), 2000)
  }

  async function removeMember(memberId: string, memberName: string) {
    confirm({
      title: `Remover ${memberName}?`,
      description: 'O acesso desse membro será revogado imediatamente. Esta ação não pode ser desfeita.',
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
        {isAdmin && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowForm(v => !v)}
            disabled={atLimit}
            title={atLimit ? `Limite do plano ${PLAN_MEMBER_LABELS[plan]} atingido` : 'Convidar membro'}
          >
            <UserPlus size={13} />
            Convidar
          </Button>
        )}
      </div>

      <div className="px-6 py-4 space-y-4">
        {/* Alerta de limite */}
        {atLimit && isAdmin && (
          <div className="flex items-start gap-2.5 rounded-xl bg-amber-500/8 border border-amber-500/20 px-3.5 py-3">
            <Warning size={14} className="text-amber-600 flex-shrink-0 mt-0.5" weight="fill" />
            <p className="text-xs text-amber-800">
              Limite de {memberLimit} membro{memberLimit !== 1 ? 's' : ''} atingido no plano {plan}.{' '}
              <span className="font-medium">Faça upgrade para adicionar mais.</span>
            </p>
          </div>
        )}

        {/* Formulário de convite */}
        {showForm && isAdmin && (
          <div className="border rounded-xl p-4 bg-muted/30 space-y-3">
            <p className="text-sm font-semibold">Novo convite</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Email</Label>
                <Input
                  type="email"
                  placeholder="vendedor@empresa.com"
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleInvite()}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Papel</Label>
                <div className="flex gap-2">
                  {(['member', 'admin'] as const).map(r => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setInviteRole(r)}
                      className={[
                        'flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                        inviteRole === r
                          ? 'bg-brand-navy text-white border-brand-navy'
                          : 'bg-background text-muted-foreground border-border hover:border-brand-navy/30',
                      ].join(' ')}
                    >
                      {r === 'member' ? 'Vendedor' : 'Admin'}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {inviteRole === 'member'
                    ? 'Acessa apenas leads atribuídos'
                    : 'Acesso completo (exceto owner)'}
                </p>
              </div>
            </div>

            <div className="flex gap-2">
              <Button size="sm" onClick={handleInvite} disabled={sending}>
                {sending
                  ? <><CircleNotch size={13} className="animate-spin" />Gerando link...</>
                  : <><Link size={13} />Gerar link de convite</>}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setShowForm(false); setInviteEmail('') }}>
                Cancelar
              </Button>
            </div>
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
              const canModify = isAdmin && !isOwner && !isMe && currentRole === 'owner'
              const canRemoveAsAdmin = isAdmin && !isOwner && !isMe && (currentRole === 'owner' || (currentRole === 'admin' && m.role === 'member'))

              return (
                <div
                  key={m.id}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-xl border bg-background"
                >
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
                  {isAdmin && !isOwner && !isMe && (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {/* Alterar papel — somente owner pode */}
                      {canModify && (
                        <select
                          value={m.role}
                          onChange={e => changeRole(m.id, e.target.value)}
                          className="text-xs border rounded-lg px-1.5 py-1 bg-background text-foreground cursor-pointer focus:outline-none focus:ring-1 focus:ring-brand-navy/30"
                          title="Alterar papel"
                        >
                          <option value="member">Vendedor</option>
                          <option value="admin">Admin</option>
                        </select>
                      )}
                      {/* Remover */}
                      {canRemoveAsAdmin && (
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
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Info para membros (não-admin) */}
        {!isAdmin && (
          <div className="py-4 text-center">
            <p className="text-sm text-muted-foreground">
              Apenas administradores podem gerenciar membros da equipe.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
