// Modal de "Mover para outra org" do superadmin -- escolhe org destino,
// papel e permissões (reusando o MemberPermissionsPanel já usado na tela de
// configurações do próprio cliente), mostra o impacto real (leads/favoritos/
// campanhas afetados) antes de executar, e só libera a confirmação depois de
// digitar o nome da org de origem -- mesmo padrão de "Excluir organização"
// em AdminOrgDetail.tsx, dado que esta ação também é irreversível e muta
// dado real (leads desatribuídos, favoritos apagados, campanhas pausadas).
import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { adminCall } from '@/shared/lib/admin'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { MemberPermissionsPanel } from '@/features/settings/components/MemberPermissionsPanel'
import { CircleNotch, Warning, ArrowRight } from '@phosphor-icons/react'
import { toast } from 'sonner'
import type { DbOrgMember, PermissionKey } from '@/shared/types/database'

interface Preview {
  current_org_id: string
  current_role: string
  leads_to_unassign: number
  favorites_to_delete: number
  campaigns_to_pause: number
  blocked_reason: string | null
}

const BLOCKED_MESSAGES: Record<string, string> = {
  same_org: 'Esta pessoa já pertence a esta organização.',
  is_owner: 'Não é possível transferir o dono da organização — troque o papel dele antes.',
  is_sole_member: 'Esta pessoa é a única da organização — a org ficaria sem ninguém.',
  destination_already_has_owner: 'A organização de destino já tem um dono — escolha outro papel.',
}

// member é deliberadamente mais enxuto que DbOrgMember -- AdminOrgDetail.tsx
// lista membros com o tipo local UserRow (id, name, role, created_at,
// email?), que NÃO tem avatar_url nem permissions (a tela do superadmin
// nunca precisou disso até agora). Exigir DbOrgMember completo aqui obrigaria
// o caller a inventar campos que não tem. Só id/name/email são lidos aqui
// dentro (o papel ATUAL da pessoa vem de preview.current_role, não deste
// prop) -- UserRow tem campos a mais (role, created_at), o que é aceito de
// graça pela tipagem estrutural do TS. currentOrgId vem à parte porque
// UserRow também não carrega org_id (a tela já sabe disso pelo contexto).
interface Props {
  member: { id: string; name: string; email?: string | null }
  currentOrgId: string
  currentOrgName: string
  onClose: () => void
}

