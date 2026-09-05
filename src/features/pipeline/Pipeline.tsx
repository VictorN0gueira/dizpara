import { useState, useEffect, useCallback } from 'react'
import { useQueryClient, useQuery, useMutation, useInfiniteQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LeadScoreBadge } from '@/features/leads/components/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter, LeadAvatar, AiQualifierBadge, LeadQualitySignals, LeadScoreBar, CardQuickActions, SelectCheckbox } from '@/features/pipeline/components/LeadCardParts'
import { MemberAvatar } from '@/shared/ui/MemberAvatar'
import { useTeamMembers } from '@/shared/hooks/useTeamMembers'
import { useLeadFavorite } from '@/shared/hooks/useLeadFavorite'
import { useLeadSelection } from '@/shared/hooks/useLeadSelection'
import { MagnifyingGlass, Gear, UserPlus, X, Tag as TagIcon, Trash } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'
import { CustomSelect, type SelectOption } from '@/shared/ui/custom-select'
import { KanbanBoard, type PipelineStage } from '@/features/pipeline/components/KanbanBoard'
import { DEFAULT_PIPELINE_STAGES } from '@/features/pipeline/components/pipelineDefaults'
import { PipelineStagesSheet } from '@/features/pipeline/components/PipelineStagesSheet'
import { LeadDetailModal } from '@/features/leads/components/LeadDetailModal'
import { LeadFormModal } from '@/features/leads/components/LeadFormModal'
import { useOrg } from '@/app/providers/OrgContext'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { supabase } from '@/shared/lib/supabase'
import { fetchAllOrgTags } from '@/shared/lib/tags'
import type { DbLead, DbOrgMember, LeadStatus } from '@/shared/types/database'
import { invalidateLeads } from '@/shared/lib/invalidate'

const DEFAULT_STAGES = DEFAULT_PIPELINE_STAGES

const SCORE_OPTIONS: SelectOption[] = [
  { value: '0',  label: 'Score: todos' },
  { value: '50', label: 'Score ≥ 50' },
  { value: '71', label: '🔥 Só quentes (≥71)' },
]

// â”€â”€ Mobile: coluna ativa do pipeline como lista â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface MobilePipelineColumnProps {
  stage: PipelineStage
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  teamMembers: DbOrgMember[]
  onCardClick: (lead: DbLead) => void
  onEditLead: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
  onMove: (lead: DbLead, newStatus: LeadStatus) => void
  selectedIds: Set<string>
  onSelect: (leadId: string, shiftKey: boolean, orderedIds: string[]) => void
}

