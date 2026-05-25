import { useDroppable } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { Plus, CircleNotch } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { KanbanCard } from './KanbanCard'
import { supabase } from '@/lib/supabase'
import type { DbLead, LeadStatus } from '@/types/database'
import type { PipelineStage } from './KanbanBoard'

const PAGE_SIZE = 30

interface KanbanColumnProps {
  stage: PipelineStage
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
  activeId: string | null
}

export function KanbanColumn({
  stage, orgId, search, tagFilter, minScore, onCardClick, onAddLead, activeId,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.status })
  const bottomRef = useRef<HTMLDivElement>(null)

  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['pipeline', orgId, stage.status, search, tagFilter, minScore],
    queryFn: async ({ pageParam = 0 }) => {
      let q = supabase
        .from('leads')
        .select(
          'id,name,email,phone,city,state,tags,status,lead_score,is_favorite,source,created_at,photo_url',
          { count: 'exact' }
        )
        .eq('org_id', orgId)
        .eq('status', stage.status)
        .order('lead_score', { ascending: false })
        .order('created_at', { ascending: false })
        .range(pageParam * PAGE_SIZE, pageParam * PAGE_SIZE + PAGE_SIZE - 1)

      if (search)    q = q.ilike('name', `%${search}%`)
      if (tagFilter) q = q.contains('tags', [tagFilter])
      if (minScore)  q = q.gte('lead_score', minScore)

      const { data, count, error } = await q
      if (error) throw error
      return { leads: (data ?? []) as DbLead[], total: count ?? 0 }
    },
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.leads.length === PAGE_SIZE ? all.length : undefined,
    staleTime: 30_000,
  })

  const leads = data?.pages.flatMap(p => p.leads) ?? []
  const total  = data?.pages[0]?.total ?? 0

  // IntersectionObserver — scroll infinito dentro da coluna
  useEffect(() => {
    if (!bottomRef.current || !hasNextPage) return
    const obs = new IntersectionObserver(
      entries => { if (entries[0].isIntersecting) fetchNextPage() },
      { threshold: 0.1 }
    )
    obs.observe(bottomRef.current)
    return () => obs.disconnect()
  }, [hasNextPage, fetchNextPage])

  const dropStyle: React.CSSProperties = isOver
    ? { borderColor: stage.color, backgroundColor: `${stage.color}0D` }
    : {}

  return (
    <div
      ref={setNodeRef}
      style={dropStyle}
      className={[
        'flex flex-col flex-none w-[17rem] h-full rounded-xl border-2 transition-colors duration-150 p-2',
        isOver ? 'border-dashed' : 'border-transparent',
      ].join(' ')}
    >
      {/* Cabeçalho da coluna */}
      <div className="flex items-center justify-between pb-3 px-1 shrink-0">
        <div className="flex items-center gap-2">
          <div
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ background: stage.color }}
          />
          <span className="font-semibold text-[11px] uppercase tracking-wider text-foreground">
            {stage.label}
          </span>
          <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full font-medium">
            {total}
          </span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-foreground"
          onClick={() => onAddLead(stage.status)}
          title={`Novo lead em ${stage.label}`}
        >
          <Plus size={14} />
        </Button>
      </div>

      {/* Lista de cards com scroll interno */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden space-y-2 pr-0.5 pb-2">
        {isLoading ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground">
            <CircleNotch size={20} className="animate-spin" />
          </div>
        ) : leads.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center py-10 rounded-xl border-2 border-dashed text-xs gap-2 text-muted-foreground"
            style={{ borderColor: `${stage.color}40` }}
          >
            <span style={{ color: stage.color, opacity: 0.4, fontSize: 20 }}>◈</span>
            <span>Nenhum lead aqui</span>
          </div>
        ) : (
          <SortableContext id={stage.status} items={leads.map(l => l.id)} strategy={verticalListSortingStrategy}>
            {leads.map(lead =>
              lead.id !== activeId ? (
                <KanbanCard
                  key={lead.id}
                  lead={lead}
                  stageColor={stage.color}
                  onClick={onCardClick}
                />
              ) : (
                // Placeholder fantasma onde o card foi retirado
                <div
                  key={lead.id}
                  className="h-[130px] rounded-xl border-2 border-dashed border-border/40 bg-muted/20"
                />
              )
            )}
          </SortableContext>
        )}

        {/* Sentinela IntersectionObserver */}
        <div ref={bottomRef} className="h-1" />

        {isFetchingNextPage && (
          <div className="flex justify-center py-2">
            <CircleNotch size={16} className="animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
    </div>
  )
}
