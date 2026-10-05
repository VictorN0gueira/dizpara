import { useDroppable } from '@dnd-kit/core'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useMemo, useState } from 'react'
import { Plus, CircleNotch, CaretLeft, CaretRight, Fire } from '@phosphor-icons/react'
import { Button } from '@/shared/ui/button'
import { KanbanCard } from './KanbanCard'
import { supabase } from '@/shared/lib/supabase'
import type { DbLead, DbOrgMember } from '@/shared/types/database'
import type { PipelineStage } from './KanbanBoard'

const PAGE_SIZE = 30

interface KanbanColumnProps {
  stage: PipelineStage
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

export function KanbanColumn({
  stage, orgId, search, tagFilter, minScore, teamMembers, onCardClick, onEditLead, onAddLead,
  selectedIds, onSelect,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.status })
  const bottomRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)

  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['pipeline', orgId, stage.status, search, tagFilter, minScore],
    queryFn: async ({ pageParam = 0 }) => {
      // Fase 9 da auditoria: count:'exact' fazia o Postgres recalcular o
      // COUNT(*) da coluna inteira em TODA página do scroll infinito, mesmo
      // só `pages[0].total` (abaixo) sendo lido — páginas seguintes pediam
      // (e pagavam o custo de) uma contagem que nunca era usada.
      let q = supabase
        .from('leads')
        .select(
          'id,name,email,phone,city,state,tags,status,lead_score,is_favorite,source,created_at,photo_url,assigned_to,whatsapp_valid,company_name,cnpj,company_cnae,rating,review_count,category,website,notes,unsubscribed_email,unsubscribed_whatsapp,consent_given,radar_status,ai_notes,contact_pause_at',
          pageParam === 0 ? { count: 'exact' } : {}
        )
        .eq('org_id', orgId)
        .eq('status', stage.status)
        // Oportunidades do Radar ainda não revisadas ('pendente') ou recusadas
        // ('arquivado') não são leads de verdade — mesmo filtro do Leads.tsx.
        // Sem isso, tudo que o Radar encontra (aceito ou não) aparece aqui.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .order('lead_score', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        // Fase 13 da auditoria (13.10): sem desempate final, leads com o
        // mesmo lead_score E created_at (comum em importações em lote) não
        // têm ordem estável entre páginas do scroll infinito — o Postgres
        // pode devolver o mesmo lead em duas páginas (card duplicado) ou
        // pular um inteiro (card sumido).
        .order('id', { ascending: false })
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
  // Mini-stat client-side, só sobre os leads já carregados (não é uma contagem exata da coluna inteira)
  const hotCount = leads.filter(l => (l.lead_score ?? 0) >= 71).length

  // Busca em lote quais canais de campanha foram usados para cada lead desta coluna
  const leadIds = leads.map(l => l.id)
  const { data: channelRows } = useQuery<{ lead_id: string | null; campaigns: { channel: string; campaign_type: string } | null }[]>({
    queryKey: ['lead-channels', orgId, stage.status, leadIds.slice().sort().join(',')],
    queryFn: async () => {
      if (leadIds.length === 0) return []
      const { data: rows } = await supabase
        .from('campaign_recipients')
        .select('lead_id, campaigns(channel, campaign_type)')
        .in('lead_id', leadIds)
      return (rows ?? []) as unknown as { lead_id: string | null; campaigns: { channel: string; campaign_type: string } | null }[]
    },
    enabled: leadIds.length > 0,
    staleTime: 120_000,
  })

  const channelMap = useMemo(() => {
    const map = new Map<string, Set<string>>()
    channelRows?.forEach(row => {
      const camp = row.campaigns as { channel: string; campaign_type: string } | null
      // Ícones de canal só aparecem em campanhas de prospecção (não marketing/broadcast)
      if (!camp || camp.campaign_type !== 'prospecting' || !row.lead_id) return
      if (!map.has(row.lead_id)) map.set(row.lead_id, new Set())
      map.get(row.lead_id)!.add(camp.channel)
    })
    return map
  }, [channelRows])

  // Mesmo padrao de channelMap acima -- busca em lote por leadIds da coluna.
  // Usa a RPC org-wide (get_leads_last_whatsapp_reply, migration 290), nao a
  // instance-scoped (migration 526, so pro wizard) -- o Kanban e visao geral,
  // mesmo raciocinio ja usado em Leads.tsx.
  const { data: lastWaReplyData } = useQuery<{ lead_id: string; last_reply_at: string }[]>({
    queryKey: ['leads-last-whatsapp-reply', orgId, leadIds.join(',')],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_leads_last_whatsapp_reply' as never, { p_lead_ids: leadIds } as never)
      if (error) throw error
      return (data ?? []) as { lead_id: string; last_reply_at: string }[]
    },
    enabled: leadIds.length > 0,
  })
  const within24hSet = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    return new Set(
      (lastWaReplyData ?? [])
        .filter(r => new Date(r.last_reply_at).getTime() >= cutoff)
        .map(r => r.lead_id),
    )
  }, [lastWaReplyData])

  // IntersectionObserver — scroll infinito dentro da coluna
  useEffect(() => {
    if (!bottomRef.current || !hasNextPage) return
    const obs = new IntersectionObserver(
      entries => {
        // Guarda isFetchingNextPage para evitar disparos duplos ao rolar devagar
        if (entries[0].isIntersecting && !isFetchingNextPage) fetchNextPage()
      },
      { threshold: 0.1 }
    )
    obs.observe(bottomRef.current)
    return () => obs.disconnect()
  }, [hasNextPage, fetchNextPage, isFetchingNextPage])

  const dropStyle: React.CSSProperties = isOver
    ? { borderColor: stage.color, backgroundColor: `${stage.color}0D` }
    : {}

  if (collapsed) {
    return (
      <div
        ref={setNodeRef}
        style={dropStyle}
        className={[
          'flex flex-col items-center h-full w-10 shrink-0 rounded-xl border-2 transition-colors duration-150 py-2 gap-2',
          isOver ? 'border-dashed' : 'border-transparent',
        ].join(' ')}
      >
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-foreground"
          onClick={() => setCollapsed(false)}
          title={`Expandir ${stage.label}`}
          aria-label={`Expandir ${stage.label}`}
        >
          <CaretRight size={14} />
        </Button>
        <div
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={{ background: stage.color }}
        />
        <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full font-medium">
          {total}
        </span>
        <span
          className="font-semibold text-[11px] uppercase tracking-wider text-foreground [writing-mode:vertical-rl] rotate-180"
        >
          {stage.label}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 mt-auto text-muted-foreground hover:text-foreground"
          onClick={() => onAddLead(stage.status)}
          title={`Novo lead em ${stage.label}`}
          aria-label={`Novo lead em ${stage.label}`}
        >
          <Plus size={14} />
        </Button>
      </div>
    )
  }

  return (
    <div
      ref={setNodeRef}
      style={dropStyle}
      className={[
        'flex flex-col flex-1 min-w-[15rem] h-full rounded-xl border-2 transition-colors duration-150 p-2',
        isOver ? 'border-dashed' : 'border-transparent',
      ].join(' ')}
    >
      {/* Cabeçalho da coluna */}
      <div className="flex items-center justify-between pb-3 px-1 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5 -ml-1 text-muted-foreground hover:text-foreground shrink-0"
            onClick={() => setCollapsed(true)}
            title={`Recolher ${stage.label}`}
            aria-label={`Recolher ${stage.label}`}
          >
            <CaretLeft size={12} />
          </Button>
          <div
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ background: stage.color }}
          />
          <span className="font-semibold text-[11px] uppercase tracking-wider text-foreground truncate">
            {stage.label}
          </span>
          <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full font-medium shrink-0">
            {total}
          </span>
          {hotCount > 0 && (
            <span
              title={`~${hotCount} lead${hotCount > 1 ? 's' : ''} quente${hotCount > 1 ? 's' : ''} entre os carregados — pode haver mais na coluna`}
              className="flex items-center gap-0.5 text-[10px] text-orange-600 dark:text-orange-400 shrink-0"
            >
              <Fire size={11} weight="fill" />
              ~{hotCount}
            </span>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-foreground shrink-0"
          onClick={() => onAddLead(stage.status)}
          title={`Novo lead em ${stage.label}`}
        >
          <Plus size={14} />
        </Button>
      </div>

      {/* Lista de cards com scroll interno */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden space-y-1.5 pr-0.5 pb-2">
        {isLoading ? (
          <div className="space-y-1.5">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-[110px] rounded-lg bg-muted/40 animate-pulse" />
            ))}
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
          <>
            {leads.map(lead => (
              <KanbanCard
                key={lead.id}
                lead={lead}
                stageColor={stage.color}
                onClick={onCardClick}
                onEditLead={onEditLead}
                channels={channelMap.get(lead.id)}
                isWithin24h={within24hSet.has(lead.id)}
                assignedMember={teamMembers.find(m => m.id === lead.assigned_to) ?? null}
                isSelected={selectedIds.has(lead.id)}
                onSelect={shiftKey => onSelect(lead.id, shiftKey, leads.map(l => l.id))}
              />
            ))}
          </>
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