function MobilePipelineColumn({
  stage, stages, orgId, search, tagFilter, minScore, teamMembers,
  onCardClick, onEditLead, onAddLead, onMove, selectedIds, onSelect,
}: MobilePipelineColumnProps) {
  const [movingLeadId, setMovingLeadId] = useState<string | null>(null)
  const { isFavorited, toggleFavorite, isTogglingFavorite } = useLeadFavorite()

  const handleMove = async (lead: DbLead, newStatus: LeadStatus) => {
    if (movingLeadId) return
    setMovingLeadId(lead.id)
    try { await onMove(lead, newStatus) }
    finally { setMovingLeadId(null) }
  }

  // Mesmo tamanho de página do desktop (KanbanColumn.tsx) — antes era um
  // .limit(50) fixo sem paginação: estágios com mais de 50 leads ficavam com
  // o resto inacessível no mobile, sem nenhuma indicação de que faltava algo.
  const MOBILE_PAGE_SIZE = 30

  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['pipeline-mobile', orgId, stage.status, search, tagFilter, minScore],
    queryFn: async ({ pageParam = 0 }) => {
      let q = supabase
        .from('leads')
        .select('*', { count: 'exact' })
        .eq('org_id', orgId)
        .eq('status', stage.status)
        // Mesmo filtro do Leads.tsx / KanbanColumn.tsx: oportunidades do Radar
        // ainda pendentes ou recusadas não são leads de verdade.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .order('created_at', { ascending: false })
        .range(pageParam * MOBILE_PAGE_SIZE, pageParam * MOBILE_PAGE_SIZE + MOBILE_PAGE_SIZE - 1)
      if (search) q = q.ilike('name', `%${search}%`)
      if (tagFilter && tagFilter !== 'all') q = q.contains('tags', [tagFilter])
      if (minScore > 0) q = q.gte('lead_score', minScore)
      const { data, count, error } = await q
      if (error) throw error
      return { leads: (data ?? []) as DbLead[], total: count ?? 0 }
    },
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.leads.length === MOBILE_PAGE_SIZE ? all.length : undefined,
    enabled: !!orgId,
  })

  const leads = data?.pages.flatMap(p => p.leads) ?? []
  const total = data?.pages[0]?.total ?? 0
  const prevStage = stages.find(s => s.position === stage.position - 1)
  const nextStage = stages.find(s => s.position === stage.position + 1)

  if (isLoading) {
    return (
      <div className="space-y-2">
        {[...Array(3)].map((_, i) => (
          <div key={i} className="h-[150px] rounded-xl bg-muted/40 animate-pulse" />
        ))}
      </div>
    )
  }

  const orderedIds = leads.map(l => l.id)

  return (
    <div className="space-y-2">
      {leads.map((lead) => {
        const assignedMember = teamMembers.find(m => m.id === lead.assigned_to) ?? null
        const isSelected = selectedIds.has(lead.id)
        return (
        <div
          key={lead.id}
          className={cn(
            'bg-card border rounded-xl p-4 shadow-sm space-y-2',
            isSelected && 'border-brand-blue ring-1 ring-brand-blue/40'
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <SelectCheckbox checked={isSelected} onSelect={shiftKey => onSelect(lead.id, shiftKey, orderedIds)} />
              <LeadAvatar photoUrl={lead.photo_url} name={lead.name} size={24} />
              <button
                onClick={() => onCardClick(lead)}
                className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[140px]"
              >
                {lead.name}
              </button>
              <AiQualifierBadge aiNotes={lead.ai_notes} />
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {assignedMember && (
                <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
              )}
              <LeadScoreBadge score={lead.lead_score} size="sm" />
            </div>
          </div>
          <SourceBadge source={lead.source} />
          <LeadQualitySignals lead={lead} />
          <LeadContactInfo lead={lead} />
          <CardQuickActions
            lead={lead}
            onEdit={() => onEditLead(lead)}
            onDetails={() => onCardClick(lead)}
            onToggleFavorite={() => toggleFavorite(lead.id)}
            isFavorited={isFavorited(lead.id)}
            isTogglingFavorite={isTogglingFavorite(lead.id)}
          />
          <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
          <LeadScoreBar score={lead.lead_score} />
          <div className="flex gap-2 pt-1">
            {prevStage && (
              <button
                onClick={() => handleMove(lead, prevStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-muted text-muted-foreground hover:bg-muted/70 transition-colors"
              >
                ← {prevStage.label}
              </button>
            )}
            {nextStage && (
              <button
                onClick={() => handleMove(lead, nextStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 hover:bg-green-200 dark:hover:bg-green-950/60 transition-colors"
              >
                {nextStage.label} →
              </button>
            )}
          </div>
        </div>
        )
      })}

      {leads.length === 0 && (
        <div className="text-center py-8 px-4">
          <UserPlus size={24} className="text-muted-foreground/40 mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">Nenhum lead nesta etapa</p>
        </div>
      )}

      {hasNextPage && (
        <button
          onClick={() => fetchNextPage()}
          disabled={isFetchingNextPage}
          className="w-full text-xs font-semibold py-2.5 rounded-xl bg-muted/60 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
        >
          {isFetchingNextPage ? 'Carregando…' : `Carregar mais (${leads.length} de ${total})`}
        </button>
      )}

      <button
        onClick={() => onAddLead(stage.status)}
        className="w-full border border-dashed border-border rounded-xl py-3 text-sm text-muted-foreground hover:border-brand-cyan hover:text-brand-cyan transition-colors"
      >
        + Adicionar lead
      </button>
    </div>
  )
}

export default function Pipeline() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const { data: teamMembers = [] } = useTeamMembers()

  const [search, setSearch]           = useState('')
  const [debouncedSearch, setDebounced] = useState('')
  const [tagFilter, setTagFilter]     = useState('all')
  const [minScore, setMinScore]       = useState('0')
  const [stagesOpen, setStagesOpen]   = useState(false)
  const [viewingLead, setViewingLead] = useState<DbLead | null>(null)
  const [editingLead, setEditingLead] = useState<DbLead | null>(null)
  const [newLeadStatus, setNewLeadStatus] = useState<LeadStatus | null>(null)
  const [activeTab, setActiveTab]     = useState<LeadStatus>('novo')
  const [tagInputOpen, setTagInputOpen] = useState(false)
  const [bulkTagInput, setBulkTagInput] = useState('')

  const { selectedIds, selectWithRange, clear: clearSelection } = useLeadSelection()
  const { confirm, dialog } = useAlertDialog()

  function invalidatePipelineColumns() {
    invalidateLeads(qc)
    qc.invalidateQueries({ queryKey: ['pipeline', org?.id] })
    qc.invalidateQueries({ queryKey: ['pipeline-mobile', org?.id] })
  }

  // Mesmo teto das RPCs de tag em massa (108_bulk_tag_limits.sql) — mover/atribuir/
  // excluir em massa iam direto pro update/delete sem nenhum cap de tamanho.
  const BULK_ACTION_MAX = 200
  function checkBulkCap(size: number): boolean {
    if (size > BULK_ACTION_MAX) {
      toast.error(`Selecione no máximo ${BULK_ACTION_MAX} leads por operação (${size} selecionados)`)
      return false
    }
    return true
  }

  const bulkMoveMutation = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: LeadStatus }) => {
      // Fase 8 da mega-auditoria (MÉDIO, defesa em profundidade): RLS já
      // impede isso hoje (confirmado ao vivo), mas as outras mutations desta
      // tela (KanbanBoard.tsx) já incluem org_id explícito — alinha aqui.
      const { error } = await supabase.from('leads').update({ status }).in('id', ids).eq('org_id', org!.id)
      if (error) throw error
    },
    onSuccess: () => { clearSelection(); invalidatePipelineColumns(); toast.success('Leads movidos') },
    onError: () => toast.error('Erro ao mover leads'),
  })

  const bulkAssignMutation = useMutation({
    mutationFn: async ({ ids, memberId }: { ids: string[]; memberId: string | null }) => {
      const { error } = await supabase.from('leads').update({ assigned_to: memberId }).in('id', ids).eq('org_id', org!.id)
      if (error) throw error
    },
    onSuccess: () => { clearSelection(); invalidatePipelineColumns(); toast.success('Responsável atualizado') },
    onError: () => toast.error('Erro ao atribuir leads'),
  })

  const bulkTagMutation = useMutation({
    mutationFn: async ({ ids, tags }: { ids: string[]; tags: string[] }) => {
      const { error } = await supabase.rpc('bulk_add_tags', { p_lead_ids: ids, p_tags: tags })
      if (error) throw error
    },
    onSuccess: () => { clearSelection(); invalidatePipelineColumns(); toast.success('Tags adicionadas') },
    onError: () => toast.error('Erro ao etiquetar leads'),
  })

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await supabase.from('leads').delete().in('id', ids).eq('org_id', org!.id)
      if (error) throw error
    },
    onSuccess: () => { clearSelection(); invalidatePipelineColumns(); toast.success('Leads excluídos') },
    onError: () => toast.error('Erro ao excluir leads'),
  })

  function handleBulkDelete() {
    if (!checkBulkCap(selectedIds.size)) return
    confirm({
      title: `Excluir ${selectedIds.size} lead${selectedIds.size > 1 ? 's' : ''}?`,
      description: 'Essa ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      variant: 'destructive',
      onConfirm: () => bulkDeleteMutation.mutate(Array.from(selectedIds)),
    })
  }

  function handleBulkTagSubmit() {
    const tags = bulkTagInput.split(',').map(t => t.trim()).filter(Boolean)
    if (tags.length === 0) return
    bulkTagMutation.mutate({ ids: Array.from(selectedIds), tags })
    setBulkTagInput('')
    setTagInputOpen(false)
  }

  const moveLead = useCallback(async (lead: DbLead, newStatus: LeadStatus) => {
    const oldStatus = lead.status
    // Fase 8 da mega-auditoria: org_id explícito (defesa em profundidade,
    // RLS já cobre) + compare-and-swap (.eq('status', lead.status)) — mesmo
    // padrão já usado em KanbanBoard.tsx (desktop) pra evitar "last write
    // wins" silencioso quando dois usuários movem o mesmo lead quase ao
    // mesmo tempo. Esse handler mobile nunca tinha essa proteção.
    const { data: updated, error } = await supabase
      .from('leads')
      .update({ status: newStatus })
      .eq('id', lead.id)
      .eq('org_id', org!.id)
      .eq('status', lead.status)
      .select('id')
    if (error) {
      // Sem isso, o card "voltava" silenciosamente pra coluna original em
      // falha de RLS/rede — o invalidateQueries refaz o fetch e reverte a
      // UI sem nenhuma explicação pro usuário.
      toast.error('Não foi possível mover o lead. Tente novamente.')
    } else if (!updated || updated.length === 0) {
      toast.warning('Este lead já foi movido por outra pessoa — atualizando o quadro.')
    }
    invalidateLeads(qc)
    // Invalida as colunas afetadas especificamente — este handler é usado pela
    // coluna mobile (queryKey 'pipeline-mobile'), não pela desktop ('pipeline').
    // Invalida os dois prefixos pra cobrir qualquer chamador futuro também.
    qc.invalidateQueries({ queryKey: ['pipeline', org?.id, oldStatus] })
    qc.invalidateQueries({ queryKey: ['pipeline', org?.id, newStatus] })
    qc.invalidateQueries({ queryKey: ['pipeline-mobile', org?.id, oldStatus] })
    qc.invalidateQueries({ queryKey: ['pipeline-mobile', org?.id, newStatus] })
  }, [qc, org?.id])

  // Debounce busca
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300)
    return () => clearTimeout(t)
  }, [search])

  // Supabase Realtime — invalidação seletiva por coluna afetada, pra TODA a org
  // (move/edita/exclui em qualquer sessão da mesma org atualiza as outras sem refresh)
  useEffect(() => {
    if (!org?.id) return
    // Verdadeira reconexão (depois de CHANNEL_ERROR/TIMED_OUT/CLOSED) dispara um
    // segundo SUBSCRIBED — só nesse caso reconciliamos, pra não duplicar o fetch
    // inicial que cada coluna já faz sozinha ao montar.
    let hasSubscribedBefore = false
    const channel = supabase
      .channel(`pipeline-rt-${org.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leads', filter: `org_id=eq.${org.id}` },
        (payload) => {
          // Atualiza o modal de detalhe aberto imediatamente, sem esperar o refetch
          // da coluna — mesmo padrão do Leads.tsx (Pipeline.tsx não tinha isso).
          if (payload.eventType === 'UPDATE' && payload.new && 'id' in payload.new) {
            const updated = payload.new as Partial<DbLead> & { id: string }
            setViewingLead(prev => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
          }
          const oldStatus = (payload.old as Partial<DbLead>)?.status
          const newStatus = (payload.new as Partial<DbLead>)?.status
          // Com REPLICA IDENTITY FULL (migration 059) oldStatus sempre vem preenchido
          // em UPDATE e DELETE — cobre mover, editar (sem trocar status) e excluir.
          // Invalida a coluna de origem (status atual ou antigo), sempre, nas duas
          // famílias de query (desktop paginado + mobile simples).
          if (oldStatus) {
            qc.invalidateQueries({ queryKey: ['pipeline', org.id, oldStatus] })
            qc.invalidateQueries({ queryKey: ['pipeline-mobile', org.id, oldStatus] })
          } else {
            // Fallback: INSERT ou REPLICA IDENTITY não propagou — invalida tudo
            qc.invalidateQueries({ queryKey: ['pipeline', org.id] })
            qc.invalidateQueries({ queryKey: ['pipeline-mobile', org.id] })
          }
          // Se o status mudou, invalida também a coluna de destino
          if (newStatus && newStatus !== oldStatus) {
            qc.invalidateQueries({ queryKey: ['pipeline', org.id, newStatus] })
            qc.invalidateQueries({ queryKey: ['pipeline-mobile', org.id, newStatus] })
          }
        }
      )
      .on(
        // Fase 9 da auditoria: pipeline_stages ficava fora da subscription —
        // renomear/reordenar/recolorir coluna só aparecia pra outras sessões
        // depois de staleTime (60s) expirar. Mesmo canal já aberto pra leads,
        // só mais um listener.
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pipeline_stages', filter: `org_id=eq.${org.id}` },
        () => qc.invalidateQueries({ queryKey: ['pipeline-stages', org.id] }),
      )
      .subscribe((status) => {
        if (status !== 'SUBSCRIBED') return
        if (hasSubscribedBefore) {
          // Reconectou depois de cair — pode ter perdido eventos durante o gap
          qc.invalidateQueries({ queryKey: ['pipeline', org.id] })
          qc.invalidateQueries({ queryKey: ['pipeline-mobile', org.id] })
        }
        hasSubscribedBefore = true
      })
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  // Stages com fallback para defaults
  const { data: stages } = useQuery<PipelineStage[]>({
    queryKey: ['pipeline-stages', org?.id],
    queryFn: async () => {
      if (!org?.id) return DEFAULT_STAGES
      const { data } = await supabase
        .from('pipeline_stages')
        .select('*')
        .eq('org_id', org.id)
        .order('position')
      const rows = (data ?? []) as PipelineStage[]
      return DEFAULT_STAGES.map(d => rows.find(r => r.status === d.status) ?? d)
    },
    enabled: !!org?.id,
    // Sem initialData: com staleTime>0, initialData marca a query como "fresca"
    // e o fetch real nunca dispara no mount — labels/cores/ordem customizados
    // ficavam invisíveis por até 60s após todo reload. Os usos de `stages`
    // já fazem `?? DEFAULT_STAGES`, então o fallback síncrono continua igual
    // enquanto carrega; só o refetch deixa de ser bloqueado.
    staleTime: 60_000,
  })

  // A query acima sempre devolve na ordem fixa de DEFAULT_STAGES — reordenar
  // pela Fase 5 (PipelineStagesSheet) muda position, não a ordem do array.
  const orderedStages = [...(stages ?? DEFAULT_STAGES)].sort((a, b) => a.position - b.position)

  // Tags para o filtro
  const { data: allTags } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: fetchAllOrgTags,
    enabled: !!org?.id,
  })

  const tagOptions: SelectOption[] = [
    { value: 'all', label: 'Todas as tags' },
    ...(allTags ?? []).map(t => ({ value: t, label: t })),
  ]

  const handleCardClick = useCallback((lead: DbLead) => setViewingLead(lead), [])
  const handleAddLead   = useCallback((status: LeadStatus) => setNewLeadStatus(status), [])

  function handleLeadSaved() {
    invalidateLeads(qc)
    qc.invalidateQueries({ queryKey: ['pipeline', org?.id] })
  }

  if (!org) return null

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      {/* Header */}
      <div className="flex-none px-6 pt-6 pb-4 border-b border-border/60">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-foreground">Pipeline</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Arraste leads entre etapas ou use automações para mover automaticamente
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Busca */}
            <div className="relative">
              <MagnifyingGlass
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                placeholder="Buscar lead…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 h-8 w-44 text-sm"
              />
            </div>

            {/* Tag filter */}
            {allTags && allTags.length > 0 && (
              <CustomSelect
                value={tagFilter}
                onValueChange={setTagFilter}
                options={tagOptions}
                size="sm"
                className="w-36"
              />
            )}

            {/* Score filter */}
            <CustomSelect
              value={minScore}
              onValueChange={setMinScore}
              options={SCORE_OPTIONS}
              size="sm"
              className="w-40"
            />

            {/* Configurar colunas — 143_email_configs_pipeline_stages_admin_only.sql
                restringe INSERT/UPDATE/DELETE de pipeline_stages a admin/owner no banco;
                sem esse gate, member abria o painel e só descobria a restrição ao salvar,
                com um erro genérico. */}
            {isAdmin && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => setStagesOpen(true)}
              >
                <Gear size={14} />
                Colunas
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Barra de ações em massa */}
      {selectedIds.size > 0 && (
        <div className="flex-none px-6 py-2 border-b border-border/60 bg-primary/5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-primary">
              {selectedIds.size} selecionado{selectedIds.size > 1 ? 's' : ''}
            </span>
            <div className="flex gap-1 flex-wrap items-center">
              {orderedStages.map(s => (
                <Button
                  key={s.status}
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => { if (checkBulkCap(selectedIds.size)) bulkMoveMutation.mutate({ ids: Array.from(selectedIds), status: s.status }) }}
                >
                  {s.label}
                </Button>
              ))}

              {tagInputOpen ? (
                <div className="flex items-center gap-1">
                  <Input
                    value={bulkTagInput}
                    onChange={e => setBulkTagInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleBulkTagSubmit()
                      if (e.key === 'Escape') setTagInputOpen(false)
                    }}
                    placeholder="tag1, tag2…"
                    aria-label="Tags a adicionar"
                    className="h-7 text-xs w-40"
                    autoFocus
                  />
                  <Button size="sm" className="h-7 text-xs" onClick={handleBulkTagSubmit}>Aplicar</Button>
                </div>
              ) : (
                <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setTagInputOpen(true)}>
                  <TagIcon size={12} /> Etiquetar
                </Button>
              )}

              {isAdmin && (
                <CustomSelect
                  value=""
                  onValueChange={v => { if (checkBulkCap(selectedIds.size)) bulkAssignMutation.mutate({ ids: Array.from(selectedIds), memberId: v === 'unassign' ? null : v }) }}
                  options={[{ value: 'unassign', label: 'Sem atribuição' }, ...teamMembers.map(m => ({ value: m.id, label: m.name }))]}
                  placeholder="Atribuir para…"
                  size="sm"
                  className="w-40"
                />
              )}

              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1 text-destructive hover:text-destructive"
                onClick={handleBulkDelete}
              >
                <Trash size={12} /> Excluir
              </Button>
            </div>

            <button
              onClick={clearSelection}
              title="Limpar seleção"
              aria-label="Limpar seleção"
              className="ml-auto text-muted-foreground hover:text-foreground"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Mobile board: tabs por coluna (< 1024px) */}
      <div className="lg:hidden flex-1 flex flex-col min-h-0">
        {/* Tabs de coluna */}
        <div className="flex gap-1.5 overflow-x-auto px-4 py-2.5 border-b border-border/60 flex-shrink-0 scrollbar-none">
          {orderedStages.map((stage) => {
            const isActive = activeTab === stage.status
            return (
              <button
                key={stage.status}
                onClick={() => setActiveTab(stage.status)}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors flex-shrink-0',
                  isActive ? 'text-white' : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
                style={isActive ? { backgroundColor: stage.color } : undefined}
              >
                <span style={{ color: isActive ? 'white' : stage.color, fontSize: 8 }}>●</span>
                {stage.label}
              </button>
            )
          })}
        </div>
        {/* Conteúdo da coluna ativa */}
        <div className="flex-1 overflow-y-auto px-4 py-3">
          <MobilePipelineColumn
            stage={(stages ?? DEFAULT_STAGES).find(s => s.status === activeTab) ?? DEFAULT_STAGES[0]}
            stages={stages ?? DEFAULT_STAGES}
            orgId={org.id}
            search={debouncedSearch}
            tagFilter={tagFilter === 'all' ? '' : tagFilter}
            minScore={Number(minScore)}
            teamMembers={teamMembers}
            onCardClick={handleCardClick}
            onEditLead={setEditingLead}
            onAddLead={handleAddLead}
            onMove={moveLead}
            selectedIds={selectedIds}
            onSelect={selectWithRange}
          />
        </div>
      </div>

      {/* Desktop board: kanban horizontal (â‰¥ 1024px) */}
      <div className="hidden lg:block flex-1 min-h-0 overflow-x-auto px-4 py-3">
        <KanbanBoard
          stages={stages ?? DEFAULT_STAGES}
          orgId={org.id}
          search={debouncedSearch}
          tagFilter={tagFilter === 'all' ? '' : tagFilter}
          minScore={Number(minScore)}
          teamMembers={teamMembers}
          onCardClick={handleCardClick}
          onEditLead={setEditingLead}
          onAddLead={handleAddLead}
          selectedIds={selectedIds}
          onSelect={selectWithRange}
        />
      </div>

      {/* Modal de detalhe do lead */}
      {viewingLead && (
        <LeadDetailModal
          lead={viewingLead}
          onClose={() => setViewingLead(null)}
          onEdit={() => {
            setEditingLead(viewingLead)
            setViewingLead(null)
          }}
        />
      )}

      {/* Modal de edição */}
      {editingLead && (
        <LeadFormModal
          lead={editingLead}
          onClose={() => setEditingLead(null)}
          onSuccess={() => {
            setEditingLead(null)
            handleLeadSaved()
          }}
        />
      )}

      {/* Modal de novo lead com status pré-definido */}
      {newLeadStatus && (
        <LeadFormModal
          defaultStatus={newLeadStatus}
          onClose={() => setNewLeadStatus(null)}
          onSuccess={() => {
            setNewLeadStatus(null)
            handleLeadSaved()
          }}
        />
      )}

      {/* Sheet de configuração de colunas */}
      <PipelineStagesSheet
        open={stagesOpen}
        onClose={() => setStagesOpen(false)}
        orgId={org.id}
      />

      {dialog}
    </div>
  )
}

