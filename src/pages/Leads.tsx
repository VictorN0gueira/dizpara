import { useState, useRef, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Users,
  MagnifyingGlass,
  Export,
  UploadSimple,
  Trash,
  MapPin,
  Star,
  CheckSquare,
  Square,
  X,
  Plus,
  Tag,
  CaretDown,
  CircleNotch,
  GoogleLogo,
  FileText,
  Info,
  UserPlus,
  Buildings,
  Check,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { fetchAllOrgTags } from '@/lib/tags'
import { invalidateLeads, invalidateSmartLists } from '@/lib/invalidate'
import { applyLeadFilters, type LeadFilters } from '@/lib/leadFilters'
import { downloadLeadsCsv } from '@/lib/leadsExport'
import { useAutoEnrichLeadEmails } from '@/hooks/useAutoEnrichLeadEmails'
import { useOrg } from '@/contexts/OrgContext'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { LeadSearchModal } from '@/components/features/leads/LeadSearchModal'
import { LeadFormModal } from '@/components/features/leads/LeadFormModal'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { LeadDetailModal } from '@/components/features/leads/LeadDetailModal'
import { ScheduledSearchesSection } from '@/components/features/leads/ScheduledSearchesSection'
import { TagPicker } from '@/components/ui/tag-picker'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useTeamMembers } from '@/hooks/useTeamMembers'
import { useLeadSelection } from '@/hooks/useLeadSelection'
import { LeadRow } from '@/components/features/leads/LeadRow'
import { statusConfig } from '@/lib/leadStatusConfig'
import { CsvImportModal } from '@/components/features/leads/import/CsvImportModal'
import { GoogleSheetsImportModal } from '@/components/features/leads/import/GoogleSheetsImportModal'
import type { DbLead, LeadStatus } from '@/types/database'


const PAGE_SIZE = 20

// ── Cursor Pagination helpers ──────────────────────────────────────────────
interface LeadCursor {
  createdAt: string
  id: string
}

function encodeCursor(c: LeadCursor): string {
  return btoa(JSON.stringify(c))
}

function decodeCursor(s: string): LeadCursor | null {
  try { return JSON.parse(atob(s)) } catch { return null }
}

const SCORE_OPTIONS = [
  { value: 0,  label: 'Score: todos' },
  { value: 50, label: 'Score ≥ 50' },
  { value: 71, label: '🔥 Só quentes (≥71)' },
  { value: 85, label: '🔥 Score ≥ 85' },
]

const SORT_OPTIONS = [
  { value: 'recent',    label: 'Mais recentes' },
  { value: 'score',     label: 'Maior score' },
  { value: 'favorites', label: 'Favoritos primeiro' },
]

