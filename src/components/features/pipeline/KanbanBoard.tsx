import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { KanbanColumn } from './KanbanColumn'
import { KanbanCardOverlay } from './KanbanCard'
import { db } from '@/lib/supabase'
import type { DbLead, LeadStatus } from '@/types/database'

export interface PipelineStage {
  status: LeadStatus
  label: string
  color: string
  position: number
}

interface KanbanBoardProps {
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
}

export function KanbanBoard({
  stages, orgId, search, tagFilter, minScore, onCardClick, onAddLead,
}: KanbanBoardProps) {
  const qc = useQueryClient()
  const [activeId, setActiveId]         = useState<string | null>(null)
  const [activeLead, setActiveLead]     = useState<DbLead | null>(null)
  const [activeColor, setActiveColor]   = useState('#09C0E0')

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  )

  function handleDragStart(event: DragStartEvent) {
    const lead = event.active.data.current?.lead as DbLead | undefined
    if (!lead) return
    setActiveId(lead.id)
    setActiveLead(lead)
    const stage = stages.find(s => s.status === lead.status)
    if (stage) setActiveColor(stage.color)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    setActiveId(null)
    setActiveLead(null)

    if (!over) return

    const lead = active.data.current?.lead as DbLead | undefined
    if (!lead) return

    // Se solto sobre um card, over.id é o UUID do card → usar containerId da coluna
    // Se solto sobre a coluna vazia, over.id já é o status
    const targetColumn =
      (over.data.current?.sortable?.containerId as string | undefined) ??
      (over.id as string)
    const stageMatch = stages.find(s => s.status === targetColumn)
    if (!stageMatch) return
    const newStatus = stageMatch.status
    if (newStatus === lead.status) return

    // Optimistic: invalida ambas as colunas imediatamente
    qc.invalidateQueries({ queryKey: ['pipeline', orgId, lead.status] })
    qc.invalidateQueries({ queryKey: ['pipeline', orgId, newStatus] })

    try {
      const { error } = await db.from('leads').update({ status: newStatus }).eq('id', lead.id)
      if (error) throw error
    } catch {
      toast.error('Erro ao mover lead. Tente novamente.')
      // Reverte invalidando novamente para re-fetch
      qc.invalidateQueries({ queryKey: ['pipeline', orgId, lead.status] })
      qc.invalidateQueries({ queryKey: ['pipeline', orgId, newStatus] })
    }
  }

  const sortedStages = [...stages].sort((a, b) => a.position - b.position)

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className="flex gap-3 h-full">
        {sortedStages.map(stage => (
          <KanbanColumn
            key={stage.status}
            stage={stage}
            orgId={orgId}
            search={search}
            tagFilter={tagFilter}
            minScore={minScore}
            onCardClick={onCardClick}
            onAddLead={onAddLead}
            activeId={activeId}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={{ duration: 150, easing: 'ease' }}>
        {activeLead && (
          <KanbanCardOverlay lead={activeLead} stageColor={activeColor} />
        )}
      </DragOverlay>
    </DndContext>
  )
}
