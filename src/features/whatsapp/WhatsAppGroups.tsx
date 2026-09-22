import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowsClockwise, ChatsCircle, Megaphone, PlugsConnected, Star, MagnifyingGlass,
  CaretLeft, CaretRight,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { getWaInstanceDisplayName } from '@/shared/lib/wa-instance-display'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { CustomSelect } from '@/shared/ui/custom-select'
import { GroupAvatar } from '@/features/whatsapp/components/GroupAvatar'
import { CampaignCreateModal } from '@/features/campaigns/components/CampaignCreateModal'
import { toast } from 'sonner'
import type { DbWhatsAppInstance, DbWhatsappGroup, WhatsappGroupCampaignStats } from '@/shared/types/database'

const PAGE_SIZE = 12 // grid 3 colunas × 4 linhas

type QuickFilter = 'todos' | 'favoritos' | 'posso_postar' | 'com_campanhas' | 'sem_campanhas'
type SortBy = 'favoritos' | 'participantes' | 'campanhas' | 'recente'

const SORT_OPTIONS = [
  { value: 'favoritos', label: 'Favoritos primeiro' },
  { value: 'participantes', label: 'Mais participantes' },
  { value: 'campanhas', label: 'Mais campanhas' },
  { value: 'recente', label: 'Disparo mais recente' },
]

const QUICK_FILTERS: { value: QuickFilter; label: string }[] = [
  { value: 'todos', label: 'Todos' },
  { value: 'favoritos', label: 'Favoritos' },
  { value: 'posso_postar', label: 'Posso postar' },
  { value: 'com_campanhas', label: 'Com campanhas' },
  { value: 'sem_campanhas', label: 'Sem campanhas' },
]

function timeAgo(iso: string | null): string {
  if (!iso) return ''
  const diffMs = Date.now() - new Date(iso).getTime()
  const days = Math.floor(diffMs / 86_400_000)
  if (days <= 0) return 'hoje'
  if (days === 1) return 'ontem'
  if (days < 30) return `há ${days}d`
  const months = Math.floor(days / 30)
  return `há ${months}m`
}

