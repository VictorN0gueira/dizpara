import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowsClockwise, ChatsCircle, Megaphone, PlugsConnected, Star, UsersThree,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import type { DbWhatsAppInstance, DbWhatsappGroup } from '@/types/database'

// ── Avatar do grupo (foto ou fallback genérico) ────────────────────────────────
function GroupAvatar({ url, name }: { url: string | null; name: string }) {
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        className="w-11 h-11 rounded-xl object-cover flex-shrink-0 border border-border"
      />
    )
  }
  return (
    <div className="w-11 h-11 rounded-xl bg-brand-blue/10 border border-brand-blue/20 flex items-center justify-center flex-shrink-0">
      <UsersThree size={20} className="text-brand-blue" />
    </div>
  )
}

// ── Card de grupo ───────────────────────────────────────────────────────────────
function GroupCard({
  group, onToggleFavorite, isToggling,
}: {
  group: DbWhatsappGroup
  onToggleFavorite: (group: DbWhatsappGroup) => void
  isToggling: boolean
}) {
  return (
    <div className="relative bg-card border border-border rounded-2xl p-5 flex flex-col gap-3 hover:shadow-md transition-shadow duration-200">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <GroupAvatar url={group.picture_url} name={group.name} />
          <div className="min-w-0">
            <h3 className="font-bold text-foreground leading-tight truncate" title={group.name}>
              {group.name}
            </h3>
            {group.participant_count != null && (
              <p className="text-xs text-muted-foreground mt-0.5">
                {group.participant_count} participante{group.participant_count !== 1 ? 's' : ''}
              </p>
            )}
          </div>
        </div>
        <button
          onClick={() => onToggleFavorite(group)}
          disabled={isToggling}
          className={`flex-shrink-0 p-1 rounded transition-all hover:scale-110 disabled:opacity-50 ${
            group.is_favorite
              ? 'text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.5)]'
              : 'text-muted-foreground/30 hover:text-amber-400'
          }`}
          title={group.is_favorite ? 'Remover dos favoritos' : 'Marcar como favorito'}
          aria-label={group.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
        >
          <Star size={16} weight={group.is_favorite ? 'fill' : 'regular'} />
        </button>
      </div>

      {group.is_announce && (
        <span className="inline-flex items-center gap-1 self-start text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <Megaphone size={11} weight="fill" /> Somente admins
        </span>
      )}
    </div>
  )
}

// ── Página principal ────────────────────────────────────────────────────────────
export default function WhatsAppGroupsPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)

  const { data: instances = [], isLoading: instancesLoading } = useQuery<DbWhatsAppInstance[]>({
    queryKey: ['whatsapp-instances', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_instances')
        .select('*')
        .eq('org_id', org!.id)
        .order('created_at')
      if (error) throw error
      return (data ?? []) as DbWhatsAppInstance[]
    },
    enabled: !!org?.id,
  })

  const connectedInstances = useMemo(
    () => instances.filter(i => i.status === 'connected'),
    [instances],
  )

  // Se a instância selecionada deixou de estar conectada (ex: desconexão),
  // cai de volta pra primeira conectada disponível.
  const activeInstanceId = useMemo(() => {
    if (selectedInstanceId && connectedInstances.some(i => i.id === selectedInstanceId)) {
      return selectedInstanceId
    }
    return connectedInstances[0]?.id ?? null
  }, [selectedInstanceId, connectedInstances])

  const { data: groups = [], isLoading: groupsLoading } = useQuery<DbWhatsappGroup[]>({
    queryKey: ['whatsapp-groups', activeInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('whatsapp_groups')
        .select('*')
        .eq('org_id', org!.id)
        .eq('instance_id', activeInstanceId!)
        .order('is_favorite', { ascending: false })
        .order('name')
      if (error) throw error
      return (data ?? []) as DbWhatsappGroup[]
    },
    enabled: !!org?.id && !!activeInstanceId,
  })

  const favoriteMutation = useMutation({
    mutationFn: async (group: DbWhatsappGroup) => {
      const { error } = await supabase
        .from('whatsapp_groups')
        .update({ is_favorite: !group.is_favorite })
        .eq('id', group.id)
      if (error) throw new Error(error.message)
    },
    onMutate: async (group: DbWhatsappGroup) => {
      qc.setQueryData<DbWhatsappGroup[]>(['whatsapp-groups', activeInstanceId], old =>
        (old ?? []).map(g => (g.id === group.id ? { ...g, is_favorite: !g.is_favorite } : g))
      )
    },
    onError: (e: Error) => {
      toast.error(e.message)
      qc.invalidateQueries({ queryKey: ['whatsapp-groups', activeInstanceId] })
    },
  })

  const syncMutation = useMutation({
    mutationFn: async () => {
      if (!activeInstanceId) throw new Error('Nenhuma instância selecionada')
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Não autenticado')

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      const response = await fetch(`${supabaseUrl}/functions/v1/fetch-whatsapp-groups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify({ instance_id: activeInstanceId }),
      })

      const rawText = await response.text().catch(() => '')
      let parsed: { synced?: number; error?: string } = {}
      try { parsed = rawText ? JSON.parse(rawText) : {} } catch { /* resposta não-JSON, mantém {} */ }

      if (!response.ok) {
        throw new Error(parsed.error ?? `Falha ao sincronizar grupos (HTTP ${response.status})`)
      }
      return parsed
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['whatsapp-groups', activeInstanceId] })
      if (data.error === 'sync_unavailable') {
        toast.warning('Não foi possível listar os grupos agora — a versão da Evolution API conectada pode não suportar essa função ainda.')
        return
      }
      const n = data.synced ?? 0
      toast.success(`${n} grupo${n !== 1 ? 's' : ''} sincronizado${n !== 1 ? 's' : ''}.`)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const isLoading = instancesLoading || (!!activeInstanceId && groupsLoading)

  // Empty-state: sem instâncias ou nenhuma conectada — nem tenta carregar grupos.
  if (!instancesLoading && connectedInstances.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="w-20 h-20 rounded-2xl bg-muted flex items-center justify-center mb-4">
          <PlugsConnected size={36} className="text-muted-foreground/40" />
        </div>
        <h3 className="text-lg font-semibold text-foreground">Conecte um WhatsApp primeiro</h3>
        <p className="text-sm text-muted-foreground mt-2 max-w-sm">
          Para ver e sincronizar grupos, você precisa ter pelo menos uma instância de WhatsApp conectada.
        </p>
        <Link to="/connections">
          <Button className="mt-5 gap-2">
            <PlugsConnected size={15} weight="bold" /> Ir para Conexões
          </Button>
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Grupos do WhatsApp</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Grupos sincronizados das suas instâncias conectadas, prontos para disparo de campanhas.
          </p>
        </div>
        <Button
          onClick={() => syncMutation.mutate()}
          disabled={syncMutation.isPending || !activeInstanceId}
          className="gap-2"
        >
          <ArrowsClockwise size={15} weight="bold" className={syncMutation.isPending ? 'animate-spin' : ''} />
          {syncMutation.isPending ? 'Sincronizando...' : 'Atualizar grupos'}
        </Button>
      </div>

      {connectedInstances.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          {connectedInstances.map(inst => (
            <button
              key={inst.id}
              onClick={() => setSelectedInstanceId(inst.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                activeInstanceId === inst.id
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-card text-muted-foreground border-border hover:text-foreground'
              }`}
            >
              {inst.instance_name}
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="rounded-2xl border bg-card animate-pulse h-28" />
          ))}
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="w-20 h-20 rounded-2xl bg-muted flex items-center justify-center mb-4">
            <ChatsCircle size={36} className="text-muted-foreground/40" />
          </div>
          <h3 className="text-lg font-semibold text-foreground">Nenhum grupo sincronizado</h3>
          <p className="text-sm text-muted-foreground mt-2 max-w-sm">
            Clique em &quot;Atualizar grupos&quot; para importar os grupos desta instância do WhatsApp.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {groups.map(g => (
            <GroupCard
              key={g.id}
              group={g}
              onToggleFavorite={group => favoriteMutation.mutate(group)}
              isToggling={favoriteMutation.isPending && favoriteMutation.variables?.id === g.id}
            />
          ))}
        </div>
      )}
    </div>
  )
}