function ScoreFilterDropdown({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [open, setOpen] = useState(false)
  const label = SCORE_OPTIONS.find(o => o.value === value)?.label ?? 'Score: todos'
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(v => !v)}
        className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
          value > 0
            ? 'bg-brand-navy/10 text-brand-navy dark:text-white border-brand-navy/30'
            : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
        }`}
      >
        <span className="truncate max-w-[110px]">{label}</span>
        <CaretDown size={10} className="flex-shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[160px]">
            {SCORE_OPTIONS.map(opt => (
              <button
                key={opt.value}
                onClick={() => { onChange(opt.value); setOpen(false) }}
                className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                  value === opt.value
                    ? 'bg-brand-navy text-white font-semibold'
                    : 'text-foreground hover:bg-muted/60'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function SortDropdown({ value, onChange }: { value: string; onChange: (v: 'recent' | 'score' | 'favorites') => void }) {
  const [open, setOpen] = useState(false)
  const label = SORT_OPTIONS.find(o => o.value === value)?.label ?? 'Mais recentes'
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-border font-medium text-muted-foreground hover:text-foreground hover:border-muted-foreground/40 transition-all"
      >
        <span className="truncate max-w-[120px]">{label}</span>
        <CaretDown size={10} className="flex-shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute top-full right-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[170px]">
            {SORT_OPTIONS.map(opt => (
              <button
                key={opt.value}
                onClick={() => { onChange(opt.value as 'recent' | 'score' | 'favorites'); setOpen(false) }}
                className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                  value === opt.value
                    ? 'bg-brand-navy text-white font-semibold'
                    : 'text-foreground hover:bg-muted/60'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export default function LeadsPage() {
  const { org, leadsUsed, leadsLimit, leadsPercent, refetch: refetchOrg, isAdmin, hasPermission } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()

  // URL como source of truth pro filtro de favoritos. Sem state local —
  // assim a navegacao do Sidebar (/leads <-> /leads?fav=true) atualiza
  // imediatamente sem precisar remontar o componente.
  //
  // Bug anterior: useState(initialFavFilter) so leu URL na 1a montagem.
  // useEffect sincronizando state -> URL acabava APAGANDO o ?fav=true
  // recem-adicionado pelo Sidebar (porque o state local ainda era false).
  const [urlParams, setUrlParams] = useSearchParams()
  const favoriteFilter = urlParams.get('fav') === 'true'
  const setFavoriteFilter = (next: boolean) => {
    const np = new URLSearchParams(urlParams)
    if (next) np.set('fav', 'true')
    else np.delete('fav')
    setUrlParams(np, { replace: true })
  }

  const [searchInput, setSearchInput] = useState('')  // valor exibido no input (imediato)
  const [search, setSearch] = useState('')            // valor no queryKey (debounced 350ms)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rtInvalidateRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'all'>('all')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [showTagDropdown, setShowTagDropdown] = useState(false)
  const [formFilter, setFormFilter] = useState<string | null>(null)
  const [showFormDropdown, setShowFormDropdown] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<string[]>([])
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)
  const [stateFilter, setStateFilter] = useState<string | null>(null)
  const [showStateDropdown, setShowStateDropdown] = useState(false)
  const [minScore, setMinScore] = useState(0)               // 0 = sem filtro
  // sortBy default segue o filtro: vindo de Favoritos -> ordena favoritos primeiro
  const [sortBy, setSortBy] = useState<'recent' | 'score' | 'favorites'>(
    favoriteFilter ? 'favorites' : 'recent'
  )
  const [cursor, setCursor] = useState<string | null>(null)
  const [prevCursors, setPrevCursors] = useState<Array<string | null>>([])
  const [pageIndex, setPageIndex] = useState(0)
  // BUG fix: seleção local não ganhava shift-click. useLeadSelection() é o
  // mesmo hook já usado no Pipeline (Pipeline.tsx:210) — ganha seleção por
  // intervalo de graça (selectWithRange) e evita reimplementar essa lógica.
  const { selectedIds: selected, selectWithRange, selectAll, clear: clearSelection } = useLeadSelection()

  // Volta pra primeira página (cursor keyset + offset). Trio duplicado ~15x
  // antes desta extração — toda mudança de filtro/busca/ordenação precisa
  // chamar isso, senão a paginação some de sincronia com o novo resultado.
  function resetPagination() {
    setCursor(null)
    setPrevCursors([])
    setPageIndex(0)
  }
  const [showLegalBanner, setShowLegalBanner] = useState(
    () => localStorage.getItem('leads-legal-banner-closed') !== 'true'
  )
  const [showSearch, setShowSearch] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showGSheetsImport, setShowGSheetsImport] = useState(false)
  const [editingLead, setEditingLead] = useState<DbLead | null>(null)
  const [viewingLead, setViewingLead] = useState<DbLead | null>(null)
  const [bulkTagAction, setBulkTagAction] = useState<'add' | 'remove' | null>(null)
  const [bulkTags, setBulkTags] = useState<string[]>([])
  const [exporting, setExporting] = useState(false)
  // Filtro "Meus leads" — só relevante para admins (members já só veem os deles via RLS)
  const [myLeadsFilter, setMyLeadsFilter] = useState(false)

  // Quando o user navega entre /leads e /leads?fav=true (mesma rota — sem
  // remount), reseta paginacao + selecao pra evitar pagina vazia.
  const prevFavFilter = useRef(favoriteFilter)
  useEffect(() => {
    if (prevFavFilter.current !== favoriteFilter) {
      resetPagination()
      clearSelection()
      prevFavFilter.current = favoriteFilter
    }
  }, [favoriteFilter])

  // Abre o lead diretamente quando a URL contém ?id=<leadId>
  // (usado pelo link "Leads Quentes" do dashboard)
  const deepLinkId = urlParams.get('id')
  useEffect(() => {
    if (!deepLinkId || !org?.id) return
    let cancelled = false
    // Remove o param da URL imediatamente para não reabrir no F5
    const np = new URLSearchParams(urlParams)
    np.delete('id')
    setUrlParams(np, { replace: true })
    // Busca o lead por ID e abre o modal de detalhe
    supabase
      .from('leads')
      .select('*')
      .eq('id', deepLinkId)
      .eq('org_id', org.id)
      .single()
      .then(({ data }: { data: DbLead | null }) => {
        if (!cancelled && data) setViewingLead(data)
      })
    return () => { cancelled = true }
  }, [deepLinkId, org?.id, setUrlParams])

  const { data: allTagsData } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: fetchAllOrgTags,
    staleTime: 30_000,
    enabled: !!org?.id,
  })

  // BUG fix: antes era SELECT category ... LIMIT 500 e agrupava no JS — em
  // orgs com mais de 500 leads, categorias/estados que só aparecem depois da
  // linha 500 sumiam em silêncio do dropdown. RPC de DISTINCT roda no banco
  // (migration 288), sem cap nenhum.
  const { data: allCategoriesData = [] } = useQuery<string[]>({
    queryKey: ['leads-categories', org?.id],
    queryFn: async () => {
      // Cast "as never": RPC nova (migration 288), ainda não presente nos tipos
      // gerados do Supabase — mesmo padrão usado em Connections.tsx para RPCs recentes.
      const { data } = await supabase.rpc('get_leads_distinct_categories' as never)
      return ((data as { category: string }[] | null) ?? []).map(r => r.category)
    },
    enabled: !!org?.id,
  })

  const { data: allStatesData = [] } = useQuery<string[]>({
    queryKey: ['leads-states', org?.id],
    queryFn: async () => {
      const { data } = await supabase.rpc('get_leads_distinct_states' as never)
      return ((data as { state: string }[] | null) ?? []).map(r => r.state)
    },
    enabled: !!org?.id,
  })

  const { data: teamMembers = [] } = useTeamMembers()
  // BUG fix: antes cada LeadRow rodava teamMembers.find() a cada render —
  // ~20 varreduras lineares por tecla digitada na busca. Map construído uma
  // vez por mudança de teamMembers, lookup O(1) por linha.
  const teamMembersById = useMemo(
    () => new Map(teamMembers.map(m => [m.id, m])),
    [teamMembers],
  )

  const { data: captureFormsData } = useQuery<{ id: string; title: string }[]>({
    queryKey: ['capture-forms', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('capture_forms')
        .select('id, title')
        .order('title')
      return (data ?? []) as { id: string; title: string }[]
    },
    enabled: !!org?.id,
  })

  // Favoritos do usuário atual — declarado ANTES da query de leads para evitar
  // referência à variável antes da declaração (TDZ) e para que enabled seja estável.
  const { data: userFavData, isPending: userFavIsPending } = useQuery<{ leadId: string; createdAt: string }[]>({
    queryKey: ['user-lead-favorites', user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('lead_favorites')
        .select('lead_id, created_at')
        .order('created_at', { ascending: false })
      return ((data as { lead_id: string; created_at: string }[] | null) ?? []).map(r => ({ leadId: r.lead_id, createdAt: r.created_at }))
    },
    staleTime: 30_000,
    enabled: !!user?.id,
  })
  const userFavSet = useMemo(() => new Set(userFavData?.map(f => f.leadId) ?? []), [userFavData])
  const favoriteCount = userFavData?.length ?? 0
  const favIdsKey = useMemo(
    () => favoriteFilter ? (userFavData?.map(f => f.leadId).sort().join(',') ?? '') : null,
    [favoriteFilter, userFavData],
  )

  const { data, isLoading, isFetching } = useQuery<{ leads: DbLead[]; total: number; hasMore: boolean }>({
    queryKey: ['leads', org?.id, search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, favoriteFilter, minScore, sortBy, cursor, pageIndex, myLeadsFilter, favIdsKey],
    queryFn: async () => {
      // Favoritos: retorna vazio imediatamente sem chamada ao banco
      if (favoriteFilter && userFavSet.size === 0) {
        return { leads: [], total: 0, hasMore: false }
      }

      // Fonte única de verdade dos predicados — ver src/lib/leadFilters.ts.
      // Antes desta extração, os mesmos filtros eram escritos 3x (contagem,
      // lista, export) e saíram de sincronia; ver Fase 1 do plano de melhorias.
      const leadFilters: LeadFilters = {
        search,
        statusFilter,
        tagFilter,
        formFilter,
        categoryFilter,
        stateFilter,
        minScore,
        favoriteIds: favoriteFilter ? [...userFavSet] : null,
        myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
      }

      // Query de total (separada, sem paginação)
      const countQ = applyLeadFilters(
        supabase.from('leads').select('*', { count: 'exact', head: true }),
        leadFilters,
      )

      const { count, error: countErr } = await countQ
      if (countErr) throw countErr

      // Query de dados com cursor keyset
      // Campos explícitos: exclui notes, custom_fields e outros campos pesados não exibidos na tabela
      // Campos extras (whatsapp_valid..business_status) alimentam LeadQualitySignals
      // (Fase 2.0 do plano de melhorias) — mesmos sinais mostrados no Pipeline.
      let q = supabase.from('leads').select('id,name,email,phone,website,city,state,category,status,tags,lead_score,rating,is_favorite,favorited_at,assigned_to,created_by,created_at,source,radar_status,photo_url,whatsapp_valid,cnpj,company_name,review_count,notes,unsubscribed_email,unsubscribed_whatsapp,email_source,business_status')

      // Ordenação: 'favorites' (mais recentes dentre os favoritos),
      // 'score' (maior primeiro) ou 'recent' (default)
      // Sempre termina com .order('id') como desempate determinístico
      if (sortBy === 'favorites') {
        // BUG fix: antes ordenava só por created_at/id, igual ao 'recent' —
        // a opção era um no-op. favorited_at é o mesmo campo que o Dashboard
        // já usa pra "favoritos primeiro" (Dashboard.tsx:250); nullsFirst:false
        // manda os não-favoritados (favorited_at null) pro final.
        q = q.order('favorited_at', { ascending: false, nullsFirst: false })
             .order('created_at', { ascending: false })
             .order('id', { ascending: false })
      } else if (sortBy === 'score') {
        q = q.order('lead_score', { ascending: false, nullsFirst: false })
             .order('created_at', { ascending: false })
             .order('id', { ascending: false })
      } else {
        q = q.order('created_at', { ascending: false })
             .order('id', { ascending: false })
      }

      // Aplicar paginação: cursor keyset apenas para 'recent' (ordenação simples
      // por created_at+id). Para 'favorites' e 'score' a ordenação é multi-coluna
      // complexa — usar offset simples para evitar duplicação/pulo de registros.
      if (cursor && (sortBy === 'recent' || sortBy === undefined)) {
        const c = decodeCursor(cursor)
        if (c) {
          q = q.or(
            `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
          )
        }
      } else if (sortBy === 'favorites' || sortBy === 'score') {
        // Ordenação multi-coluna: usar offset simples (+1 para detectar hasMore)
        q = q.range(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE)
      }

      q = applyLeadFilters(q, leadFilters) as typeof q

      // Busca PAGE_SIZE+1 para detectar se há próxima página sem query extra
      q = q.limit(PAGE_SIZE + 1)

      const { data: leads, error } = await q
      if (error) throw error

      const raw = (leads ?? []) as unknown as DbLead[]
      return { leads: raw.slice(0, PAGE_SIZE), total: count ?? 0, hasMore: raw.length > PAGE_SIZE }
    },
    staleTime: 30_000,
    // Aguarda query de favoritos terminar (sucesso ou erro) antes de rodar.
    // isPending=true só enquanto a query está realmente buscando dados — se errar,
    // isPending volta a false e enabled vira true com userFavSet vazio (comportamento seguro).
    enabled: !!org?.id && (!favoriteFilter || !userFavIsPending),
    placeholderData: prev => prev,
  })

  // Toggle estrela no card — otimista (atualiza UI antes da resposta).
  //
  // BUG fix: o predicate matcha SO queries com shape { leads, total } (a lista
  // paginada). O genérico { queryKey: ['leads'] } pegava tambem queries com
  // shapes diferentes (leads-favorites-count = number, leads-tags = string[]
  // etc), e o callback do setQueriesData retornava undefined silenciosamente
  // quando tentava acessar .leads em um number — sem refresh visual ate hard
  // reload. Agora usamos predicate runtime check + onSettled pra invalidacao
  // garantida pos-mutation.
  const isLeadsListQueryKey = (key: readonly unknown[]) =>
    Array.isArray(key) && key[0] === 'leads' && key.length > 2  // ['leads', orgId, ...]

  const toggleFavMutation = useMutation({
    mutationFn: async (leadId: string) => {
      const { data, error } = await supabase.rpc('toggle_lead_favorite', { p_lead_id: leadId })
      if (error) throw error
      return data as boolean
    },
    onMutate: async (leadId) => {
      await qc.cancelQueries({ queryKey: ['user-lead-favorites', user?.id] })

      // Snapshot para rollback
      const prevFavs = qc.getQueryData<{ leadId: string; createdAt: string }[]>(['user-lead-favorites', user?.id]) ?? []
      const wasFav = prevFavs.some(f => f.leadId === leadId)

      // Atualização otimista: adiciona/remove do cache de favoritos per-user
      if (wasFav) {
        qc.setQueryData(['user-lead-favorites', user?.id], prevFavs.filter(f => f.leadId !== leadId))
      } else {
        qc.setQueryData(['user-lead-favorites', user?.id], [{ leadId, createdAt: new Date().toISOString() }, ...prevFavs])
      }

      return { prevFavs }
    },
    onError: (_err, _leadId, ctx) => {
      if (ctx?.prevFavs !== undefined) {
        qc.setQueryData(['user-lead-favorites', user?.id], ctx.prevFavs)
      }
      toast.error('Não foi possível atualizar o favorito')
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['user-lead-favorites', user?.id] })
      qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
    },
  })

  // Score médio da base — via RPC de agregação (não traz todas as rows;
  // o Supabase corta em 1000 e a média sairia errada em orgs grandes).
  const { data: scoreStats } = useQuery<{ avg: number; total: number }>({
    queryKey: ['leads-score-stats', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('lead_score_stats')
      if (error) throw error
      return { avg: data?.avg ?? 0, total: data?.total ?? 0 }
    },
    enabled: !!org?.id,
  })

  // is_favorite agora é virtual: baseado nos favoritos pessoais do usuário (lead_favorites)
  const leads = useMemo(
    () => (data?.leads ?? []).map(l => ({ ...l, is_favorite: userFavSet.has(l.id) })),
    [data?.leads, userFavSet],
  )
  const total = data?.total ?? 0
  const hasNextPage = data?.hasMore ?? false
  const hasPrevPage = prevCursors.length > 0
  const currentStart = pageIndex * PAGE_SIZE + 1
  const currentEnd = pageIndex * PAGE_SIZE + leads.length

  // Fase 2.3: "Última interação" — uma query agregada por lote de ids (não
  // uma por linha). leadIdsKey estabiliza o queryKey pra não refetch a cada
  // render com a mesma página de leads.
  const leadIdsKey = useMemo(() => leads.map(l => l.id).sort().join(','), [leads])
  const { data: lastInteractionData } = useQuery<{ lead_id: string; campaign_count: number; last_sent_at: string | null; last_status: string }[]>({
    queryKey: ['leads-last-interaction', org?.id, leadIdsKey],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_leads_last_interaction' as never, { p_lead_ids: leads.map(l => l.id) } as never)
      if (error) throw error
      return (data ?? []) as { lead_id: string; campaign_count: number; last_sent_at: string | null; last_status: string }[]
    },
    enabled: !!org?.id && leads.length > 0,
    staleTime: 30_000,
  })
  const lastInteractionByLead = useMemo(
    () => new Map((lastInteractionData ?? []).map(r => [r.lead_id, r])),
    [lastInteractionData],
  )

  // Fase 2.4: indicador "respondeu · há Xh" — mesmo padrão de lote da 2.3.
  const { data: lastWaReplyData } = useQuery<{ lead_id: string; last_reply_at: string }[]>({
    queryKey: ['leads-last-whatsapp-reply', org?.id, leadIdsKey],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_leads_last_whatsapp_reply' as never, { p_lead_ids: leads.map(l => l.id) } as never)
      if (error) throw error
      return (data ?? []) as { lead_id: string; last_reply_at: string }[]
    },
    enabled: !!org?.id && leads.length > 0,
    staleTime: 30_000,
  })
  const lastWaReplyByLead = useMemo(
    () => new Map((lastWaReplyData ?? []).map(r => [r.lead_id, r.last_reply_at])),
    [lastWaReplyData],
  )

  // Realtime: invalida cache quando automações ou outros processos modificam leads
  // (tags adicionadas por gatilhos, score atualizado, status mudado, etc.)
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`leads-rt-${org.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'leads',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        // Atualiza modal aberto imediatamente sem esperar o debounce
        if (payload.eventType === 'UPDATE' && payload.new && 'id' in payload.new) {
          const updated = payload.new as Partial<DbLead> & { id: string }
          setViewingLead(prev => {
            if (!prev || prev.id !== updated.id) return prev
            return { ...prev, ...updated }
          })
        }
        // Debounce: a inserção de 23 leads dispara 23 eventos em rajada.
        // Sem debounce, cada evento cancela o refetch anterior, criando uma
        // cascata que pode deixar o cache em estado intermediário (0 leads).
        if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
        rtInvalidateRef.current = setTimeout(() => {
          qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
          qc.invalidateQueries({ queryKey: ['leads-score-stats', org.id] })
          qc.invalidateQueries({ queryKey: ['leads-favorites-count', org.id] })
        }, 400)
      })
      .subscribe()
    return () => {
      if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
      channel.unsubscribe()
      supabase.removeChannel(channel)
    }
  }, [org?.id, qc])

  // Auto-enriquece emails de leads .br sem email em background (silent).
  // Roda do navegador do usuário (rdap.registro.br tem CORS aberto) — cada IP
  // residencial fica abaixo do rate limit que bloqueia chamadas do servidor.
  useAutoEnrichLeadEmails(leads)

  const deleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await supabase.from('leads').delete().in('id', ids)
      if (error) throw error
    },
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['leads'] })
      const snapshot = qc.getQueriesData<{ leads: DbLead[]; total: number; hasMore: boolean }>({ queryKey: ['leads'] })
      const idSet = new Set(ids)

      const photoUrls: string[] = []
      for (const [, data] of snapshot) {
        if (!data) continue
        for (const lead of data.leads) {
          if (idSet.has(lead.id) && lead.photo_url) photoUrls.push(lead.photo_url)
        }
      }

      qc.setQueriesData<{ leads: DbLead[]; total: number; hasMore: boolean }>(
        { queryKey: ['leads'] },
        (old) => {
          if (!old) return old
          const filtered = old.leads.filter(l => !idSet.has(l.id))
          return { ...old, leads: filtered, total: Math.max(0, old.total - (old.leads.length - filtered.length)) }
        },
      )
      clearSelection()
      return { snapshot, photoUrls }
    },
    onError: (_err, _ids, context) => {
      if (context?.snapshot) {
        for (const [key, data] of context.snapshot) qc.setQueryData(key, data)
      }
      toast.error('Erro ao excluir leads')
    },
    onSuccess: async (_, ids, context) => {
      refetchOrg()
      const photoUrls = context?.photoUrls ?? []
      if (photoUrls.length > 0) {
        const STORAGE_PREFIX = '/storage/v1/object/public/lead-photos/'
        const filenames = photoUrls
          .map(url => {
            const idx = url.indexOf(STORAGE_PREFIX)
            return idx !== -1 ? url.slice(idx + STORAGE_PREFIX.length) : null
          })
          .filter((f): f is string => f !== null && f.length > 0)
        if (filenames.length > 0) {
          await supabase.storage.from('lead-photos').remove(filenames)
        }
      }
      toast.success(`${ids.length} lead${ids.length !== 1 ? 's' : ''} excluído${ids.length !== 1 ? 's' : ''}`)
    },
    onSettled: () => invalidateLeads(qc),
  })

  const updateStatusMutation = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: LeadStatus }) => {
      const { error } = await supabase.from('leads').update({ status }).in('id', ids)
      if (error) throw error
    },
    onSuccess: () => {
      clearSelection()
      invalidateLeads(qc)
      toast.success('Status atualizado')
    },
    onError: () => toast.error('Erro ao atualizar status'),
  })

  const bulkTagMutation = useMutation({
    mutationFn: async ({ action, ids, tags }: { action: 'add' | 'remove'; ids: string[]; tags: string[] }) => {
      const fn = action === 'add' ? 'bulk_add_tags' : 'bulk_remove_tags'
      const { data, error } = await supabase.rpc(fn, { p_lead_ids: ids, p_tags: tags })
      if (error) throw error
      return { count: (data ?? 0) as number, action }
    },
    onSuccess: ({ count, action }) => {
      toast.success(
        action === 'add'
          ? `Tags adicionadas em ${count} lead${count !== 1 ? 's' : ''}`
          : `Tags removidas de ${count} lead${count !== 1 ? 's' : ''}`,
      )
      invalidateLeads(qc)
      setBulkTagAction(null)
      setBulkTags([])
      clearSelection()
    },
    onError: () => {
      toast.error('Erro ao atualizar tags')
      setBulkTagAction(null)
      setBulkTags([])
      clearSelection()
    },
  })

  function toggleAll() {
    if (selected.size === leads.length) clearSelection()
    else selectAll(leads.map(l => l.id))
  }

  async function exportCSV() {
    if (exporting) return
    setExporting(true)
    try {
      let target: DbLead[]

      if (selected.size > 0) {
        // Export only the selected leads (already in memory)
        target = leads.filter(l => selected.has(l.id))
      } else {
        // Fetch ALL leads matching current filters (no pagination limit)
        // Colunas explícitas para evitar trazer campos pesados (notes, custom_fields)
        // Limite de 50.000 como proteção contra OOM em orgs grandes
        //
        // Usa applyLeadFilters — antes os filtros eram reescritos aqui à parte
        // e saíram de sincronia com a contagem/lista (faltavam categoryFilter,
        // stateFilter, myLeadsFilter e o guard de radar_status), fazendo o
        // export sair maior do que o número anunciado no botão.
        let q = supabase
          .from('leads')
          .select('id,name,email,phone,city,state,category,status,tags,lead_score,rating,is_favorite,favorited_at,assigned_to,created_by,created_at,source,radar_status,address,website')
          .order('created_at', { ascending: false })
          .limit(50000)
        q = applyLeadFilters(q, {
          search,
          statusFilter,
          tagFilter,
          formFilter,
          categoryFilter,
          stateFilter,
          minScore,
          favoriteIds: favoriteFilter ? [...userFavSet] : null,
          myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
        }) as typeof q
        const { data: allLeads, error } = await q
        if (error) throw error
        target = (allLeads ?? []) as unknown as DbLead[]
      }

      if (target.length === 0) {
        toast.info('Nenhum lead para exportar.')
        return
      }

      downloadLeadsCsv(target)

      toast.success(`${target.length} lead${target.length !== 1 ? 's' : ''} exportado${target.length !== 1 ? 's' : ''} com sucesso.`)
    } catch (err) {
      toast.error('Erro ao exportar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setExporting(false)
    }
  }

  function handleSuccess() {
    resetPagination()
    invalidateLeads(qc)
    invalidateSmartLists(qc)
    refetchOrg()
  }

  return (
    <div className="space-y-6">
      {dialog}

      {/* Buscas agendadas — só aparece se houver alguma ativa ou pendente de visualização */}
      <ScheduledSearchesSection />

      {/* Banner LGPD — base legal dos dados do Google Maps */}
      {showLegalBanner && (
        <div className="flex items-start gap-3 p-3.5 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl">
          <Info size={14} className="text-brand-blue flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 text-xs text-blue-800 dark:text-blue-300 space-y-0.5">
            <p className="font-semibold">Base legal — dados coletados do Google Maps</p>
            <p className="leading-relaxed">
              Os dados capturados são informações públicas de estabelecimentos comerciais
              (nome, contato, endereço). A prospecção B2B com dados públicos é permitida
              pela LGPD com base em <strong>legítimo interesse comercial (Art. 7º, IX)</strong>.
              Todo e-mail enviado inclui link de descadastro. O operador é responsável
              por contatar apenas estabelecimentos empresariais, não pessoas físicas.
            </p>
          </div>
          <button
            onClick={() => {
              localStorage.setItem('leads-legal-banner-closed', 'true')
              setShowLegalBanner(false)
            }}
            className="text-blue-400 hover:text-blue-600 flex-shrink-0"
            aria-label="Fechar"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Leads</h2>
          <p className="text-sm text-muted-foreground mt-1 flex items-center gap-2 flex-wrap">
            <span>{total.toLocaleString('pt-BR')} leads cadastrados</span>
            {scoreStats && scoreStats.total > 0 && (
              <>
                <span className="text-muted-foreground/40">·</span>
                <span className="inline-flex items-center gap-1">
                  Score médio
                  <LeadScoreBadge score={scoreStats.avg} size="sm" showLabel />
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowImport(true)}>
            <UploadSimple size={16} weight="bold" />
            Importar CSV
          </Button>
          <Button variant="outline" onClick={() => setShowGSheetsImport(true)} title="Importar do Google Sheets">
            <GoogleLogo size={16} weight="fill" className="text-[#EA4335]" />
            Google Sheets
          </Button>
          <Button variant="outline" onClick={() => setShowCreate(true)}>
            <Plus size={16} weight="bold" />
            Adicionar manual
          </Button>
          <Button onClick={() => setShowSearch(true)} className="btn-shimmer">
            <MagnifyingGlass size={16} weight="bold" />
            Buscar no Maps
          </Button>
        </div>
      </div>

      {/* Usage */}
      <div className="relative rounded-xl border overflow-hidden">
        <div className={`absolute top-0 left-0 right-0 h-0.5 ${leadsPercent > 90 ? 'bg-destructive' : leadsPercent > 70 ? 'bg-amber-400' : 'bg-brand-cyan'}`} />
        <div className="p-4 flex items-center gap-4">
          <div className="w-9 h-9 rounded-lg bg-brand-cyan/10 flex items-center justify-center flex-shrink-0">
            <Users size={17} className="text-brand-cyan" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-sm font-medium">Cota de leads este mês</span>
              <span className="text-sm font-bold tabular-nums">
                {leadsUsed.toLocaleString('pt-BR')}
                <span className="text-muted-foreground font-normal"> / {leadsLimit.toLocaleString('pt-BR')}</span>
              </span>
            </div>
            <Progress
              value={leadsPercent}
              className={`h-2 ${leadsPercent > 90 ? '[&>div]:bg-destructive' : leadsPercent > 70 ? '[&>div]:bg-amber-500' : '[&>div]:bg-brand-cyan'}`}
            />
            {leadsPercent >= 90 && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5 flex items-center gap-1">
                ⚠️ Cota quase no limite — considere fazer upgrade do plano.
              </p>
            )}
          </div>
          <span className={`text-sm font-bold flex-shrink-0 ${leadsPercent > 90 ? 'text-destructive' : leadsPercent > 70 ? 'text-amber-500' : 'text-brand-cyan'}`}>
            {leadsPercent}%
          </span>
        </div>
      </div>

      {/* Filters + Table */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b">
          <div className="flex flex-col gap-2">
            <div className="relative">
              <MagnifyingGlass size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Buscar por nome..."
                value={searchInput}
                onChange={e => {
                  const v = e.target.value
                  setSearchInput(v)
                  if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                  searchDebounceRef.current = setTimeout(() => {
                    setSearch(v)
                    resetPagination()
                    clearSelection()
                  }, 350)
                }}
                className="pl-9"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-1 flex-wrap p-1 bg-muted/40 rounded-lg border">
              {(['all', 'novo', 'em_contato', 'qualificado', 'descartado'] as const).map(s => (
                <button
                  key={s}
                  onClick={() => { setStatusFilter(s); resetPagination(); clearSelection() }}
                  className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md font-medium transition-all duration-150 ${
                    statusFilter === s
                      ? 'bg-background shadow-sm text-foreground border border-border'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {s !== 'all' && (
                    <span className={`w-1.5 h-1.5 rounded-full ${statusConfig[s].dot}`} />
                  )}
                  {s === 'all' ? 'Todos' : statusConfig[s].label}
                </button>
              ))}
            </div>

            {/* Toggle filtro Favoritos */}
            <button
              onClick={() => { setFavoriteFilter(!favoriteFilter); resetPagination(); clearSelection() }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                favoriteFilter
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title={favoriteFilter ? 'Mostrar todos os leads' : 'Mostrar apenas favoritos'}
            >
              <Star size={13} weight={favoriteFilter ? 'fill' : 'regular'} />
              Favoritos
              {favoriteCount > 0 && (
                <span className={`tabular-nums ${favoriteFilter ? '' : 'text-muted-foreground/70'}`}>
                  {favoriteCount}
                </span>
              )}
            </button>

            {/* Filtro "Meus leads" — apenas admins (members já têm isolamento via RLS) */}
            {isAdmin && (
              <button
                onClick={() => { setMyLeadsFilter(v => !v); resetPagination(); clearSelection() }}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                  myLeadsFilter
                    ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                    : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
                }`}
                title={myLeadsFilter ? 'Mostrar todos os leads' : 'Mostrar apenas meus leads'}
              >
                <Users size={13} weight={myLeadsFilter ? 'fill' : 'regular'} />
                Meus leads
              </button>
            )}

            {/* Score filter — custom dropdown */}
            <ScoreFilterDropdown value={minScore} onChange={v => { setMinScore(v); resetPagination(); clearSelection() }} />

            {/* Ordenação — custom dropdown */}
            <SortDropdown value={sortBy} onChange={v => { setSortBy(v); resetPagination() }} />

            {/* Tag filter */}
            {allTagsData && allTagsData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowTagDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    tagFilter
                      ? 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <Tag size={12} />
                  {tagFilter ?? 'Tag'}
                  {tagFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setTagFilter(null); setShowTagDropdown(false) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!tagFilter && <CaretDown size={10} />}
                </button>
                {showTagDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowTagDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[140px] max-h-48 overflow-y-auto">
                      {allTagsData.map(tag => (
                        <button
                          key={tag}
                          onClick={() => { setTagFilter(tag); setShowTagDropdown(false); resetPagination(); clearSelection() }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            tagFilter === tag
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${tagFilter === tag ? 'bg-white/70' : 'bg-brand-cyan'}`} />
                          {tag}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Form filter */}
            {captureFormsData && captureFormsData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowFormDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    formFilter
                      ? 'bg-brand-blue/10 text-brand-blue border-brand-blue/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <FileText size={12} />
                  {formFilter
                    ? (captureFormsData.find(f => f.id === formFilter)?.title ?? 'Formulário')
                    : 'Formulário'
                  }
                  {formFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setFormFilter(null); setShowFormDropdown(false) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!formFilter && <CaretDown size={10} />}
                </button>
                {showFormDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowFormDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[180px] max-h-48 overflow-y-auto">
                      {captureFormsData.map(form => (
                        <button
                          key={form.id}
                          onClick={() => { setFormFilter(form.id); setShowFormDropdown(false); resetPagination(); clearSelection() }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            formFilter === form.id
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <FileText size={11} className={formFilter === form.id ? 'text-white/70' : 'text-brand-blue'} />
                          <span className="truncate">{form.title}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Category filter */}
            {allCategoriesData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowCategoryDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    categoryFilter.length > 0
                      ? 'bg-brand-navy/10 text-brand-navy border-brand-navy/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <Buildings size={12} />
                  {categoryFilter.length === 0
                    ? 'Categoria'
                    : categoryFilter.length === 1
                      ? categoryFilter[0]
                      : `${categoryFilter.length} categorias`}
                  {categoryFilter.length > 0 && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setCategoryFilter([]); setShowCategoryDropdown(false); resetPagination(); clearSelection() }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {categoryFilter.length === 0 && <CaretDown size={10} />}
                </button>
                {showCategoryDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowCategoryDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[180px] max-h-56 overflow-y-auto">
                      {allCategoriesData.map(cat => (
                        <button
                          key={cat}
                          onClick={() => { setCategoryFilter(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]); resetPagination(); clearSelection() }}
                          className="w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 hover:bg-muted/60"
                        >
                          <span className={`w-3.5 h-3.5 rounded flex-shrink-0 border flex items-center justify-center ${
                            categoryFilter.includes(cat) ? 'bg-brand-navy border-brand-navy' : 'border-border'
                          }`}>
                            {categoryFilter.includes(cat) && <Check size={9} weight="bold" className="text-white" />}
                          </span>
                          <span className="truncate">{cat}</span>
                        </button>
                      ))}
                      {categoryFilter.length > 0 && (
                        <div className="border-t border-border mt-1 pt-1">
                          <button
                            onClick={() => { setCategoryFilter([]); setShowCategoryDropdown(false); resetPagination(); clearSelection() }}
                            className="w-full text-left px-3 py-2 text-xs text-muted-foreground hover:text-destructive transition-colors"
                          >
                            Limpar filtro
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* State/region filter */}
            {allStatesData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowStateDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    stateFilter
                      ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30 dark:text-emerald-400'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <MapPin size={12} />
                  {stateFilter ?? 'Região'}
                  {stateFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setStateFilter(null); setShowStateDropdown(false); resetPagination(); clearSelection() }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!stateFilter && <CaretDown size={10} />}
                </button>
                {showStateDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowStateDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[140px] max-h-56 overflow-y-auto">
                      {allStatesData.map(state => (
                        <button
                          key={state}
                          onClick={() => { setStateFilter(state); setShowStateDropdown(false); resetPagination(); clearSelection() }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            stateFilter === state
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <MapPin size={11} className={stateFilter === state ? 'text-white/70' : 'text-emerald-500'} />
                          {state}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {hasPermission('can_export_leads') && (
            <Button
              variant="outline"
              size="sm"
              onClick={exportCSV}
              className="ml-auto"
              disabled={exporting || total === 0}
              title={
                selected.size > 0
                  ? `Exportar ${selected.size} lead${selected.size !== 1 ? 's' : ''} selecionado${selected.size !== 1 ? 's' : ''}`
                  : `Exportar todos os ${total} lead${total !== 1 ? 's' : ''} filtrados`
              }
            >
              {exporting
                ? <CircleNotch size={15} className="animate-spin" />
                : <Export size={15} />
              }
              {selected.size > 0
                ? `Exportar ${selected.size}`
                : `Exportar CSV${total > 0 ? ` (${total.toLocaleString('pt-BR')})` : ''}`
              }
            </Button>
            )}
            </div>{/* end flex-wrap filters row */}
          </div>

          {/* Bulk actions bar */}
          {selected.size > 0 && (
            <div className="flex items-center gap-2 mt-2 p-2 bg-primary/5 rounded-lg border border-primary/20 flex-wrap">
              <span className="text-sm font-medium text-primary">{selected.size} selecionados</span>
              <div className="flex gap-1 ml-auto flex-wrap">
                {(['em_contato', 'qualificado', 'descartado'] as LeadStatus[]).map(s => (
                  <Button
                    key={s}
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => updateStatusMutation.mutate({ ids: Array.from(selected), status: s })}
                  >
                    {statusConfig[s].label}
                  </Button>
                ))}
                {user?.id && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={async () => {
                      const selectedIds = Array.from(selected)
                      const selectedLeads = leads.filter(l => selectedIds.includes(l.id))

                      // Membros (não-admin) não podem pegar leads que já têm dono
                      const blocked = isAdmin
                        ? []
                        : selectedLeads.filter(l => l.assigned_to && l.assigned_to !== user.id)
                      const toAssign = isAdmin
                        ? selectedIds
                        : selectedLeads.filter(l => !l.assigned_to || l.assigned_to === user.id).map(l => l.id)

                      if (toAssign.length > 0) {
                        await supabase.from('leads').update({ assigned_to: user.id }).in('id', toAssign)
                        invalidateLeads(qc)
                      }

                      if (blocked.length > 0) {
                        const nomes = blocked.map(l => l.name || 'Lead sem nome').join(', ')
                        toast.warning(
                          `${blocked.length === 1 ? '1 lead ignorado' : `${blocked.length} leads ignorados`} — já têm dono: ${nomes}`,
                          { duration: 6000 }
                        )
                      }

                      clearSelection()
                    }}
                  >
                    <UserPlus size={13} />
                    Atribuir a mim
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => { setBulkTags([]); setBulkTagAction('add') }}
                >
                  <Tag size={13} />
                  Adicionar tag
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => { setBulkTags([]); setBulkTagAction('remove') }}
                >
                  <Tag size={13} />
                  Remover tag
                </Button>
                {hasPermission('can_delete_leads') && (
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => confirm({
                    title: `Excluir ${selected.size} lead${selected.size !== 1 ? 's' : ''}?`,
                    description: 'Esta ação não pode ser desfeita.',
                    confirmLabel: 'Excluir',
                    onConfirm: () => deleteMutation.mutate(Array.from(selected)),
                  })}
                >
                  <Trash size={13} />
                  Excluir
                </Button>
                )}
                <button onClick={() => clearSelection()} className="ml-1 text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
            </div>
          )}
        </div>

        <div>
          {isLoading && !data ? (
            <div className="p-10 text-center">
              <div className="w-7 h-7 border-2 border-brand-blue border-t-transparent rounded-full animate-spin mx-auto" />
            </div>
          ) : leads.length === 0 && !isFetching ? (
            <div className="p-14 text-center">
              <div className="w-14 h-14 rounded-2xl bg-brand-cyan/10 flex items-center justify-center mx-auto mb-3">
                <Users size={26} className="text-brand-cyan" />
              </div>
              <p className="font-semibold">Nenhum lead encontrado</p>
              <p className="text-sm text-muted-foreground mt-1 mb-4">
                Adicione manualmente ou busque via Google Maps
              </p>
              <div className="flex gap-2 justify-center">
                <Button variant="outline" onClick={() => setShowCreate(true)}>
                  <Plus size={15} />
                  Adicionar manual
                </Button>
                <Button onClick={() => setShowSearch(true)}>
                  <MagnifyingGlass size={15} />
                  Buscar no Maps
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Mobile: card list (< 768px) */}
              <div className="md:hidden divide-y">
                {leads.map(lead => (
                  <button
                    key={lead.id}
                    onClick={() => setViewingLead(lead)}
                    className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                  >
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
                      style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                    >
                      {lead.name.split(' ').slice(0, 2).map((n: string) => n[0]).join('').toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-0.5">
                        <span className="font-semibold text-sm truncate">{lead.name}</span>
                        {/* BUG fix: usava faixas 80/50 próprias (o resto do app usa
                            71/41 via scoreTier) e mostrava o status como slug cru
                            ('em_contato'). Reusa os mesmos LeadScoreBadge/statusConfig
                            já usados na linha desktop (:2099, :2062) — mesmo lead,
                            mesma cor/rótulo em qualquer tela. */}
                        {lead.lead_score != null && (
                          <LeadScoreBadge score={lead.lead_score} size="sm" className="flex-shrink-0" />
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{lead.phone ?? lead.email ?? '—'}</span>
                        {lead.status && <span className="flex-shrink-0">· {statusConfig[lead.status].label}</span>}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {/* Desktop/tablet: table header */}
              <div className="hidden md:flex px-5 py-2.5 border-b items-center gap-3 bg-muted/30 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                <button onClick={toggleAll} className="flex-shrink-0 w-9 flex justify-center">
                  {selected.size === leads.length && leads.length > 0
                    ? <CheckSquare size={15} className="text-brand-blue" />
                    : <Square size={15} />
                  }
                </button>
                <span className="flex-1 flex items-center gap-2">
                  Lead
                  {leads.some(l => (l.lead_score ?? 0) >= 71) && (
                    <button
                      onClick={() => {
                        const hot = leads.filter(l => (l.lead_score ?? 0) >= 71).map(l => l.id)
                        selectAll(hot)
                      }}
                      className="normal-case tracking-normal text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-300/60 dark:border-emerald-800 font-semibold hover:bg-emerald-200 dark:hover:bg-emerald-900/50 transition-colors"
                      title="Selecionar todos os leads quentes desta página"
                    >
                      🔥 Selecionar quentes
                    </button>
                  )}
                </span>
                <span className="w-40 hidden sm:block">Contato</span>
                <span className="w-20 hidden md:block">Avaliação</span>
                <span className="w-32 hidden xl:block">Última interação</span>
                <span className="w-28 text-right hidden lg:block">Status</span>
                <span className="w-16 text-right">Ações</span>
              </div>

              <div className="hidden md:block divide-y">
                {leads.map(lead => (
                  <LeadRow
                    key={lead.id}
                    lead={lead}
                    selected={selected.has(lead.id)}
                    assignedMember={lead.assigned_to ? (teamMembersById.get(lead.assigned_to) ?? null) : null}
                    lastInteraction={lastInteractionByLead.get(lead.id) ?? null}
                    respondedAt={lastWaReplyByLead.get(lead.id) ?? null}
                    onToggle={e => selectWithRange(lead.id, e.shiftKey, leads.map(l => l.id))}
                    onView={() => setViewingLead(lead)}
                    onEdit={() => setEditingLead(lead)}
                    onToggleFavorite={() => toggleFavMutation.mutate(lead.id)}
                    onDelete={hasPermission('can_delete_leads') ? () => confirm({
                      title: `Excluir "${lead.name}"?`,
                      description: 'Esta ação não pode ser desfeita.',
                      confirmLabel: 'Excluir',
                      onConfirm: () => deleteMutation.mutate([lead.id]),
                    }) : undefined}
                  />
                ))}
              </div>

              {/* Pagination */}
              <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10">
                <span className="text-xs text-muted-foreground">
                  Mostrando{' '}
                  <span className="font-semibold text-foreground">
                    {total === 0 ? '0' : `${currentStart}–${currentEnd}`}
                  </span>{' '}
                  de{' '}
                  <span className="font-semibold text-foreground">
                    {total.toLocaleString('pt-BR')}
                  </span>{' '}
                  leads
                </span>
                {(hasPrevPage || hasNextPage) && (
                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!hasPrevPage}
                      onClick={() => {
                        const newPrev = [...prevCursors]
                        const prevCursor = newPrev.pop() ?? null
                        setPrevCursors(newPrev)
                        setCursor(prevCursor)
                        setPageIndex(p => p - 1)
                        clearSelection()
                      }}
                    >
                      ← Anterior
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!hasNextPage}
                      onClick={() => {
                        const lastLead = leads[leads.length - 1]
                        if (!lastLead) return
                        const nextCursor = encodeCursor({
                          createdAt: lastLead.created_at,
                          id: lastLead.id,
                        })
                        setPrevCursors(prev => [...prev, cursor])
                        setCursor(nextCursor)
                        setPageIndex(p => p + 1)
                        clearSelection()
                      }}
                    >
                      Próxima →
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modals */}
      {showImport && (
        <CsvImportModal
          onClose={() => setShowImport(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showGSheetsImport && (
        <GoogleSheetsImportModal
          onClose={() => setShowGSheetsImport(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showSearch && (
        <LeadSearchModal
          onClose={() => setShowSearch(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showCreate && (
        <LeadFormModal
          onClose={() => setShowCreate(false)}
          onSuccess={handleSuccess}
        />
      )}
      {editingLead && (
        <LeadFormModal
          lead={editingLead}
          onClose={() => setEditingLead(null)}
          onSuccess={handleSuccess}
        />
      )}
      {viewingLead && (
        <LeadDetailModal
          lead={viewingLead}
          onClose={() => setViewingLead(null)}
          onEdit={() => { setEditingLead(viewingLead); setViewingLead(null) }}
        />
      )}

      {/* Bulk tag — adicionar/remover tag em N leads selecionados */}
      {bulkTagAction && (
        <Dialog open onOpenChange={v => !v && setBulkTagAction(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Tag size={16} className="text-brand-cyan" weight="fill" />
                {bulkTagAction === 'add'
                  ? `Adicionar tags a ${selected.size} lead${selected.size !== 1 ? 's' : ''}`
                  : `Remover tags de ${selected.size} lead${selected.size !== 1 ? 's' : ''}`}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2">
              <TagPicker
                value={bulkTags}
                onChange={setBulkTags}
                suggestions={allTagsData ?? []}
                placeholder={
                  bulkTagAction === 'add'
                    ? 'Selecione tags existentes ou digite para criar...'
                    : 'Selecione as tags a remover...'
                }
              />
              <p className="text-[11px] text-muted-foreground">
                {bulkTagAction === 'add'
                  ? 'Tags já presentes em algum dos leads serão preservadas — não duplicam.'
                  : 'Leads que não tinham essas tags não são afetados.'}
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setBulkTagAction(null)}>Cancelar</Button>
              <Button
                onClick={() => bulkTagMutation.mutate({
                  action: bulkTagAction,
                  ids: Array.from(selected),
                  tags: bulkTags,
                })}
                disabled={bulkTags.length === 0 || bulkTagMutation.isPending}
                variant={bulkTagAction === 'remove' ? 'destructive' : 'default'}
              >
                {bulkTagMutation.isPending
                  ? 'Aplicando...'
                  : bulkTagAction === 'add' ? 'Adicionar' : 'Remover'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

