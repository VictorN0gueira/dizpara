import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { MagnifyingGlass, Gear } from '@phosphor-icons/react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { CustomSelect, type SelectOption } from '@/components/ui/custom-select'
import { KanbanBoard, type PipelineStage } from '@/components/features/pipeline/KanbanBoard'
import { PipelineStagesSheet } from '@/components/features/pipeline/PipelineStagesSheet'
import { LeadDetailModal } from '@/components/features/leads/LeadDetailModal'
import { LeadFormModal } from '@/components/features/leads/LeadFormModal'
import { useOrg } from '@/contexts/OrgContext'
import { supabase } from '@/lib/supabase'
import { fetchAllOrgTags } from '@/lib/tags'
import type { DbLead, LeadStatus } from '@/types/database'
import { invalidateLeads } from '@/lib/invalidate'

const DEFAULT_STAGES: PipelineStage[] = [
  { status: 'novo',       label: 'Novo',       color: '#09C0E0', position: 0 },
  { status: 'em_contato', label: 'Em Contato', color: '#008BFE', position: 1 },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2 },
  { status: 'descartado', label: 'Descartado', color: '#a1a1aa', position: 3 },
]

const SCORE_OPTIONS: SelectOption[] = [
  { value: '0',  label: 'Score: todos' },
  { value: '50', label: 'Score ≥ 50' },
  { value: '71', label: '🔥 Só quentes (≥71)' },
]

export default function Pipeline() {
  const { org } = useOrg()
  const navigate = useNavigate()
  const qc = useQueryClient()

  const [search, setSearch]           = useState('')
  const [debouncedSearch, setDebounced] = useState('')
  const [tagFilter, setTagFilter]     = useState('all')
  const [minScore, setMinScore]       = useState('0')
  const [stagesOpen, setStagesOpen]   = useState(false)
  const [viewingLead, setViewingLead] = useState<DbLead | null>(null)
  const [editingLead, setEditingLead] = useState<DbLead | null>(null)
  const [newLeadStatus, setNewLeadStatus] = useState<LeadStatus | null>(null)

  // Mobile redirect
  useEffect(() => {
    if (window.innerWidth < 768) navigate('/leads', { replace: true })
  }, [navigate])

  // Debounce busca
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300)
    return () => clearTimeout(t)
  }, [search])

  // Supabase Realtime — invalidação seletiva por coluna afetada
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`pipeline-rt-${org.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leads', filter: `org_id=eq.${org.id}` },
        (payload) => {
          const oldStatus = (payload.old as Partial<DbLead>)?.status
          const newStatus = (payload.new as Partial<DbLead>)?.status
          // Com REPLICA IDENTITY FULL (migration 059) oldStatus sempre vem preenchido.
          // Invalida a coluna de origem (status atual ou antigo), sempre.
          if (oldStatus) {
            qc.invalidateQueries({ queryKey: ['pipeline', org.id, oldStatus] })
          } else {
            // Fallback: invalida todas as colunas (REPLICA IDENTITY não propagou ainda)
            qc.invalidateQueries({ queryKey: ['pipeline', org.id] })
          }
          // Se o status mudou, invalida também a coluna de destino
          if (newStatus && newStatus !== oldStatus) {
            qc.invalidateQueries({ queryKey: ['pipeline', org.id, newStatus] })
          }
        }
      )
      .subscribe()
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
    initialData: DEFAULT_STAGES,
    staleTime: 60_000,
  })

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
    qc.invalidateQueries({ queryKey: ['pipeline'] })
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

            {/* Configurar colunas */}
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5"
              onClick={() => setStagesOpen(true)}
            >
              <Gear size={14} />
              Colunas
            </Button>
          </div>
        </div>
      </div>

      {/* Board */}
      <div className="flex-1 min-h-0 overflow-x-auto px-4 py-3">
        <KanbanBoard
          stages={stages ?? DEFAULT_STAGES}
          orgId={org.id}
          search={debouncedSearch}
          tagFilter={tagFilter === 'all' ? '' : tagFilter}
          minScore={Number(minScore)}
          onCardClick={handleCardClick}
          onAddLead={handleAddLead}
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
    </div>
  )
}
