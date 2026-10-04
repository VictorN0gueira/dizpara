import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { snapCenterToCursor } from '@dnd-kit/modifiers'
import { useState } from 'react'
import { useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { toast } from 'sonner'
import { KanbanColumn } from './KanbanColumn'
import { KanbanCardOverlay } from './KanbanCard'
import { supabase } from '@/shared/lib/supabase'
import type { DbLead, DbOrgMember } from '@/shared/types/database'

export interface PipelineStage {
  // Pipeline dinâmico (migration 546/547): status deixa de ser só um dos 4
  // valores fixos -- pode ser o slug de um estágio CUSTOMIZADO da org.
  status: string
  label: string
  color: string
  position: number
  is_system?: boolean
  kind?: 'entrada' | 'em_andamento' | 'ganho' | 'perda' | null
  deleted_at?: string | null
}

interface KanbanBoardProps {
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  teamMembers: DbOrgMember[]
  onCardClick: (lead: DbLead) => void
  onEditLead: (lead: DbLead) => void
  onAddLead: (status: string) => void
  selectedIds: Set<string>
  onSelect: (leadId: string, shiftKey: boolean, orderedIds: string[]) => void
}

export function KanbanBoard({
  stages, orgId, search, tagFilter, minScore, teamMembers, onCardClick, onEditLead, onAddLead,
  selectedIds, onSelect,
}: KanbanBoardProps) {
  const qc = useQueryClient()
  const [activeLead, setActiveLead]     = useState<DbLead | null>(null)
  const [activeColor, setActiveColor]   = useState('#09C0E0')

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  )

  function handleDragStart(event: DragStartEvent) {
    const lead = event.active.data.current?.lead as DbLead | undefined
    if (!lead) return
    setActiveLead(lead)
    const stage = stages.find(s => s.status === lead.status)
    if (stage) setActiveColor(stage.color)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    setActiveLead(null)

    if (!over) return

    const lead = active.data.current?.lead as DbLead | undefined
    if (!lead) return

    const newStatus = over.id as string
    if (!stages.find(s => s.status === newStatus)) return
    if (newStatus === lead.status) return

    type ColPage = { leads: DbLead[]; total: number }
    type ColData = InfiniteData<ColPage>

    const oldKey = ['pipeline', orgId, lead.status, search, tagFilter, minScore]
    const newKey = ['pipeline', orgId, newStatus,   search, tagFilter, minScore]

    // Cancela qualquer refetch em andamento para não sobrescrever o optimistic
    await qc.cancelQueries({ queryKey: oldKey })
    await qc.cancelQueries({ queryKey: newKey })

    // Snapshot para rollback em caso de erro
    const snapOld = qc.getQueryData<ColData>(oldKey)
    const snapNew = qc.getQueryData<ColData>(newKey)

    // Atualiza cache local instantaneamente — sem round-trip de rede
    qc.setQueryData<ColData>(oldKey, old => {
      if (!old) return old
      return {
        ...old,
        pages: old.pages.map((p, i) => ({
          ...p,
          leads: p.leads.filter(l => l.id !== lead.id),
          total: i === 0 ? Math.max(0, p.total - 1) : p.total,
        })),
      }
    })

    qc.setQueryData<ColData>(newKey, old => {
      const moved = { ...lead, status: newStatus }
      // Inicializa cache da coluna de destino se estiver vazia (sem cache anterior)
      if (!old) {
        return { pages: [{ leads: [moved], total: 1 }], pageParams: [0] }
      }
      return {
        ...old,
        pages: old.pages.map((p, i) =>
          i === 0
            ? { leads: [moved, ...p.leads], total: p.total + 1 }
            : p
        ),
      }
    })

    try {
      // Compare-and-swap: só move se o status no banco ainda for o que víamos
      // quando o drag começou. Sem isso, dois usuários movendo o mesmo lead
      // quase ao mesmo tempo resultava em "last write wins" silencioso — o
      // segundo UPDATE sempre "ganhava" sem nenhum aviso, mesmo sobrescrevendo
      // uma decisão de outro usuário tomada segundos antes.
      const { data: updated, error } = await supabase
        .from('leads')
        .update({ status: newStatus })
        .eq('id', lead.id)
        .eq('org_id', orgId)
        .eq('status', lead.status)
        .select('id')
      if (error) throw error
      if (!updated || updated.length === 0) {
        // 0 linhas afetadas = outro usuário já mudou o status deste lead entre
        // o carregamento e este drag. Desfaz o optimistic e busca o estado real.
        qc.setQueryData(oldKey, snapOld)
        qc.setQueryData(newKey, snapNew)
        qc.invalidateQueries({ queryKey: ['pipeline', orgId] })
        toast.warning('Este lead já foi movido por outra pessoa — atualizando o quadro.')
        return
      }
      // Sincroniza com o servidor em background após sucesso
      qc.invalidateQueries({ queryKey: ['pipeline', orgId, lead.status] })
      qc.invalidateQueries({ queryKey: ['pipeline', orgId, newStatus] })
      // Invalida lista de leads para manter consistência com Leads.tsx
      qc.invalidateQueries({ queryKey: ['leads'] })
    } catch {
      // Rollback: restaura snapshots e mostra erro
      qc.setQueryData(oldKey, snapOld)
      qc.setQueryData(newKey, snapNew)
      toast.error('Erro ao mover lead. Tente novamente.')
    }
  }

  const sortedStages = [...stages].sort((a, b) => a.position - b.position)

  return (
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={() => setActiveLead(null)}>
      <div className="flex gap-3 h-full w-full">
        {sortedStages.map(stage => (
          <KanbanColumn
            key={stage.status}
            stage={stage}
            orgId={orgId}
            search={search}
            tagFilter={tagFilter}
            minScore={minScore}
            teamMembers={teamMembers}
            onCardClick={onCardClick}
            onEditLead={onEditLead}
            onAddLead={onAddLead}
            selectedIds={selectedIds}
            onSelect={onSelect}
          />
        ))}
      </div>

      <DragOverlay modifiers={[snapCenterToCursor]} dropAnimation={{ duration: 150, easing: 'ease' }}>
        {activeLead && (
          <KanbanCardOverlay lead={activeLead} stageColor={activeColor} />
        )}
      </DragOverlay>
    </DndContext>
  )
}