// Mesma queryKey usada por usersWithEmail em AdminOrgDetail.tsx
// (['admin-org-users-email', orgId]) -- sem invalidar essa chave exata, a
// pessoa transferida continuaria aparecendo na lista até um reload manual.
export function TransferMemberDialog({ member, currentOrgId, currentOrgName, onClose }: Props) {
  const queryClient = useQueryClient()
  const [newOrgId, setNewOrgId] = useState('')
  const [newRole, setNewRole] = useState<'admin' | 'member'>('member')
  const [permissions, setPermissions] = useState<Partial<Record<PermissionKey, boolean>>>({})
  const [reason, setReason] = useState('')
  const [confirmName, setConfirmName] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const { data: orgs = [] } = useQuery({
    queryKey: ['admin-transfer-target-orgs'],
    queryFn: async () => {
      const { data } = await supabase.from('organizations').select('id, name').order('name')
      return (data ?? []) as { id: string; name: string }[]
    },
    staleTime: 120_000,
  })

  const { data: preview, isLoading: loadingPreview, error: previewError } = useQuery<Preview>({
    queryKey: ['admin-preview-member-transfer', member.id, newOrgId, newRole],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_preview_member_transfer' as never, {
        p_user_id: member.id,
        p_new_org_id: newOrgId,
        p_new_role: newRole,
      } as never)
      if (error) throw error
      return (data as Preview[])[0]
    },
    enabled: newOrgId.length > 0,
  })

  // Reseta a permissão selecionada quando o papel OU a org destino mudam --
  // trocar só a org (mesmo papel) deixava os overrides de permissão da org
  // anterior aplicados à nova (achado 2, revisão react-reviewer da Tarefa 4).
  // O MemberPermissionsPanel também recebe key={`${newOrgId}-${newRole}`} no
  // JSX abaixo pra remontar e reconstruir seu estado interno (buildInitialState)
  // do zero a cada troca de destino/papel -- sem isso, trocar de papel
  // (member→admin) não remontava o painel e os toggles continuavam
  // refletindo os defaults do papel anterior (achado 1).
  useEffect(() => { setPermissions({}) }, [newOrgId, newRole])

  // reason/confirmName preenchidos pra um destino não valem pra outro --
  // trocar de org destino depois de já ter digitado motivo e confirmação
  // deixava os dois campos preenchidos e "válidos" pro destino errado (o
  // campo de confirmação compara contra currentOrgName, fixo -- a origem, não
  // muda com newOrgId -- então nem percebia a troca) (achado 3).
  useEffect(() => { setReason(''); setConfirmName('') }, [newOrgId])

  // reason exigido pelo backend (admin-actions/index.ts, transferMember) --
  // mesma exigência de motivo documentado (min 5 chars) já usada nas outras
  // ~12 ações sensíveis/irreversíveis do dispatcher admin-actions.
  const canConfirm = !!preview && !preview.blocked_reason && reason.trim().length >= 5 && confirmName.trim() === currentOrgName

  async function handleConfirm() {
    setSubmitting(true)
    try {
      await adminCall('transfer_member', {
        user_id: member.id,
        new_org_id: newOrgId,
        new_role: newRole,
        new_permissions: permissions,
        reason: reason.trim(),
        confirm_name: confirmName.trim(),
      })
      toast.success(`${member.name || member.email} transferido(a) com sucesso`)
      queryClient.invalidateQueries({ queryKey: ['admin-org-users-email', currentOrgId] })
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao transferir membro')
    } finally {
      setSubmitting(false)
    }
  }

  const orgOptions = orgs
    .filter(o => o.id !== currentOrgId)
    .map(o => ({ value: o.id, label: o.name }))

  // DbOrgMember sintético representando como a pessoa ficaria na org nova,
  // só pra alimentar o MemberPermissionsPanel (ele só lê name/email/role/
  // permissions -- não faz nenhuma chamada de rede sozinho, só chama
  // onSave quando o usuário clica "Salvar permissões" aqui dentro).
  // avatar_url/created_at são exigidos pelo tipo mas nunca lidos pelo painel
  // -- preenchidos com valor neutro só pra satisfazer o TypeScript.
  const previewMember: DbOrgMember = {
    id: member.id,
    name: member.name,
    email: member.email ?? '',
    role: newRole,
    avatar_url: null,
    created_at: '',
    permissions,
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRight size={18} /> Mover {member.name || member.email} para outra org
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div>
            <label className="text-xs font-semibold block mb-1">Organização destino</label>
            <CustomSelect
              value={newOrgId}
              onValueChange={setNewOrgId}
              options={orgOptions}
              className="w-full"
            />
          </div>

          {newOrgId && (
            <div>
              <label className="text-xs font-semibold block mb-1">Papel na org nova</label>
              <CustomSelect
                value={newRole}
                onValueChange={(v) => setNewRole(v as 'admin' | 'member')}
                options={[
                  { value: 'member', label: 'Vendedor' },
                  { value: 'admin', label: 'Admin' },
                ]}
                className="w-full"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Transferir como dono não é permitido por aqui — promova a pessoa a dono depois, na própria org, se for o caso.
              </p>
            </div>
          )}

          {newOrgId && (
            <MemberPermissionsPanel
              key={`${newOrgId}-${newRole}`}
              member={previewMember}
              onSave={async (_memberId, perms) => { setPermissions(perms) }}
              onClose={() => {}}
            />
          )}

          {newOrgId && loadingPreview && (
            <div className="py-4 flex justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/50" /></div>
          )}

          {newOrgId && previewError && (
            <p className="text-sm text-red-500">Erro ao calcular impacto: {previewError instanceof Error ? previewError.message : 'erro desconhecido'}</p>
          )}

          {newOrgId && preview && preview.blocked_reason && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-sm text-red-600 dark:text-red-400 flex items-start gap-2">
              <Warning size={16} weight="fill" className="flex-shrink-0 mt-0.5" />
              {BLOCKED_MESSAGES[preview.blocked_reason] ?? preview.blocked_reason}
            </div>
          )}

          {newOrgId && preview && !preview.blocked_reason && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-sm text-amber-700 dark:text-amber-400 space-y-1">
              <p className="font-semibold">Isso vai acontecer:</p>
              <p>{preview.leads_to_unassign} lead(s) serão desatribuídos na org atual.</p>
              <p>{preview.favorites_to_delete} favorito(s) serão apagados.</p>
              <p>{preview.campaigns_to_pause} campanha(s) recorrente(s) serão pausadas.</p>
            </div>
          )}

          {newOrgId && preview && !preview.blocked_reason && (
            <div>
              <label className="text-xs font-semibold block mb-1">Motivo da transferência</label>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Motivo (ex: conta criada na org errada, cliente mudou de empresa...)"
              />
            </div>
          )}

          {newOrgId && preview && !preview.blocked_reason && (
            <div>
              <label className="text-xs font-semibold block mb-1">
                Digite <span className="font-mono bg-muted px-1 rounded">{currentOrgName}</span> pra confirmar:
              </label>
              <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={currentOrgName} autoFocus />
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={!canConfirm || submitting}
          >
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <ArrowRight size={14} />}
            Transferir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