// ── Card de grupo ───────────────────────────────────────────────────────────────
function GroupCard({
  group, stats, onToggleFavorite, isToggling, onQuickSend,
}: {
  group: DbWhatsappGroup
  stats: WhatsappGroupCampaignStats | undefined
  onToggleFavorite: (group: DbWhatsappGroup) => void
  isToggling: boolean
  onQuickSend: (group: DbWhatsappGroup) => void
}) {
  const detailPath = `/whatsapp-groups/${group.id}`

  return (
    // Padrão "stretched link": o <Link> cobre o card inteiro como IRMÃO do
    // conteúdo (position:absolute; inset:0), não ancestral — evita aninhar
    // <button> dentro de <a> (HTML inválido) e o problema equivalente de
    // colocar controles interativos dentro de role="link". Os botões reais
    // ficam num z-index maior, sem precisar de stopPropagation nem de
    // role/tabIndex manuais; a navegação por teclado é a nativa do <Link>.
    <div className="relative bg-card border border-border rounded-2xl p-5 flex flex-col gap-3 hover:shadow-md transition-shadow duration-200">
      <Link
        to={detailPath}
        aria-label={`Ver detalhes do grupo ${group.name}`}
        className="absolute inset-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue/40"
      />
      <div className="relative z-10 flex items-start justify-between gap-2 pointer-events-none">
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
          className={`relative z-10 flex-shrink-0 p-1 rounded transition-all hover:scale-110 disabled:opacity-50 pointer-events-auto ${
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
        <span className="relative z-10 inline-flex items-center gap-1 self-start text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 pointer-events-none">
          <Megaphone size={11} weight="fill" /> Somente admins
        </span>
      )}

      <div className="relative z-10 flex items-center justify-between gap-2 mt-auto pt-1">
        <p className="text-xs text-muted-foreground pointer-events-none">
          {stats && stats.campaign_count > 0
            ? `${stats.campaign_count} campanha${stats.campaign_count !== 1 ? 's' : ''}${stats.last_sent_at ? ` · último ${timeAgo(stats.last_sent_at)}` : ''}`
            : 'Nenhuma campanha ainda'}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 gap-1 text-xs flex-shrink-0 relative z-10 pointer-events-auto"
          onClick={() => onQuickSend(group)}
        >
          <ChatsCircle size={12} weight="bold" /> Disparar
        </Button>
      </div>
    </div>
  )
}

// ── Página principal ────────────────────────────────────────────────────────────
export default function WhatsAppGroupsPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('todos')
  const [sortBy, setSortBy] = useState<SortBy>('favoritos')
  const [page, setPage] = useState(0)
  const [quickSendGroup, setQuickSendGroup] = useState<DbWhatsappGroup | null>(null)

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

  // Fase 2, Bloco 4 (Task 5): grupo de WhatsApp nunca funciona com a API
  // oficial da Meta (Cloud API não tem conceito de grupo) -- instância Meta
  // nunca deveria aparecer aqui, só causaria envio pra grupo falhando
  // silenciosamente (achado real, macro plano da Fase 2, achado #5).
  const connectedInstances = useMemo(
    () => instances.filter(i => i.status === 'connected' && i.provider !== 'meta_official'),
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
        .limit(2000) // explícito — evita o teto default de 1000 linhas do PostgREST
      if (error) throw error
      return (data ?? []) as DbWhatsappGroup[]
    },
    enabled: !!org?.id && !!activeInstanceId,
  })

  // Contador de campanhas + último disparo por grupo — mesma chave usada no
  // detalhe (WhatsAppGroupDetail.tsx), então navegar reaproveita o cache.
  const { data: statsRows = [] } = useQuery<WhatsappGroupCampaignStats[]>({
    queryKey: ['whatsapp-group-stats', activeInstanceId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('whatsapp_group_campaign_stats', {
        p_instance_id: activeInstanceId!,
      })
      if (error) throw error
      return (data ?? []) as WhatsappGroupCampaignStats[]
    },
    enabled: !!activeInstanceId,
  })
  const statsByJid = useMemo(() => {
    const map = new Map<string, WhatsappGroupCampaignStats>()
    for (const s of statsRows) map.set(s.group_jid, s)
    return map
  }, [statsRows])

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

  // Realtime: catálogo de grupos (favoritado/sincronizado por outro membro da
  // equipe) e contador de campanhas (novo disparo pra grupo em outra aba/sessão).
  useEffect(() => {
    if (!org?.id || !activeInstanceId) return
    const channel = supabase
      .channel(`whatsapp-groups-${org.id}-${activeInstanceId}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'whatsapp_groups',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        const updated = payload.new as DbWhatsappGroup
        qc.setQueryData<DbWhatsappGroup[]>(['whatsapp-groups', activeInstanceId], old =>
          old ? old.map(g => g.id === updated.id ? { ...g, ...updated } : g) : old
        )
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'whatsapp_groups',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-groups', activeInstanceId] })
      })
      .on('postgres_changes', {
        event: 'DELETE',
        schema: 'public',
        table: 'whatsapp_groups',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        const deletedId = (payload.old as { id?: string }).id
        if (!deletedId) return
        qc.setQueryData<DbWhatsappGroup[]>(['whatsapp-groups', activeInstanceId], old =>
          old ? old.filter(g => g.id !== deletedId) : old
        )
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'campaign_recipients',
        filter: 'recipient_type=eq.wa_group',
      }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', activeInstanceId] })
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'campaign_recipients',
        filter: 'recipient_type=eq.wa_group',
      }, () => {
        qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', activeInstanceId] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, activeInstanceId, qc])

  // Achado 15.8: um grupo "somente admins" (is_announce) ainda pode ser
  // postado pelo chip conectado SE ele for admin desse grupo específico —
  // o filtro antigo usava só is_announce e escondia grupos válidos (chip é
  // admin) e deixava passar grupos inválidos (chip não é admin, mas o grupo
  // não é announce). Mesma lógica já usada em CampaignCreateModal.tsx.
  const connectedPhone = instances.find(i => i.id === activeInstanceId)?.phone_number
  const canPostToGroup = (g: DbWhatsappGroup) =>
    !g.is_announce || (!!connectedPhone && g.admins.some(a => a.jid.split('@')[0] === connectedPhone))

  // Busca → filtro rápido → ordenação, tudo client-side (dados já carregados).
  const filteredSorted = useMemo(() => {
    let list = groups
    const q = search.trim().toLowerCase()
    if (q) list = list.filter(g => g.name.toLowerCase().includes(q))

    switch (quickFilter) {
      case 'favoritos': list = list.filter(g => g.is_favorite); break
      case 'posso_postar': list = list.filter(canPostToGroup); break
      case 'com_campanhas': list = list.filter(g => (statsByJid.get(g.group_jid)?.campaign_count ?? 0) > 0); break
      case 'sem_campanhas': list = list.filter(g => (statsByJid.get(g.group_jid)?.campaign_count ?? 0) === 0); break
    }

    const sorted = [...list]
    switch (sortBy) {
      case 'participantes':
        sorted.sort((a, b) => (b.participant_count ?? 0) - (a.participant_count ?? 0))
        break
      case 'campanhas':
        sorted.sort((a, b) => (statsByJid.get(b.group_jid)?.campaign_count ?? 0) - (statsByJid.get(a.group_jid)?.campaign_count ?? 0))
        break
      case 'recente': {
        const time = (jid: string) => {
          const t = statsByJid.get(jid)?.last_sent_at
          return t ? new Date(t).getTime() : 0
        }
        sorted.sort((a, b) => time(b.group_jid) - time(a.group_jid))
        break
      }
      case 'favoritos':
      default:
        sorted.sort((a, b) => {
          if (a.is_favorite !== b.is_favorite) return a.is_favorite ? -1 : 1
          return a.name.localeCompare(b.name)
        })
    }
    return sorted
  }, [groups, search, quickFilter, sortBy, statsByJid, connectedPhone])

  const totalPages = Math.max(1, Math.ceil(filteredSorted.length / PAGE_SIZE))
  // Deriva a página válida durante o render (não só via efeito) — cobre também
  // encolhimentos de `filteredSorted` vindos de `groups`/`statsByJid` mudando
  // sem que search/quickFilter/sortBy/activeInstanceId mudem (ex: resync).
  const safePage = Math.min(page, totalPages - 1)
  const pageItems = filteredSorted.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)

  // Reseta a página quando busca/filtro/ordenação/instância mudam — senão o
  // usuário pode ficar "presa" numa página que não existe mais no resultado novo.
  useEffect(() => { setPage(0) }, [search, quickFilter, sortBy, activeInstanceId])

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
              aria-pressed={activeInstanceId === inst.id}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                activeInstanceId === inst.id
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-card text-muted-foreground border-border hover:text-foreground'
              }`}
            >
              {getWaInstanceDisplayName(inst)}
            </button>
          ))}
        </div>
      )}

      {!isLoading && groups.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Buscar grupo..."
              aria-label="Buscar grupo"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-input bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue"
            />
          </div>
          <CustomSelect
            value={sortBy}
            onValueChange={v => setSortBy(v as SortBy)}
            options={SORT_OPTIONS}
            size="sm"
            className="w-auto min-w-[170px]"
          />
          <div className="flex items-center gap-1.5 flex-wrap">
            {QUICK_FILTERS.map(f => (
              <button
                key={f.value}
                onClick={() => setQuickFilter(f.value)}
                aria-pressed={quickFilter === f.value}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                  quickFilter === f.value
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-card text-muted-foreground border-border hover:text-foreground'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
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
      ) : filteredSorted.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-3">
            <MagnifyingGlass size={28} className="text-muted-foreground/40" />
          </div>
          <h3 className="text-base font-semibold text-foreground">Nenhum grupo encontrado</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-sm">
            Ajuste a busca ou os filtros para ver outros grupos.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {pageItems.map(g => (
              <GroupCard
                key={g.id}
                group={g}
                stats={statsByJid.get(g.group_jid)}
                onToggleFavorite={group => favoriteMutation.mutate(group)}
                isToggling={favoriteMutation.isPending && favoriteMutation.variables?.id === g.id}
                onQuickSend={setQuickSendGroup}
              />
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between px-1">
              <span className="text-xs text-muted-foreground">
                {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, filteredSorted.length)} de {filteredSorted.length}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline" size="sm" className="h-8 w-8 p-0"
                  disabled={safePage === 0}
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                >
                  <CaretLeft size={13} />
                </Button>
                <Button
                  variant="outline" size="sm" className="h-8 w-8 p-0"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                >
                  <CaretRight size={13} />
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {quickSendGroup && (
        <CampaignCreateModal
          fullScreen
          prefill={{
            channel: 'whatsapp',
            whatsapp_instance_id: quickSendGroup.instance_id,
            campaign_type: 'marketing',
            initialWaGroups: [{ id: quickSendGroup.id, jid: quickSendGroup.group_jid, name: quickSendGroup.name }],
          }}
          onClose={() => setQuickSendGroup(null)}
          onSuccess={() => {
            qc.invalidateQueries({ queryKey: ['whatsapp-group-stats', activeInstanceId] })
            setQuickSendGroup(null)
          }}
        />
      )}
    </div>
  )
}
