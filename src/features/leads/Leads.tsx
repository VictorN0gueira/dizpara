import { useState, useRef, useEffect, useMemo } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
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
  EnvelopeSimple,
  IdentificationCard,
  WhatsappLogo,
  UsersThree,
  Robot,
  GoogleLogo,
  FileText,
  Info,
  UserPlus,
  Buildings,
  Check,
  ChatCircleText,
  Lightbulb,
  ArrowSquareOut,
  Phone,
  Globe,
  TextAa,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { fetchAllOrgTags } from '@/shared/lib/tags'
import { invalidateLeads, invalidateSmartLists, invalidateGroups } from '@/shared/lib/invalidate'
import { applyLeadFilters, type LeadFilters } from '@/shared/lib/leadFilters'
import { fetchFavoriteIdsIfNeeded } from '@/features/smart-lists/SmartLists'
import { downloadLeadsCsv } from '@/shared/lib/leadsExport'
import { runInIdChunks, fetchInIdChunks } from '@/shared/lib/idChunks'
import { useAutoEnrichLeadData } from '@/shared/hooks/useAutoEnrichLeadData'
import { useLeadEnrichmentActions } from '@/shared/hooks/useLeadEnrichmentActions'
import { BulkSiteEnrichButton } from '@/features/leads/components/BulkSiteEnrichButton'
import { AmbiguousEmailPickerDialog } from '@/features/leads/components/AmbiguousEmailPickerDialog'
import { useOrg } from '@/app/providers/OrgContext'
import { canUseAiQualify } from '@/shared/lib/planFeatures'
import { useAuth } from '@/app/providers/AuthContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Progress } from '@/shared/ui/progress'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { LeadSearchModal } from '@/features/leads/components/LeadSearchModal'
import { LeadFormModal } from '@/features/leads/components/LeadFormModal'
import { LeadScoreBadge } from '@/features/leads/components/LeadScoreBadge'
import { LeadDetailModal } from '@/features/leads/components/LeadDetailModal'
import { ScheduledSearchesSection } from '@/features/leads/components/ScheduledSearchesSection'
import { TagPicker } from '@/shared/ui/tag-picker'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useTeamMembers } from '@/shared/hooks/useTeamMembers'
import { useLeadSelection } from '@/shared/hooks/useLeadSelection'
import { LeadRow } from '@/features/leads/components/LeadRow'
import { statusConfig, getStatusConfig } from '@/shared/lib/leadStatusConfig'
import { usePipelineStages } from '@/features/pipeline/hooks/usePipelineStages'
import { CsvImportModal } from '@/features/leads/components/import/CsvImportModal'
import { GoogleSheetsImportModal } from '@/features/leads/components/import/GoogleSheetsImportModal'
import type { DbLead, LeadStatus } from '@/shared/types/database'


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
  { value: 'rating',    label: 'Maior avaliação' },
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

function SortDropdown({ value, onChange }: { value: string; onChange: (v: 'recent' | 'score' | 'rating' | 'favorites') => void }) {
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
                onClick={() => { onChange(opt.value as 'recent' | 'score' | 'rating' | 'favorites'); setOpen(false) }}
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
  const {
    org, leadsUsed, leadsLimit, leadsPercent, refetch: refetchOrg, isAdmin, hasPermission,
    leadsStored, leadsStorageCap, storagePercent, isOverStorageCap, isNearStorageCap,
  } = useOrg()
  // Achado HIGH dos reviews (2026-10-01): getStatusConfig(lead.status) sem
  // `stages` sempre cai no fallback cru (slug opaco) pra estágio customizado
  // -- buscado uma vez aqui e repassado pra LeadRow/LeadDetailModal/uso
  // inline abaixo, em vez de cada um indexar statusConfig direto.
  const { data: pipelineStages } = usePipelineStages(org?.id)
  const { user } = useAuth()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const navigate = useNavigate()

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

  // Fase 3 — filtros persistidos na URL: recarregar a página ou compartilhar
  // o link mantém o estado. Cada useState lê o valor inicial da URL uma vez;
  // o useEffect logo abaixo (após myLeadsFilter) escreve de volta a cada
  // mudança. Não reage a navegação back/forward — só a leitura inicial e a
  // escrita contínua, que já resolve os dois casos citados no plano
  // (reload perde tudo / não dá pra compartilhar link filtrado).
  const [searchInput, setSearchInput] = useState(() => urlParams.get('q') ?? '')  // valor exibido no input (imediato)
  const [search, setSearch] = useState(() => urlParams.get('q') ?? '')            // valor no queryKey (debounced 350ms)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rtInvalidateRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 'leads-tags' pagina TODOS os leads com tag (fetchAllOrgTags): só vale refazer quando uma tag mudou de verdade,
  // não a cada UPDATE de lead (enriquecimento em background, resposta de WhatsApp, automação...).
  const rtTagsDirtyRef = useRef(false)
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'all'>(
    () => (urlParams.get('status') as LeadStatus | 'all' | null) ?? 'all'
  )
  const [tagFilter, setTagFilter] = useState<string | null>(() => urlParams.get('tag'))
  const [showTagDropdown, setShowTagDropdown] = useState(false)
  const [formFilter, setFormFilter] = useState<string | null>(() => urlParams.get('form'))
  const [showFormDropdown, setShowFormDropdown] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<string[]>(() => {
    const raw = urlParams.get('cat')
    return raw ? raw.split(',').filter(Boolean) : []
  })
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)
  const [stateFilter, setStateFilter] = useState<string | null>(() => urlParams.get('uf'))
  const [showStateDropdown, setShowStateDropdown] = useState(false)
  // Fase 3 — smart list aplicada como filtro (declarado aqui, cedo, porque
  // o useEffect de sincronização com a URL logo abaixo já precisa dele).
  const [appliedSmartListId, setAppliedSmartListId] = useState<string | null>(() => urlParams.get('smartList'))
  const [minScore, setMinScore] = useState(() => Number(urlParams.get('score') ?? 0))               // 0 = sem filtro
  // sortBy default segue o filtro: vindo de Favoritos -> ordena favoritos primeiro
  const [sortBy, setSortBy] = useState<'recent' | 'score' | 'rating' | 'favorites'>(() => {
    const fromUrl = urlParams.get('sort')
    if (fromUrl === 'recent' || fromUrl === 'score' || fromUrl === 'rating' || fromUrl === 'favorites') return fromUrl
    return favoriteFilter ? 'favorites' : 'recent'
  })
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
  const [myLeadsFilter, setMyLeadsFilter] = useState(() => urlParams.get('mine') === 'true')
  // Fase 3 — paridade com Smart Lists: campos que lá já existiam e aqui não.
  const [hasEmailFilter, setHasEmailFilter] = useState(() => urlParams.get('hasEmail') === 'true')
  const [hasPhoneFilter, setHasPhoneFilter] = useState(() => urlParams.get('hasPhone') === 'true')
  // Leads sem NENHUM canal de contato (email E phone ausentes) — mutuamente
  // exclusivo com hasEmailFilter/hasPhoneFilter, ver emailPhoneFilterValues abaixo.
  const [noContactFilter, setNoContactFilter] = useState(() => urlParams.get('noContact') === 'true')
  const [unsubEmailFilter, setUnsubEmailFilter] = useState(() => urlParams.get('unsubEmail') === 'true')
  const [unsubWaFilter, setUnsubWaFilter] = useState(() => urlParams.get('unsubWa') === 'true')
  const [sourceFilter, setSourceFilter] = useState<string | null>(() => urlParams.get('source'))
  // Task 3 do plano do selo de 24h — filtro client-side, sem equivalente em
  // LeadFilters/applyLeadFilters (server-side): reduz a pagina ja carregada
  // aos leads dentro da janela de 24h (lastWaReplyByLead, calculado mais
  // abaixo). Por isso, ao contrario dos outros filtros acima, nao entra no
  // useEffect de sincronizacao com a URL nem em LeadFilters.
  const [within24hFilter, setWithin24hFilter] = useState(false)

  // Deriva os valores de hasEmail/hasPhone a passar pra applyLeadFilters.
  // Quando "Sem contato" está ativo, força os dois para false (email E phone
  // ausentes) — os toggles individuais hasEmailFilter/hasPhoneFilter são
  // ignorados nesse caso (são mutuamente exclusivos na UI, ver o chip abaixo).
  // Reaproveitado nos 3 lugares que hoje montam esse par: query principal,
  // selectAllMatchingFilter e exportCSV — antes desta extração cada um
  // repetia a mesma expressão ternária.
  const emailPhoneFilterValues: { hasEmail: boolean | null; hasPhone: boolean | null } = noContactFilter
    ? { hasEmail: false, hasPhone: false }
    : { hasEmail: hasEmailFilter ? true : null, hasPhone: hasPhoneFilter ? true : null }

  // Escreve os filtros de volta na URL a cada mudança (replace, sem poluir o
  // histórico). `fav` e `id` continuam sob a responsabilidade dos seus
  // próprios setters (setFavoriteFilter, deep-link) — aqui só preservamos o
  // que já estava lá com `new URLSearchParams(urlParams)`.
  useEffect(() => {
    const np = new URLSearchParams(urlParams)
    if (search) np.set('q', search); else np.delete('q')
    if (statusFilter !== 'all') np.set('status', statusFilter); else np.delete('status')
    if (tagFilter) np.set('tag', tagFilter); else np.delete('tag')
    if (formFilter) np.set('form', formFilter); else np.delete('form')
    if (categoryFilter.length > 0) np.set('cat', categoryFilter.join(',')); else np.delete('cat')
    if (stateFilter) np.set('uf', stateFilter); else np.delete('uf')
    if (minScore > 0) np.set('score', String(minScore)); else np.delete('score')
    if (sortBy !== 'recent') np.set('sort', sortBy); else np.delete('sort')
    if (myLeadsFilter) np.set('mine', 'true'); else np.delete('mine')
    if (hasEmailFilter) np.set('hasEmail', 'true'); else np.delete('hasEmail')
    if (hasPhoneFilter) np.set('hasPhone', 'true'); else np.delete('hasPhone')
    if (noContactFilter) np.set('noContact', 'true'); else np.delete('noContact')
    if (unsubEmailFilter) np.set('unsubEmail', 'true'); else np.delete('unsubEmail')
    if (unsubWaFilter) np.set('unsubWa', 'true'); else np.delete('unsubWa')
    if (sourceFilter) np.set('source', sourceFilter); else np.delete('source')
    if (appliedSmartListId) np.set('smartList', appliedSmartListId); else np.delete('smartList')
    setUrlParams(np, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- não inclui urlParams/setUrlParams de propósito: só reage a mudança de filtro, nunca à própria escrita.
  }, [search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, minScore, sortBy, myLeadsFilter, hasEmailFilter, hasPhoneFilter, noContactFilter, unsubEmailFilter, unsubWaFilter, sourceFilter, appliedSmartListId])

  // Fase 3 — "Limpar todos os filtros" + resumo. Não mexe em favoriteFilter
  // (tem semântica própria, ligada à navegação do Sidebar) nem em sortBy
  // (ordenação não é bem um "filtro" no mesmo sentido).
  const activeFilterCount = [
    search.trim().length > 0,
    statusFilter !== 'all',
    !!tagFilter,
    !!formFilter,
    categoryFilter.length > 0,
    !!stateFilter,
    minScore > 0,
    myLeadsFilter,
    hasEmailFilter,
    hasPhoneFilter,
    noContactFilter,
    unsubEmailFilter,
    unsubWaFilter,
    !!sourceFilter,
    !!appliedSmartListId,
    within24hFilter,
  ].filter(Boolean).length

  function clearAllFilters() {
    setSearchInput('')
    setSearch('')
    setStatusFilter('all')
    setTagFilter(null)
    setFormFilter(null)
    setCategoryFilter([])
    setStateFilter(null)
    setMinScore(0)
    setMyLeadsFilter(false)
    setHasEmailFilter(false)
    setHasPhoneFilter(false)
    setNoContactFilter(false)
    setUnsubEmailFilter(false)
    setUnsubWaFilter(false)
    setSourceFilter(null)
    setAppliedSmartListId(null)
    setWithin24hFilter(false)
    resetPagination()
    clearSelection()
  }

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

  // Fase 3 — integração com Smart Lists: aplicar uma smart list existente
  // como filtro (restringe por id, igual favoriteIds) e salvar os filtros
  // atuais como uma smart list nova.
  const { data: smartListsData = [] } = useQuery<{ id: string; name: string; filters: import('@/shared/types/database').SmartListDefinition }[]>({
    queryKey: ['smart-lists-picker', org?.id],
    queryFn: async () => {
      const { data } = await supabase.from('smart_lists').select('id, name, filters').order('name')
      return (data ?? []) as { id: string; name: string; filters: import('@/shared/types/database').SmartListDefinition }[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })
  const appliedSmartList = smartListsData.find(sl => sl.id === appliedSmartListId) ?? null
  // Fase 13 da auditoria (13.7): antes resolvia a Smart List pra um array de
  // IDs (resolveSmartList) e filtrava a lista de leads por `.in('id', ids)`.
  // Agora as regras são compostas direto na query de leads (applyLeadFilters
  // -> smartListRules) — só falta resolver o favIds quando a lista tem uma
  // regra is_favorite (fetchFavoriteIdsIfNeeded já retorna null sem round
  // trip quando a lista não usa essa regra).
  const { data: smartListFavIds } = useQuery<string[] | null>({
    queryKey: ['smart-list-fav-ids', org?.id, appliedSmartListId],
    queryFn: async () => fetchFavoriteIdsIfNeeded(appliedSmartList!.filters.rules),
    enabled: !!org?.id && !!appliedSmartList,
    staleTime: 30_000,
  })
  const [showSaveSmartList, setShowSaveSmartList] = useState(false)
  const [saveSmartListName, setSaveSmartListName] = useState('')

  const { data, isLoading, isFetching } = useQuery<{ leads: DbLead[]; total: number; hasMore: boolean }>({
    queryKey: ['leads', org?.id, search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, favoriteFilter, minScore, sortBy, cursor, pageIndex, myLeadsFilter, favIdsKey, hasEmailFilter, hasPhoneFilter, noContactFilter, unsubEmailFilter, unsubWaFilter, sourceFilter, appliedSmartListId, smartListFavIds],
    queryFn: async () => {
      // Favoritos: retorna vazio imediatamente sem chamada ao banco
      if (favoriteFilter && userFavSet.size === 0) {
        return { leads: [], total: 0, hasMore: false }
      }
      // Smart list aplicada e a regra dela usa is_favorite, mas os favIds
      // ainda estão resolvendo — espera em vez de aplicar a regra sem
      // filtro (mesmo motivo do guard acima).
      if (appliedSmartList?.filters.rules.some(r => r.field === 'is_favorite') && smartListFavIds === undefined) {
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
        myLeadsUserId: (myLeadsFilter && user?.id) ? user.id : null,
        ...emailPhoneFilterValues,
        unsubscribedEmail: unsubEmailFilter ? true : null,
        unsubscribedWhatsapp: unsubWaFilter ? true : null,
        source: sourceFilter,
        smartListRules: appliedSmartList ? appliedSmartList.filters.rules : null,
        smartListFavIds: appliedSmartList ? (smartListFavIds ?? null) : null,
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
      let q = supabase.from('leads').select('id,org_id,name,email,phone,website,city,state,category,status,tags,lead_score,rating,is_favorite,favorited_at,assigned_to,created_by,created_at,source,source_id,radar_status,photo_url,whatsapp_valid,cnpj,company_name,company_size,company_cnae,company_state,company_status,company_legal_nature,company_founded_at,company_capital_social,company_tax_regime,review_count,notes,ai_notes,unsubscribed_email,unsubscribed_whatsapp,unsubscribed_at,unsubscribed_reason,email_source,business_status,contact_pause_at,contact_pause_reason,contact_flag_at,contact_flag_reason,address,score_factors,score_updated_at')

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
      } else if (sortBy === 'rating') {
        // Fase 3 — ordenar clicando no cabeçalho "Avaliação". Mesmo padrão
        // de paginação por offset que 'score'/'favorites' já usam (comentário
        // logo abaixo) — nunca misturar com o cursor keyset de 'recent'.
        q = q.order('rating', { ascending: false, nullsFirst: false })
             .order('created_at', { ascending: false })
             .order('id', { ascending: false })
      } else {
        q = q.order('created_at', { ascending: false })
             .order('id', { ascending: false })
      }

      // Aplicar paginação: cursor keyset apenas para 'recent' (ordenação simples
      // por created_at+id). Para 'favorites'/'score'/'rating' a ordenação é
      // multi-coluna complexa — usar offset simples para evitar duplicação/pulo
      // de registros.
      if (cursor && (sortBy === 'recent' || sortBy === undefined)) {
        const c = decodeCursor(cursor)
        if (c) {
          q = q.or(
            `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
          )
        }
      } else if (sortBy === 'favorites' || sortBy === 'score' || sortBy === 'rating') {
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

  // Fase 9 da auditoria: toggle_lead_favorite não é idempotente por valor
  // desejado (é um toggle real) — clique duplo antes do 1º round-trip
  // terminar disparava 2 chamadas concorrentes, cada uma alternando o estado
  // real, estado final imprevisível. Guarda por ref (síncrona) + espelho
  // reativo pra desabilitar o botão em LeadRow.
  const pendingFavToggleRef = useRef<Set<string>>(new Set())
  const [pendingFavToggleIds, setPendingFavToggleIds] = useState<Set<string>>(new Set())

  function handleToggleFavorite(leadId: string) {
    if (pendingFavToggleRef.current.has(leadId)) return
    pendingFavToggleRef.current.add(leadId)
    setPendingFavToggleIds(prev => new Set(prev).add(leadId))
    toggleFavMutation.mutate(leadId)
  }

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
    onSettled: (_data, _error, leadId) => {
      qc.invalidateQueries({ queryKey: ['user-lead-favorites', user?.id] })
      qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
      pendingFavToggleRef.current.delete(leadId)
      setPendingFavToggleIds(prev => {
        const next = new Set(prev)
        next.delete(leadId)
        return next
      })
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

  // Fase 5.4 — desdobramento Radar pendente/arquivado pro card de "Base de
  // leads": esses leads contam pro teto de capacidade mas nunca aparecem
  // nesta lista, então sem isso o usuário fica "cheio" sem entender por quê.
  const { data: radarBreakdown } = useQuery<{ pendente: number; arquivado: number }>({
    queryKey: ['leads-radar-breakdown', org?.id],
    queryFn: async () => {
      const [pendenteRes, arquivadoRes] = await Promise.all([
        supabase.from('leads').select('*', { count: 'exact', head: true }).eq('org_id', org!.id).eq('radar_status', 'pendente'),
        supabase.from('leads').select('*', { count: 'exact', head: true }).eq('org_id', org!.id).eq('radar_status', 'arquivado'),
      ])
      return { pendente: pendenteRes.count ?? 0, arquivado: arquivadoRes.count ?? 0 }
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  // Fase 8.2 — projeta quando a base vai encher pelo ritmo real de captura
  // (últimos 30 dias), em vez de só avisar reativamente a 80%. Transforma um
  // bloqueio no meio do trabalho em decisão planejada com antecedência.
  const { data: captureRate30d } = useQuery<number>({
    queryKey: ['leads-capture-rate-30d', org?.id],
    queryFn: async () => {
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
      const { count } = await supabase
        .from('leads').select('*', { count: 'exact', head: true })
        .eq('org_id', org!.id).gte('created_at', since)
      return (count ?? 0) / 30
    },
    enabled: !!org?.id,
    staleTime: 5 * 60_000,
  })

  // Fase 5.3 — "Liberar espaço": preview + purga por bucket, sempre acionado
  // pelo usuário, nunca automático. Volumes altos exigem confirmação digitada
  // (Fase 7.6 — purga em massa é irreversível).
  const PURGE_BUCKETS: { key: string; label: string; description: string }[] = [
    { key: 'radar_arquivado', label: 'Arquivados do Radar', description: 'Oportunidades do Radar que você arquivou — não aparecem em Leads.' },
    { key: 'descartado', label: 'Descartados', description: 'Leads marcados como descartados no pipeline.' },
    { key: 'sem_contato', label: 'Sem telefone e sem e-mail', description: 'Leads sem nenhuma forma de contato registrada.' },
    { key: 'antigo_sem_contato', label: 'Antigos e nunca contatados', description: 'Mais de 12 meses na base, sem campanha enviada nem resposta de WhatsApp.' },
    { key: 'fechado_permanentemente', label: 'Negócio fechado', description: 'O Google Maps marca o estabelecimento como fechado permanentemente — lixo garantido.' },
  ]
  const [showLiberarEspaco, setShowLiberarEspaco] = useState(false)
  const [purgeBucket, setPurgeBucket] = useState<string | null>(null)
  const [purgePreview, setPurgePreview] = useState<{ total: number; sample: { id: string; name: string; created_at: string }[] } | null>(null)
  const [purgeConfirmText, setPurgeConfirmText] = useState('')
  const [purging, setPurging] = useState(false)
  const PURGE_TYPED_CONFIRM_THRESHOLD = 50 // acima disso, exige digitar a contagem

  // Fase 8.3 — sugestão inteligente: ranking por valor combinando sinais
  // (sem_contato + nunca_contatado + score_baixo + antigo + negocio_fechado),
  // em vez de bucket fixo. O usuário desmarca o que quer manter antes de apagar.
  const SMART_BUCKET_KEY = 'smart_suggestion'
  interface SmartSuggestion { id: string; name: string; created_at: string; lead_score: number | null; value_score: number; reasons: string[] }
  const [smartSuggestions, setSmartSuggestions] = useState<SmartSuggestion[] | null>(null)
  const [selectedSmartIds, setSelectedSmartIds] = useState<Set<string>>(new Set())
  const REASON_LABELS: Record<string, string> = {
    sem_contato: 'Sem contato', nunca_contatado: 'Nunca contatado',
    score_baixo: 'Score baixo', antigo: 'Antigo', negocio_fechado: 'Negócio fechado',
  }

  async function openSmartSuggestions() {
    setPurgeBucket(SMART_BUCKET_KEY)
    setPurgeConfirmText('')
    setSmartSuggestions(null)
    const { data, error } = await supabase.rpc('suggest_leads_to_purge' as never, { p_limit: 50 } as never)
    if (error) { toast.error('Erro ao gerar sugestão'); setPurgeBucket(null); return }
    const rows = (data ?? []) as SmartSuggestion[]
    setSmartSuggestions(rows)
    setSelectedSmartIds(new Set(rows.map(r => r.id))) // todos marcados por padrão, usuário desmarca o que quer manter
  }

  async function confirmSmartPurge() {
    const ids = [...selectedSmartIds]
    if (ids.length === 0) return
    if (ids.length >= PURGE_TYPED_CONFIRM_THRESHOLD && purgeConfirmText.trim() !== String(ids.length)) {
      toast.error(`Digite exatamente "${ids.length}" para confirmar.`)
      return
    }
    setPurging(true)
    try {
      const { data, error } = await supabase.rpc('purge_selected_leads' as never, { p_ids: ids } as never)
      if (error) throw error
      toast.success(`${data as number} lead${(data as number) !== 1 ? 's' : ''} apagado${(data as number) !== 1 ? 's' : ''}.`)
      invalidateLeads(qc)
      qc.invalidateQueries({ queryKey: ['leads-radar-breakdown', org?.id] })
      refetchOrg()
      setPurgeBucket(null)
      setSmartSuggestions(null)
      setPurgeConfirmText('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao liberar espaço')
    } finally {
      setPurging(false)
    }
  }

  async function openPurgePreview(bucket: string) {
    setPurgeBucket(bucket)
    setPurgeConfirmText('')
    setPurgePreview(null)
    const { data, error } = await supabase.rpc('preview_leads_purge_bucket' as never, { p_bucket: bucket } as never)
    if (error) { toast.error('Erro ao pré-visualizar'); setPurgeBucket(null); return }
    setPurgePreview(data as { total: number; sample: { id: string; name: string; created_at: string }[] })
  }

  // Deep link vindo do Radar ("Esvaziar arquivados") — abre o modal já no
  // bucket certo, com preview carregado, e limpa o parâmetro da URL.
  useEffect(() => {
    const purgeParam = urlParams.get('purge')
    if (!purgeParam) return
    if (PURGE_BUCKETS.some(b => b.key === purgeParam)) {
      setShowLiberarEspaco(true)
      openPurgePreview(purgeParam)
    }
    const next = new URLSearchParams(urlParams)
    next.delete('purge')
    setUrlParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function confirmPurge() {
    if (!purgeBucket || !purgePreview) return
    if (purgePreview.total >= PURGE_TYPED_CONFIRM_THRESHOLD && purgeConfirmText.trim() !== String(purgePreview.total)) {
      toast.error(`Digite exatamente "${purgePreview.total}" para confirmar.`)
      return
    }
    setPurging(true)
    try {
      const { data, error } = await supabase.rpc('purge_leads_bucket' as never, { p_bucket: purgeBucket } as never)
      if (error) throw error
      toast.success(`${data as number} lead${(data as number) !== 1 ? 's' : ''} apagado${(data as number) !== 1 ? 's' : ''}.`)
      invalidateLeads(qc)
      qc.invalidateQueries({ queryKey: ['leads-radar-breakdown', org?.id] })
      refetchOrg()
      setPurgeBucket(null)
      setPurgePreview(null)
      setPurgeConfirmText('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao liberar espaço')
    } finally {
      setPurging(false)
    }
  }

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

  // Task 3 do plano do selo de 24h — filtro "Dentro de 24h", client-side sobre
  // a página já carregada. lastWaReplyByLead só cobre os leads da página atual
  // (a paginação principal é server-side via applyLeadFilters) — filtrar no
  // servidor exigiria JOIN com whatsapp_messages na query principal, fora de
  // escopo desta v1 (ver "Fora de escopo" no plano do selo de 24h).
  const isWithin24h = (leadId: string) => {
    const lastReply = lastWaReplyByLead.get(leadId)
    return lastReply ? (Date.now() - new Date(lastReply).getTime()) < 24 * 60 * 60 * 1000 : false
  }
  const visibleLeads = useMemo(
    () => (within24hFilter ? leads.filter(l => isWithin24h(l.id)) : leads),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isWithin24h é recriada a cada render mas só lê lastWaReplyByLead (já listado); incluí-la geraria refiltragem idêntica sem ganho.
    [leads, within24hFilter, lastWaReplyByLead],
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
        const tagsOf = (row: unknown): string => JSON.stringify((row as { tags?: string[] | null } | null)?.tags ?? [])
        if (tagsOf(payload.old) !== '[]' || tagsOf(payload.new) !== '[]') {
          // `payload.old` completo (leads tem REPLICA IDENTITY FULL); sem ele o 1º lado vira '[]' e o UPDATE conta como mudança.
          if (payload.eventType !== 'UPDATE' || tagsOf(payload.old) !== tagsOf(payload.new)) rtTagsDirtyRef.current = true
        }
        // Debounce: a inserção de 23 leads dispara 23 eventos em rajada.
        // Sem debounce, cada evento cancela o refetch anterior, criando uma
        // cascata que pode deixar o cache em estado intermediário (0 leads).
        if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
        rtInvalidateRef.current = setTimeout(() => {
          qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
          qc.invalidateQueries({ queryKey: ['leads-score-stats', org.id] })
          // tags novas (API, automação, outra aba) entram no seletor/filtro sem esperar o cache vencer
          if (rtTagsDirtyRef.current) {
            rtTagsDirtyRef.current = false
            qc.invalidateQueries({ queryKey: ['leads-tags', org.id] })
          }
        }, 400)
      })
      .subscribe()
    return () => {
      if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
      channel.unsubscribe()
      supabase.removeChannel(channel)
    }
  }, [org?.id, qc])

  // Auto-enriquece email E CNPJ de leads .br sem esses dados, em background
  // (silent), com uma única consulta RDAP por domínio pros dois. Roda do
  // navegador do usuário (rdap.registro.br tem CORS aberto) — cada IP
  // residencial fica abaixo do rate limit que bloqueia chamadas do servidor.
  useAutoEnrichLeadData(leads)

  const deleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      // Achado 16.2: `ids` pode vir de "selecionar todos os N que batem com
      // o filtro" (milhares de leads) — um `.in('id', ids)` só, sem chunk,
      // gera 414 (URI Too Long) antes de chegar no Postgres.
      await runInIdChunks(ids, chunk => supabase.from('leads').delete().in('id', chunk))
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
        // Fase 14 da auditoria (achado 14.6): desde a migration 344 o bucket
        // ficou privado e photo_url passou a ser uma URL ASSINADA
        // (/storage/v1/object/SIGN/lead-photos/...?token=...), não mais
        // /object/PUBLIC/. O prefixo antigo nunca batia, `filenames` ficava
        // sempre vazio e storage.remove() nunca era chamado — toda foto de
        // lead excluído ficava órfã no bucket pra sempre. Localiza pelo nome
        // do bucket (indiferente a sign/public) e descarta a query string.
        const STORAGE_MARKER = '/lead-photos/'
        const filenames = photoUrls
          .map(url => {
            const idx = url.indexOf(STORAGE_MARKER)
            if (idx === -1) return null
            const rest = url.slice(idx + STORAGE_MARKER.length).split('?')[0]
            return rest || null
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
      await runInIdChunks(ids, chunk => supabase.from('leads').update({ status }).in('id', chunk))
    },
    onSuccess: () => {
      clearSelection()
      invalidateLeads(qc)
      toast.success('Status atualizado')
    },
    onError: () => toast.error('Erro ao atualizar status'),
  })

  // Fase 3 — "atribuir a outro membro" em massa, mesmo padrão do Pipeline
  // (Pipeline.tsx:228-235): só troca leads.assigned_to, sem lógica de dono
  // (essa checagem já existe no botão "Atribuir a mim" acima, que é o único
  // caminho onde membros não-admin podem se auto-atribuir).
  const bulkAssignMutation = useMutation({
    mutationFn: async ({ ids, memberId }: { ids: string[]; memberId: string | null }) => {
      await runInIdChunks(ids, chunk => supabase.from('leads').update({ assigned_to: memberId }).in('id', chunk))
    },
    onSuccess: () => {
      clearSelection()
      invalidateLeads(qc)
      toast.success('Responsável atualizado')
    },
    onError: () => toast.error('Erro ao atribuir leads'),
  })

  const { data: leadGroups = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['lead-groups-picker', org?.id],
    queryFn: async () => {
      const { data } = await supabase.from('lead_groups').select('id, name').order('name')
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })

  // Fase 3 — "adicionar ao grupo" em massa, mesmo insert do AddLeadsDialog
  // em LeadGroupDetail.tsx (group_id, lead_id, org_id). ignoreDuplicates
  // evita erro de unicidade quando um lead selecionado já está no grupo.
  const bulkAddToGroupMutation = useMutation({
    mutationFn: async ({ ids, groupId }: { ids: string[]; groupId: string }) => {
      const rows = ids.map(lead_id => ({ group_id: groupId, lead_id, org_id: org!.id }))
      const { error } = await supabase.from('lead_group_members').upsert(rows, { onConflict: 'group_id,lead_id', ignoreDuplicates: true })
      if (error) throw error
    },
    onSuccess: () => {
      clearSelection()
      invalidateGroups(qc)
      toast.success('Leads adicionados ao grupo')
    },
    onError: (e: Error) => toast.error('Erro ao adicionar ao grupo: ' + e.message),
  })

  // Fase 3 — "salvar filtros atuais como Smart List". Nem todo filtro da
  // tela de Leads tem um campo equivalente em SmartListRule (busca por texto
  // e categoryFilter não existem lá) — os que não têm equivalente são
  // avisados ao usuário em vez de descartados em silêncio.
  const saveAsSmartListMutation = useMutation({
    mutationFn: async (name: string) => {
      if (!org?.id) throw new Error('Organização não carregada')
      const rules: import('@/shared/types/database').SmartListRule[] = []
      if (statusFilter !== 'all') rules.push({ field: 'status', op: 'eq', value: statusFilter })
      if (tagFilter) rules.push({ field: 'tags', op: 'contains', value: tagFilter })
      if (stateFilter) rules.push({ field: 'state', op: 'eq', value: stateFilter })
      if (sourceFilter) rules.push({ field: 'source', op: 'eq', value: sourceFilter })
      if (minScore > 0) rules.push({ field: 'lead_score', op: 'gte', value: String(minScore) })
      if (noContactFilter) {
        // resolveSmartList (SmartLists.tsx:91-98) já trata value !== 'true'
        // como o caso "ausente" (email/phone IS NULL) — nenhuma mudança
        // necessária em SmartLists.tsx.
        rules.push({ field: 'has_email', op: 'eq', value: 'false' })
        rules.push({ field: 'has_phone', op: 'eq', value: 'false' })
      } else {
        if (hasEmailFilter) rules.push({ field: 'has_email', op: 'eq', value: 'true' })
        if (hasPhoneFilter) rules.push({ field: 'has_phone', op: 'eq', value: 'true' })
      }
      if (unsubEmailFilter) rules.push({ field: 'unsubscribed_email', op: 'eq', value: 'true' })
      if (unsubWaFilter) rules.push({ field: 'unsubscribed_whatsapp', op: 'eq', value: 'true' })

      const unmapped: string[] = []
      if (search.trim()) unmapped.push('busca por texto')
      if (categoryFilter.length > 0) unmapped.push('categoria')
      if (formFilter) unmapped.push('formulário de origem')

      const { error } = await supabase.from('smart_lists').insert({
        name,
        color: '#3B82F6',
        filters: { operator: 'AND' as const, rules },
        org_id: org.id,
      })
      if (error) throw error
      return unmapped
    },
    onSuccess: (unmapped) => {
      setShowSaveSmartList(false)
      setSaveSmartListName('')
      invalidateSmartLists(qc)
      toast.success(
        unmapped.length > 0
          ? `Smart list criada. Não foi possível levar: ${unmapped.join(', ')}.`
          : 'Smart list criada com todos os filtros atuais.',
        { duration: 6000 },
      )
    },
    onError: (e: Error) => toast.error('Erro ao salvar smart list: ' + e.message),
  })

  // Fase 4.1 — "validar WhatsApp em massa". Hoje só rodava de dentro de uma
  // campanha (CampaignContactHealth.tsx) — o usuário só descobria número
  // inválido depois de montar o disparo. Mesmo endpoint, mesmo BATCH=100.
  const { data: connectedWaInstance } = useQuery<{ id: string; instance_name: string } | null>({
    queryKey: ['leads-connected-wa-instance', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name')
        .eq('org_id', org!.id)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle()
      return data as { id: string; instance_name: string } | null
    },
    enabled: !!org?.id,
    staleTime: 30_000,
  })

  // Fase 4.1 — ações de enriquecimento (buscar e-mail, CNPJ, WhatsApp),
  // extraídas para o hook compartilhado com o Radar de Oportunidades.
  const {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  } = useLeadEnrichmentActions({
    leads,
    selected,
    connectedWaInstanceId: connectedWaInstance?.id ?? null,
    onEnriched: () => invalidateLeads(qc),
    onCnpjEnriched: () => { invalidateLeads(qc); invalidateSmartLists(qc) },
  })

  // Fase 4.2 — detecção de duplicados sem IA (telefone/site normalizados,
  // nome+cidade via pg_trgm — migration 291). Só detecção/visibilidade por
  // ora; decidir o que fazer com cada par fica com o usuário (abrir o lead,
  // excluir manualmente) — mesclar automaticamente é um passo maior, fora
  // deste escopo.
  interface DuplicatePair {
    lead_id_a: string; lead_name_a: string
    lead_id_b: string; lead_name_b: string
    match_reason: string; score: number
  }
  const [showDuplicates, setShowDuplicates] = useState(false)
  const { data: duplicatePairs = [], isLoading: loadingDuplicates } = useQuery<DuplicatePair[]>({
    queryKey: ['lead-duplicates', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('find_duplicate_leads' as never, { p_limit: 100 } as never)
      if (error) throw error
      return (data ?? []) as DuplicatePair[]
    },
    enabled: showDuplicates && !!org?.id,
    staleTime: 60_000,
  })
  const MATCH_REASON_LABEL: Record<string, string> = {
    mesmo_telefone: 'Mesmo telefone',
    mesmo_site: 'Mesmo site',
    nome_similar: 'Nome parecido',
  }
  const MATCH_REASON_ICON: Record<string, React.ReactNode> = {
    mesmo_telefone: <Phone size={11} weight="fill" />,
    mesmo_site: <Globe size={11} weight="fill" />,
    nome_similar: <TextAa size={11} weight="fill" />,
  }
  // Os pares podem envolver leads fora da página atual — busca direta em vez
  // de depender do array `leads` (só a página carregada), senão o clique só
  // funcionaria por coincidência.
  async function openLeadById(leadId: string) {
    const { data } = await supabase.from('leads').select('*').eq('id', leadId).single()
    if (data) { setShowDuplicates(false); setViewingLead(data as DbLead) }
  }

  // Fase 4.3 — qualificar perfil por IA sob demanda, em massa. Opt-in,
  // sempre mostra o consumo ANTES do clique (regra de ouro do plano) e nunca
  // muda o status do pipeline (só tag + nota) — decisão explícita do usuário.
  interface AiQuota { count: number; limit: number; plan: string; resets_in: number }
  const [qualifyConfirm, setQualifyConfirm] = useState<AiQuota | null>(null)
  const [qualifying, setQualifying] = useState(false)
  const [qualifyResult, setQualifyResult] = useState<{ processed: number; taggedPromising: number; taggedWeak: number; classifiedNeutral: number; skippedInsufficientData: number; quotaExhausted: boolean; quotaErrorReason: string | null; total: number } | null>(null)

  async function openQualifyConfirm() {
    const { data, error } = await supabase.rpc('get_my_ai_quota' as never)
    if (error || !data) { toast.error('Não foi possível verificar a cota de IA.'); return }
    setQualifyConfirm(data as AiQuota)
  }

  async function runBulkQualify() {
    const ids = Array.from(selected)
    setQualifyConfirm(null)
    setQualifying(true)
    const CHUNK = 50 // mesmo limite do qualify-leads-manual (MAX_LEADS_PER_CALL)
    let processed = 0, taggedPromising = 0, taggedWeak = 0, classifiedNeutral = 0, skippedInsufficientData = 0, quotaExhausted = false
    let quotaErrorReason: string | null = null
    try {
      const { data: { session } } = await supabase.auth.getSession()
      for (let i = 0; i < ids.length; i += CHUNK) {
        const batch = ids.slice(i, i + CHUNK)
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/qualify-leads-manual`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ lead_ids: batch }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) { toast.error(json?.error ?? 'Erro ao qualificar leads'); break }
        processed += json.processed ?? 0
        taggedPromising += json.tagged_promising ?? 0
        taggedWeak += json.tagged_weak ?? 0
        classifiedNeutral += json.classified_neutral ?? 0
        skippedInsufficientData += json.skipped_insufficient_data ?? 0
        if (json.quota_exhausted) { quotaExhausted = true; quotaErrorReason = json.quota_error_reason ?? null; break }
      }
    } finally {
      setQualifying(false)
    }
    if (taggedPromising + taggedWeak > 0) invalidateLeads(qc)
    setQualifyResult({ processed, taggedPromising, taggedWeak, classifiedNeutral, skippedInsufficientData, quotaExhausted, quotaErrorReason, total: ids.length })
  }

  // Fase 4.4 — classificar a INTENÇÃO da última resposta de WhatsApp por IA,
  // em massa. Opt-in, mesmo padrão da Fase 4.3 (mostra consumo antes do
  // clique, nunca muda status). Complementa a Fase 2.4 (detecção de
  // descadastro, grátis e determinística) — aqui é só leitura de intenção.
  const [classifyConfirm, setClassifyConfirm] = useState<AiQuota | null>(null)
  const [classifying, setClassifying] = useState(false)
  const [classifyResult, setClassifyResult] = useState<{
    processed: number; taggedInteressado: number; taggedSemInteresse: number; taggedDuvida: number
    skippedNoReply: number; quotaExhausted: boolean; total: number
  } | null>(null)

  async function openClassifyConfirm() {
    const { data, error } = await supabase.rpc('get_my_ai_quota' as never)
    if (error || !data) { toast.error('Não foi possível verificar a cota de IA.'); return }
    setClassifyConfirm(data as AiQuota)
  }

  async function runBulkClassify() {
    const ids = Array.from(selected)
    setClassifyConfirm(null)
    setClassifying(true)
    const CHUNK = 50 // mesmo limite do classify-lead-responses (MAX_LEADS_PER_CALL)
    let processed = 0, taggedInteressado = 0, taggedSemInteresse = 0, taggedDuvida = 0, skippedNoReply = 0, quotaExhausted = false
    try {
      const { data: { session } } = await supabase.auth.getSession()
      for (let i = 0; i < ids.length; i += CHUNK) {
        const batch = ids.slice(i, i + CHUNK)
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/classify-lead-responses`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ lead_ids: batch }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) { toast.error(json?.error ?? 'Erro ao classificar respostas'); break }
        processed += json.processed ?? 0
        taggedInteressado += json.tagged_interessado ?? 0
        taggedSemInteresse += json.tagged_sem_interesse ?? 0
        taggedDuvida += json.tagged_duvida ?? 0
        skippedNoReply += json.skipped_no_reply ?? 0
        if (json.quota_exhausted) { quotaExhausted = true; break }
      }
    } finally {
      setClassifying(false)
    }
    if (taggedInteressado + taggedSemInteresse + taggedDuvida > 0) invalidateLeads(qc)
    setClassifyResult({ processed, taggedInteressado, taggedSemInteresse, taggedDuvida, skippedNoReply, quotaExhausted, total: ids.length })
  }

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
    // Achado 16.4: comparar só contra `leads.length` (a página carregada)
    // fazia o checkbox do cabeçalho aparecer desmarcado mesmo com uma
    // seleção maior ativa (ex.: "Selecionar todos os 5.000") — e clicar
    // nele SUBSTITUÍA essa seleção grande pelos ids só da página atual,
    // perdendo silenciosamente milhares de leads já selecionados. Qualquer
    // seleção não vazia limpa; só marca a página quando não há nada selecionado.
    if (selected.size > 0) clearSelection()
    else selectAll(leads.map(l => l.id))
  }

  // Fase 3 — "selecionar todos os N do filtro", não só a página carregada.
  // Mesmo padrão de segurança do export CSV (Leads.tsx exportCSV): só ids,
  // limit de proteção contra OOM em orgs muito grandes.
  const [selectingAllMatching, setSelectingAllMatching] = useState(false)
  async function selectAllMatchingFilter() {
    if (!org?.id) return
    setSelectingAllMatching(true)
    try {
      let q = supabase.from('leads').select('id').limit(50000)
      q = applyLeadFilters(q, {
        search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, minScore,
        favoriteIds: favoriteFilter ? [...userFavSet] : null,
        myLeadsUserId: (myLeadsFilter && user?.id) ? user.id : null,
        ...emailPhoneFilterValues,
        unsubscribedEmail: unsubEmailFilter ? true : null,
        unsubscribedWhatsapp: unsubWaFilter ? true : null,
        source: sourceFilter,
        smartListRules: appliedSmartList ? appliedSmartList.filters.rules : null,
        smartListFavIds: appliedSmartList ? (smartListFavIds ?? null) : null,
      }) as typeof q
      const { data, error } = await q
      if (error) throw error
      const ids = ((data ?? []) as { id: string }[]).map(r => r.id)
      selectAll(ids)
      toast.success(`${ids.length} lead${ids.length !== 1 ? 's' : ''} selecionado${ids.length !== 1 ? 's' : ''}.`)
    } catch (err) {
      toast.error('Erro ao selecionar todos: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSelectingAllMatching(false)
    }
  }

  async function exportCSV() {
    if (exporting) return
    setExporting(true)
    try {
      let target: DbLead[]

      if (selected.size > 0) {
        // Achado 16.2: `selected` pode conter ids de leads fora da página
        // carregada (ex.: "Selecionar todos os N que batem com o filtro")
        // — filtrar só o array `leads` em memória perdia toda seleção que
        // não estivesse na página atual, exportando um CSV muito menor do
        // que o número anunciado no botão. Busca direto do banco por id.
        target = await fetchInIdChunks(Array.from(selected), chunk =>
          supabase
            .from('leads')
            .select('id,name,email,phone,city,state,category,status,tags,lead_score,rating,assigned_to,created_by,created_at,source,radar_status,address,website')
            .in('id', chunk) as unknown as PromiseLike<{ data: DbLead[] | null; error: { message: string } | null }>
        )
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
          // is_favorite/favorited_at removidos: coluna morta desde a migration 152
          // (favoritos viraram per-user em lead_favorites) — downloadLeadsCsv nunca
          // usou nenhum dos dois, e o valor da coluna nem reflete o favorito real.
          .select('id,name,email,phone,city,state,category,status,tags,lead_score,rating,assigned_to,created_by,created_at,source,radar_status,address,website')
          .order('created_at', { ascending: false })
          .limit(50000)
        q = applyLeadFilters(q, {
          search,
          statusFilter,
          tagFilter,
          formFilter,
          categoryFilter,
          stateFilter,
          ...emailPhoneFilterValues,
          unsubscribedEmail: unsubEmailFilter ? true : null,
          unsubscribedWhatsapp: unsubWaFilter ? true : null,
          source: sourceFilter,
          smartListRules: appliedSmartList ? appliedSmartList.filters.rules : null,
        smartListFavIds: appliedSmartList ? (smartListFavIds ?? null) : null,
          minScore,
          favoriteIds: favoriteFilter ? [...userFavSet] : null,
          myLeadsUserId: (myLeadsFilter && user?.id) ? user.id : null,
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

      // Fase 7.5 — rastro de quem exportou dado pessoal em massa (LGPD).
      supabase.rpc('log_export_event' as never, { p_event_type: 'leads_exported', p_count: target.length } as never)
        .then(({ error }) => { if (error) console.warn('[export] log_export_event falhou:', error.message) })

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
              Todo e-mail enviado inclui link de descadastro. Você (controlador dos dados
              destes leads) é responsável por contatar apenas estabelecimentos empresariais,
              não pessoas físicas.
            </p>
          </div>
          <button
            onClick={() => {
              localStorage.setItem('leads-legal-banner-closed', 'true')
              setShowLegalBanner(false)
            }}
            className="text-blue-400 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-200 flex-shrink-0"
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
          <Button
            variant="outline"
            onClick={() => setShowImport(true)}
            disabled={isOverStorageCap}
            title={isOverStorageCap ? 'Base de leads no limite — libere espaço ou faça upgrade pra importar mais' : undefined}
          >
            <UploadSimple size={16} weight="bold" />
            Importar CSV
          </Button>
          <Button
            variant="outline"
            onClick={() => setShowGSheetsImport(true)}
            disabled={isOverStorageCap}
            title={isOverStorageCap ? 'Base de leads no limite — libere espaço ou faça upgrade pra importar mais' : 'Importar do Google Sheets'}
          >
            <GoogleLogo size={16} weight="fill" className="text-[#EA4335]" />
            Google Sheets
          </Button>
          <Button
            variant="outline"
            onClick={() => setShowCreate(true)}
            disabled={isOverStorageCap}
            title={isOverStorageCap ? 'Base de leads no limite — libere espaço ou faça upgrade pra adicionar mais' : undefined}
          >
            <Plus size={16} weight="bold" />
            Adicionar manual
          </Button>
          <Button variant="outline" onClick={() => setShowDuplicates(true)} title="Detecta prováveis duplicados por telefone, site ou nome parecido — sem custo de IA">
            <UsersThree size={16} />
            Detectar duplicados
          </Button>
          <Button
            onClick={() => setShowSearch(true)}
            className="btn-shimmer"
            data-tour="btn-search-leads"
            disabled={isOverStorageCap}
            title={isOverStorageCap ? 'Base de leads no limite — libere espaço ou faça upgrade pra buscar mais' : undefined}
          >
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

      {/* Fase 5 — capacidade da BASE de leads (eixo "estoque", nunca reseta —
          distinto da cota de captura acima). Radar pendente/arquivado conta
          pro teto mas é invisível nesta tela, então o desdobramento é
          obrigatório aqui — senão o usuário fica cheio sem entender por quê. */}
      {leadsStorageCap != null && (
        <div className="relative rounded-xl border overflow-hidden">
          <div className={`absolute top-0 left-0 right-0 h-0.5 ${isOverStorageCap ? 'bg-destructive' : isNearStorageCap ? 'bg-amber-400' : 'bg-brand-navy'}`} />
          <div className="p-4 flex items-center gap-4">
            <div className="w-9 h-9 rounded-lg bg-brand-navy/10 flex items-center justify-center flex-shrink-0">
              <Buildings size={17} className="text-brand-navy" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-medium">Base de leads</span>
                <span className="text-sm font-bold tabular-nums">
                  {leadsStored.toLocaleString('pt-BR')}
                  <span className="text-muted-foreground font-normal"> / {leadsStorageCap.toLocaleString('pt-BR')}</span>
                </span>
              </div>
              <Progress
                value={storagePercent}
                className={`h-2 ${isOverStorageCap ? '[&>div]:bg-destructive' : isNearStorageCap ? '[&>div]:bg-amber-500' : '[&>div]:bg-brand-navy'}`}
              />
              {(radarBreakdown && (radarBreakdown.pendente > 0 || radarBreakdown.arquivado > 0)) && (
                <p className="text-[11px] text-muted-foreground mt-1.5">
                  Inclui {radarBreakdown.pendente} do Radar pendentes e {radarBreakdown.arquivado} arquivados — não aparecem nesta lista, mas ocupam a base.
                </p>
              )}
              {isOverStorageCap && (
                <p className="text-xs text-destructive mt-1.5 flex items-center gap-1">
                  🚫 Base no limite — novos leads não serão criados até você liberar espaço ou fazer upgrade. Nenhum lead existente foi apagado.
                </p>
              )}
              {isNearStorageCap && !isOverStorageCap && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5">
                  ⚠️ Base perto do limite — considere liberar espaço ou fazer upgrade.
                </p>
              )}
              {!isOverStorageCap && !isNearStorageCap && captureRate30d != null && captureRate30d > 0 && (() => {
                const daysLeft = Math.ceil((leadsStorageCap - leadsStored) / captureRate30d)
                if (daysLeft > 180) return null // ritmo baixo demais pra projeção fazer sentido
                return (
                  <p className="text-[11px] text-muted-foreground mt-1.5">
                    No seu ritmo de captura (~{captureRate30d.toFixed(1)}/dia), sua base enche em ~{daysLeft} dia{daysLeft !== 1 ? 's' : ''}.
                  </p>
                )
              })()}
            </div>
            <Button variant="outline" size="sm" className="h-7 text-xs flex-shrink-0" onClick={() => setShowLiberarEspaco(true)}>
              Liberar espaço
            </Button>
          </div>
        </div>
      )}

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

            {/* Filtro "Meus leads" — desde a migration 152, member já tem CRUD em
                todos os leads da org (RLS deixou de isolar por usuário), então
                esse autofiltro (assigned_to/created_by = eu) passou a ser tão
                útil pra member filtrar a própria carteira quanto já era pra admin. */}
            <button
              onClick={() => { setMyLeadsFilter(v => !v); resetPagination(); clearSelection() }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                myLeadsFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy dark:text-white'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title={myLeadsFilter ? 'Mostrar todos os leads' : 'Mostrar apenas meus leads'}
            >
              <Users size={13} weight={myLeadsFilter ? 'fill' : 'regular'} />
              Meus leads
            </button>

            {/* Fase 3 — filtros que o Smart Lists já tinha e o Leads não */}
            <button
              onClick={() => {
                setHasEmailFilter(v => !v)
                setNoContactFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasEmailFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy dark:text-white'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com e-mail"
            >
              Tem e-mail
            </button>
            <button
              onClick={() => {
                setHasPhoneFilter(v => !v)
                setNoContactFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasPhoneFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy dark:text-white'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com telefone"
            >
              Tem telefone
            </button>
            <button
              onClick={() => {
                setNoContactFilter(v => !v)
                setHasEmailFilter(false)
                setHasPhoneFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                noContactFilter
                  ? 'bg-destructive/10 border-destructive/40 text-destructive'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Leads sem e-mail e sem telefone cadastrados"
            >
              Sem contato
            </button>
            <button
              onClick={() => { setUnsubEmailFilter(v => !v); resetPagination(); clearSelection() }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                unsubEmailFilter
                  ? 'bg-destructive/10 border-destructive/40 text-destructive'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com opt-out de e-mail"
            >
              Opt-out e-mail
            </button>
            <button
              onClick={() => { setUnsubWaFilter(v => !v); resetPagination(); clearSelection() }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                unsubWaFilter
                  ? 'bg-destructive/10 border-destructive/40 text-destructive'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com opt-out de WhatsApp"
            >
              Opt-out WhatsApp
            </button>
            {/* Task 3 do plano do selo de 24h — filtro client-side sobre a
                pagina ja carregada (ver comentario perto de lastWaReplyByLead). */}
            <button
              onClick={() => { setWithin24hFilter(v => !v); resetPagination(); clearSelection() }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                within24hFilter
                  ? 'bg-green-500/10 border-green-500/40 text-green-700 dark:text-green-400'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads que responderam no WhatsApp nas últimas 24h (considera apenas os leads já carregados nesta página)"
            >
              Dentro de 24h
            </button>
            <CustomSelect
              value={sourceFilter ?? '__any__'}
              onValueChange={v => { setSourceFilter(v === '__any__' ? null : v); resetPagination(); clearSelection() }}
              options={[
                { value: '__any__', label: 'Qualquer origem' },
                { value: 'google_maps', label: 'Google Maps' },
                { value: 'csv', label: 'CSV' },
                { value: 'form', label: 'Formulário' },
                { value: 'manual', label: 'Manual' },
                { value: 'api', label: 'API' },
              ]}
              size="sm"
              className="w-36"
            />

            {/* Fase 3 — aplicar Smart List existente como filtro */}
            {smartListsData.length > 0 && (
              <CustomSelect
                value={appliedSmartListId ?? '__none__'}
                onValueChange={v => { setAppliedSmartListId(v === '__none__' ? null : v); resetPagination(); clearSelection() }}
                options={[
                  { value: '__none__', label: 'Nenhuma smart list' },
                  ...smartListsData.map(sl => ({ value: sl.id, label: sl.name })),
                ]}
                placeholder="Aplicar Smart List…"
                size="sm"
                className="w-40"
              />
            )}
            <button
              onClick={() => setShowSaveSmartList(true)}
              className="px-2.5 py-1.5 text-xs rounded-lg font-medium border border-border text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-all duration-150"
              title="Salvar os filtros atuais como uma Smart List"
            >
              Salvar como Smart List
            </button>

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
                      ? 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30 dark:text-white'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <Tag size={12} />
                  {tagFilter ?? 'Tag'}
                  {tagFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setTagFilter(null); setShowTagDropdown(false); resetPagination(); clearSelection() }}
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
                      ? 'bg-brand-blue/10 text-brand-blue border-brand-blue/30 dark:text-white'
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
                      ? 'bg-brand-navy/10 text-brand-navy border-brand-navy/30 dark:text-white'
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
            {activeFilterCount > 0 && (
              <div className="flex items-center gap-2 mt-2 text-xs text-muted-foreground">
                <span>{activeFilterCount} filtro{activeFilterCount !== 1 ? 's' : ''} ativo{activeFilterCount !== 1 ? 's' : ''}</span>
                <button onClick={clearAllFilters} className="font-semibold text-brand-blue hover:underline">
                  Limpar todos
                </button>
              </div>
            )}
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
                {/* Fase 3 — atribuir a outro membro (mesmo padrão do Pipeline, Pipeline.tsx:228-235) */}
                {teamMembers.length > 0 && (
                  <CustomSelect
                    value=""
                    onValueChange={v => bulkAssignMutation.mutate({ ids: Array.from(selected), memberId: v === 'unassign' ? null : v })}
                    options={[
                      { value: 'unassign', label: 'Sem atribuição' },
                      ...teamMembers.map(m => ({ value: m.id, label: m.name })),
                    ]}
                    placeholder="Atribuir para…"
                    size="sm"
                    className="w-40 h-7"
                  />
                )}
                {/* Fase 3 — adicionar ao grupo (mesmo insert de LeadGroupDetail.tsx AddLeadsDialog) */}
                {leadGroups.length > 0 && (
                  <CustomSelect
                    value=""
                    onValueChange={groupId => bulkAddToGroupMutation.mutate({ ids: Array.from(selected), groupId })}
                    options={leadGroups.map(g => ({ value: g.id, label: g.name }))}
                    placeholder="Adicionar ao grupo…"
                    size="sm"
                    className="w-44 h-7"
                  />
                )}
                {/* Fase 4.1 — enriquecimento grátis (RDAP), sem custo de IA */}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={findingEmails}
                  onClick={bulkFindEmails}
                  title="Busca e-mail via RDAP nos leads selecionados sem e-mail (grátis, sem IA)"
                >
                  {findingEmails ? <CircleNotch size={13} className="animate-spin" /> : <EnvelopeSimple size={13} />}
                  {findingEmails ? 'Buscando…' : 'Buscar e-mails'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={findingCnpjRdap}
                  onClick={bulkFindCnpj}
                  title="Descobre o CNPJ via RDAP do domínio .br (grátis, sem custo de IA) — habilita o Enriquecer CNPJ abaixo"
                >
                  {findingCnpjRdap ? <CircleNotch size={13} className="animate-spin" /> : <IdentificationCard size={13} />}
                  {findingCnpjRdap ? 'Buscando…' : 'Descobrir CNPJ'}
                </Button>
                {/* Enriquecimento pelo site do lead (migrations 605–607): só aparece com o recurso liberado e a permissão can_enrich_leads */}
                <BulkSiteEnrichButton leads={leads} selected={selected} onDone={() => invalidateLeads(qc)} />
                {(() => {
                  // Enriquecer CNPJ só funciona pra leads que JÁ têm um CNPJ
                  // cadastrado (a função consulta a Receita Federal pelo
                  // número exato — não descobre CNPJ a partir do nome).
                  // Leads do Google Maps nunca vêm com CNPJ; só entra se o
                  // usuário digitar manualmente na edição do lead. Mostrar a
                  // contagem ANTES do clique evita o "cliquei e não fez nada".
                  const cnpjEligibleCount = leads.filter(l => selected.has(l.id) && !!l.cnpj).length
                  // Fase 27.15: ação paga e sem cancelamento no meio — acima
                  // de 10 leads (mesmo teto usado em Radar.tsx), confirma
                  // antes com a estimativa real de tempo (limite 10/min).
                  const handleBulkEnrichCnpj = () => {
                    if (cnpjEligibleCount <= 10) {
                      bulkEnrichCnpj()
                      return
                    }
                    const estimatedMinutes = Math.ceil((cnpjEligibleCount * 6.5) / 60)
                    confirm({
                      title: `Enriquecer CNPJ de ${cnpjEligibleCount} leads?`,
                      description: `A API pública tem limite de 10/min, então isso leva cerca de ${estimatedMinutes} minuto${estimatedMinutes > 1 ? 's' : ''} — e não é possível cancelar no meio.`,
                      confirmLabel: 'Enriquecer',
                      onConfirm: bulkEnrichCnpj,
                    })
                  }
                  return (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!!cnpjProgress || cnpjEligibleCount === 0}
                      onClick={handleBulkEnrichCnpj}
                      title={cnpjEligibleCount > 0
                        ? 'Enriquece dados da empresa a partir do CNPJ já cadastrado (limite de 10/min da API pública)'
                        : 'Nenhum selecionado tem CNPJ cadastrado — Google Maps não fornece CNPJ. Digite o CNPJ manualmente na edição do lead pra habilitar.'}
                    >
                      {cnpjProgress
                        ? <><CircleNotch size={13} className="animate-spin" /> CNPJ {cnpjProgress.done}/{cnpjProgress.total}</>
                        : <><IdentificationCard size={13} /> Enriquecer CNPJ{cnpjEligibleCount > 0 ? ` (${cnpjEligibleCount})` : ''}</>
                      }
                    </Button>
                  )
                })()}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={validatingWhatsApp || !connectedWaInstance}
                  onClick={bulkValidateWhatsApp}
                  title={connectedWaInstance ? 'Verifica se o número tem WhatsApp ativo' : 'Nenhuma instância de WhatsApp conectada'}
                >
                  {validatingWhatsApp ? <CircleNotch size={13} className="animate-spin" /> : <WhatsappLogo size={13} weight="fill" />}
                  {validatingWhatsApp ? 'Validando…' : 'Validar WhatsApp'}
                </Button>
                {/* Fase 4.3 — sempre opt-in, sempre mostra consumo antes do clique.
                    Achado urgente (2026-08-03): faltava o gate de plano — org
                    Básico via o botão e conseguia clicar (o backend bloqueava
                    a escrita, mas o botão não devia nem existir aqui). */}
                {org && canUseAiQualify(org.plan) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={qualifying}
                    onClick={openQualifyConfirm}
                    title="Qualifica o perfil dos leads selecionados por IA — consome cota semanal"
                  >
                    {qualifying ? <CircleNotch size={13} className="animate-spin" /> : <Robot size={13} weight="fill" />}
                    {qualifying ? 'Qualificando…' : 'Qualificar por IA'}
                  </Button>
                )}
                {/* Fase 4.4 — classificar a intenção da última resposta de WhatsApp,
                    complementa a Fase 2.4 (opt-out, grátis) com leitura de intenção */}
                {(() => {
                  const eligibleReplyCount = leads.filter(l => selected.has(l.id) && !!lastWaReplyByLead.get(l.id)).length
                  return (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={classifying || eligibleReplyCount === 0}
                      onClick={openClassifyConfirm}
                      title={eligibleReplyCount > 0
                        ? 'Classifica a intenção da última resposta de WhatsApp por IA — consome cota semanal'
                        : 'Nenhum selecionado tem resposta de WhatsApp registrada'}
                    >
                      {classifying ? <CircleNotch size={13} className="animate-spin" /> : <ChatCircleText size={13} weight="fill" />}
                      {classifying ? 'Classificando…' : `Classificar respostas${eligibleReplyCount > 0 ? ` (${eligibleReplyCount})` : ''}`}
                    </Button>
                  )
                })()}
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
          ) : within24hFilter && visibleLeads.length === 0 ? (
            // Task 3 do plano do selo de 24h — distinto do "Nenhum lead
            // encontrado" acima: aqui existem leads na página, só nenhum
            // dentro da janela de 24h, então as CTAs de "adicionar"/"buscar"
            // não fariam sentido.
            <div className="p-14 text-center">
              <p className="font-semibold">Nenhum lead dentro da janela de 24h</p>
              <p className="text-sm text-muted-foreground mt-1">
                Nenhum lead desta página respondeu no WhatsApp nas últimas 24h.
              </p>
            </div>
          ) : (
            <>
              {/* Mobile: card list (< 768px) */}
              <div className="md:hidden divide-y">
                {visibleLeads.map(lead => (
                  <button
                    key={lead.id}
                    onClick={() => setViewingLead(lead)}
                    className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-muted/50 transition-colors"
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
                        {lead.status && <span className="flex-shrink-0">· {getStatusConfig(lead.status, pipelineStages).label}</span>}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {/* Desktop/tablet: table header */}
              <div className="hidden md:flex px-5 py-2.5 border-b items-center gap-3 bg-muted/30 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                <button
                  onClick={toggleAll}
                  role="checkbox"
                  aria-checked={selected.size > 0}
                  aria-label={selected.size > 0 ? 'Limpar seleção' : 'Selecionar leads desta página'}
                  className="flex-shrink-0 w-9 flex justify-center"
                >
                  {selected.size > 0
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
                  {total > leads.length && (
                    <button
                      onClick={selectAllMatchingFilter}
                      disabled={selectingAllMatching}
                      className="normal-case tracking-normal text-[10px] px-1.5 py-0.5 rounded-md bg-brand-blue/10 text-brand-blue border border-brand-blue/30 font-semibold hover:bg-brand-blue/20 transition-colors disabled:opacity-50"
                      title={`Selecionar todos os ${total} leads que batem com os filtros atuais, não só esta página`}
                    >
                      {selectingAllMatching ? 'Selecionando…' : `Selecionar todos os ${total.toLocaleString('pt-BR')}`}
                    </button>
                  )}
                </span>
                <span className="w-40 hidden sm:block">Contato</span>
                {/* Fase 3 — ordenar clicando no cabeçalho. Alterna rating/recent;
                    ordenação por offset (não mistura com o cursor keyset de 'recent'). */}
                <button
                  onClick={() => { setSortBy(v => v === 'rating' ? 'recent' : 'rating'); resetPagination() }}
                  className={`w-20 hidden md:flex items-center gap-1 hover:text-foreground transition-colors ${sortBy === 'rating' ? 'text-foreground' : ''}`}
                  title="Ordenar por avaliação"
                >
                  Avaliação
                  {sortBy === 'rating' && <CaretDown size={10} weight="bold" />}
                </button>
                <span className="w-32 hidden xl:block">Última interação</span>
                <span className="w-28 text-right hidden lg:block">Status</span>
                <span className="w-16 text-right">Ações</span>
              </div>

              <div className="hidden md:block divide-y">
                {visibleLeads.map(lead => (
                  <LeadRow
                    key={lead.id}
                    lead={lead}
                    stages={pipelineStages}
                    selected={selected.has(lead.id)}
                    assignedMember={lead.assigned_to ? (teamMembersById.get(lead.assigned_to) ?? null) : null}
                    lastInteraction={lastInteractionByLead.get(lead.id) ?? null}
                    respondedAt={lastWaReplyByLead.get(lead.id) ?? null}
                    onToggle={e => selectWithRange(lead.id, e.shiftKey, visibleLeads.map(l => l.id))}
                    onView={() => setViewingLead(lead)}
                    onEdit={() => setEditingLead(lead)}
                    onToggleFavorite={() => handleToggleFavorite(lead.id)}
                    isFavoriteToggling={pendingFavToggleIds.has(lead.id)}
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
          stages={pipelineStages}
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

      {/* Fase 3 — salvar os filtros atuais como Smart List */}
      {showSaveSmartList && (
        <Dialog open onOpenChange={v => !v && setShowSaveSmartList(false)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Salvar filtros como Smart List</DialogTitle>
            </DialogHeader>
            <div className="space-y-2">
              <Input
                value={saveSmartListName}
                onChange={e => setSaveSmartListName(e.target.value)}
                placeholder="Nome da smart list"
                autoFocus
              />
              <p className="text-[11px] text-muted-foreground">
                Busca por texto, categoria e formulário de origem não têm equivalente em
                Smart Lists — se estiverem ativos, não entram na lista salva (você será avisado).
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowSaveSmartList(false)}>Cancelar</Button>
              <Button
                onClick={() => saveAsSmartListMutation.mutate(saveSmartListName.trim())}
                disabled={!saveSmartListName.trim() || saveAsSmartListMutation.isPending}
              >
                {saveAsSmartListMutation.isPending ? 'Salvando...' : 'Salvar'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 4.1 — picker de e-mail ambíguo, componente compartilhado com o
          Radar de Oportunidades (useLeadEnrichmentActions alimenta os dois). */}
      <AmbiguousEmailPickerDialog
        queue={ambiguousEmailQueue}
        onChange={setAmbiguousEmailQueue}
        onApply={applyAmbiguousEmailPicks}
        onClose={() => setAmbiguousEmailQueue([])}
      />

      {/* Fase 4.2 — resultado da detecção de duplicados */}
      {showDuplicates && (
        <Dialog open onOpenChange={v => !v && setShowDuplicates(false)}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Prováveis duplicados</DialogTitle>
              {!loadingDuplicates && duplicatePairs.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {duplicatePairs.length} par{duplicatePairs.length !== 1 ? 'es' : ''} encontrado{duplicatePairs.length !== 1 ? 's' : ''}
                </p>
              )}
            </DialogHeader>
            {loadingDuplicates ? (
              <div className="flex justify-center py-8"><CircleNotch size={22} className="animate-spin text-muted-foreground/40" /></div>
            ) : duplicatePairs.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">Nenhum duplicado provável encontrado.</p>
            ) : (
              <div className="max-h-96 overflow-y-auto space-y-2 pr-1">
                {duplicatePairs.map(pair => (
                  <div
                    key={`${pair.lead_id_a}-${pair.lead_id_b}`}
                    className="border rounded-xl p-3 hover:border-brand-blue/40 hover:bg-brand-blue/[0.02] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded-md">
                        {MATCH_REASON_ICON[pair.match_reason]}
                        {MATCH_REASON_LABEL[pair.match_reason] ?? pair.match_reason}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <button
                        className="group flex items-start gap-1.5 w-full text-left"
                        onClick={() => openLeadById(pair.lead_id_a)}
                      >
                        <span className="text-xs font-semibold leading-snug line-clamp-2 group-hover:text-brand-blue group-hover:underline">
                          {pair.lead_name_a}
                        </span>
                        <ArrowSquareOut size={11} className="mt-0.5 flex-shrink-0 text-muted-foreground/0 group-hover:text-brand-blue/70 transition-colors" />
                      </button>
                      <div className="h-px bg-border/60" />
                      <button
                        className="group flex items-start gap-1.5 w-full text-left"
                        onClick={() => openLeadById(pair.lead_id_b)}
                      >
                        <span className="text-xs font-semibold leading-snug line-clamp-2 group-hover:text-brand-blue group-hover:underline">
                          {pair.lead_name_b}
                        </span>
                        <ArrowSquareOut size={11} className="mt-0.5 flex-shrink-0 text-muted-foreground/0 group-hover:text-brand-blue/70 transition-colors" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[10px] text-muted-foreground mt-3 pt-3 border-t border-border/60">
              Detecção determinística (telefone, site ou nome+cidade parecidos) — sem custo de IA.
              Clique num nome pra abrir o lead e decidir o que fazer (editar, excluir).
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowDuplicates(false)}>Fechar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 4.3 — confirmação com o consumo real ANTES do clique (regra de
          ouro do plano: nunca gastar cota sem o usuário ver o custo antes) */}
      {qualifyConfirm && (
        <Dialog open onOpenChange={v => !v && setQualifyConfirm(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Robot size={16} className="text-violet-600" weight="fill" />
                Qualificar {selected.size} lead{selected.size !== 1 ? 's' : ''} por IA
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p>
                Cota semanal (plano <strong>{qualifyConfirm.plan}</strong>): <strong>{qualifyConfirm.count}</strong> de{' '}
                <strong>{qualifyConfirm.limit}</strong> qualificações já usadas — renova em{' '}
                <strong>{qualifyConfirm.resets_in} dia{qualifyConfirm.resets_in !== 1 ? 's' : ''}</strong>.
              </p>
              <p className="text-muted-foreground">
                Isso vai consumir até <strong>{selected.size}</strong> qualificações
                {selected.size > Math.max(0, qualifyConfirm.limit - qualifyConfirm.count) && (
                  <> — restam só <strong>{Math.max(0, qualifyConfirm.limit - qualifyConfirm.count)}</strong> essa semana; o lote para automaticamente se a cota acabar no meio, sem perder o que já foi feito.</>
                )}.
              </p>
              <p className="text-xs text-muted-foreground">
                Só adiciona uma tag e uma nota explicando a análise — nunca move o status do pipeline.
              </p>
              {(() => {
                const insufficientCount = leads.filter(l => selected.has(l.id) && !(
                  (l.rating != null && l.review_count != null) ||
                  l.business_status != null ||
                  !!(l.notes && l.notes.trim()) ||
                  !!lastWaReplyByLead.get(l.id)
                )).length
                if (insufficientCount === 0) return null
                return (
                  <p className="text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2">
                    {insufficientCount} de {selected.size} selecionados não têm avaliação, notas ou histórico de WhatsApp suficiente — esses não vão consumir cota (a IA não seria capaz de responder com confiança).
                  </p>
                )
              })()}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setQualifyConfirm(null)}>Cancelar</Button>
              <Button onClick={runBulkQualify}>Confirmar e qualificar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 4.3 — resultado, incluindo o caso "esgotou no meio" (7.3/plano) */}
      {qualifyResult && (
        <Dialog open onOpenChange={v => !v && setQualifyResult(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Qualificação por IA concluída</DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p>{qualifyResult.processed} de {qualifyResult.total} leads processados.</p>
              <ul className="text-muted-foreground space-y-0.5 list-disc list-inside">
                <li>{qualifyResult.taggedPromising} perfil promissor</li>
                <li>{qualifyResult.taggedWeak} perfil fraco</li>
                <li>{qualifyResult.classifiedNeutral} avaliados pela IA, sem sinal forte o bastante</li>
                <li>{qualifyResult.skippedInsufficientData} sem dado suficiente pra avaliar — cota preservada</li>
              </ul>
              {qualifyResult.quotaExhausted && (
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                  <p className="text-xs font-semibold">
                    {qualifyResult.quotaErrorReason === 'plan_not_allowed'
                      ? `Seu plano não inclui qualificação por IA — ${qualifyResult.processed} de ${qualifyResult.total} leads processados.`
                      : `Cota semanal de IA esgotou após ${qualifyResult.processed} de ${qualifyResult.total} leads — o restante não foi processado.`}
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => { setQualifyResult(null); navigate('/billing?section=ai-quota') }}>
                      Comprar mais cota
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setQualifyResult(null)}>Parar por aqui</Button>
                  </div>
                </div>
              )}
            </div>
            {!qualifyResult.quotaExhausted && (
              <DialogFooter>
                <Button onClick={() => setQualifyResult(null)}>Fechar</Button>
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 4.4 — confirmação da classificação de intenção da resposta */}
      {classifyConfirm && (
        <Dialog open onOpenChange={v => !v && setClassifyConfirm(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ChatCircleText size={16} className="text-violet-600" weight="fill" />
                Classificar respostas de {selected.size} lead{selected.size !== 1 ? 's' : ''}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p>
                Cota semanal (plano <strong>{classifyConfirm.plan}</strong>): <strong>{classifyConfirm.count}</strong> de{' '}
                <strong>{classifyConfirm.limit}</strong> qualificações já usadas — renova em{' '}
                <strong>{classifyConfirm.resets_in} dia{classifyConfirm.resets_in !== 1 ? 's' : ''}</strong>.
              </p>
              <p className="text-xs text-muted-foreground">
                Só adiciona uma tag e uma nota explicando a análise — nunca move o status do pipeline. Leads sem
                resposta de WhatsApp registrada são pulados automaticamente, sem consumir cota.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setClassifyConfirm(null)}>Cancelar</Button>
              <Button onClick={runBulkClassify}>Confirmar e classificar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 4.4 — resultado, incluindo o caso "esgotou no meio" (7.3/plano) */}
      {classifyResult && (
        <Dialog open onOpenChange={v => !v && setClassifyResult(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Classificação de respostas concluída</DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p>{classifyResult.processed} de {classifyResult.total} leads processados.</p>
              <ul className="text-muted-foreground space-y-0.5 list-disc list-inside">
                <li>{classifyResult.taggedInteressado} respondeu demonstrando interesse</li>
                <li>{classifyResult.taggedSemInteresse} respondeu sem interesse</li>
                <li>{classifyResult.taggedDuvida} respondeu com dúvida</li>
                <li>{classifyResult.skippedNoReply} sem resposta de WhatsApp — cota preservada</li>
              </ul>
              {classifyResult.quotaExhausted && (
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                  <p className="text-xs font-semibold">
                    Cota semanal de IA esgotou após {classifyResult.processed} de {classifyResult.total} leads — o restante não foi processado.
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => { setClassifyResult(null); navigate('/billing?section=ai-quota') }}>
                      Comprar mais cota
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setClassifyResult(null)}>Parar por aqui</Button>
                  </div>
                </div>
              )}
            </div>
            {!classifyResult.quotaExhausted && (
              <DialogFooter>
                <Button onClick={() => setClassifyResult(null)}>Fechar</Button>
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
      )}

      {/* Fase 5.3/7.6 — "Liberar espaço": lista de buckets → preview → purga
          com confirmação digitada pra volumes altos. Nunca apaga sem o
          usuário ver exatamente o quê e confirmar. */}
      {showLiberarEspaco && (
        <Dialog open onOpenChange={v => { if (!v) { setShowLiberarEspaco(false); setPurgeBucket(null); setPurgePreview(null); setPurgeConfirmText(''); setSmartSuggestions(null) } }}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Liberar espaço na base de leads</DialogTitle>
            </DialogHeader>
            {!purgeBucket ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Escolha um grupo pra ver exatamente quais leads seriam apagados antes de confirmar. Nada é apagado nesta etapa.
                </p>
                <button
                  onClick={openSmartSuggestions}
                  className="w-full text-left p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/20 hover:bg-amber-100/60 dark:hover:bg-amber-900/30 transition-colors"
                >
                  <p className="text-sm font-medium flex items-center gap-1.5">
                    <Lightbulb size={14} weight="fill" className="text-amber-500" /> Sugestão inteligente
                  </p>
                  <p className="text-xs text-muted-foreground">Ranqueia por valor (sem contato, nunca respondeu, score baixo, antigo, negócio fechado) — você escolhe o que realmente apagar.</p>
                </button>
                {PURGE_BUCKETS.map(b => (
                  <button
                    key={b.key}
                    onClick={() => openPurgePreview(b.key)}
                    className="w-full text-left p-3 rounded-xl border hover:bg-muted transition-colors"
                  >
                    <p className="text-sm font-medium">{b.label}</p>
                    <p className="text-xs text-muted-foreground">{b.description}</p>
                  </button>
                ))}
              </div>
            ) : purgeBucket === SMART_BUCKET_KEY ? (
              !smartSuggestions ? (
                <div className="py-6 flex items-center justify-center text-sm text-muted-foreground">
                  <CircleNotch size={16} className="animate-spin mr-2" /> Gerando sugestão...
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm">
                    <strong>{selectedSmartIds.size}</strong> de {smartSuggestions.length} sugeridos selecionados pra apagar. Desmarque o que quiser manter.
                  </p>
                  {smartSuggestions.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Nenhum lead acumulou sinal suficiente pra sugestão agora — sua base está limpa.</p>
                  ) : (
                    <div className="rounded-lg border max-h-64 overflow-y-auto divide-y">
                      {smartSuggestions.map(s => {
                        const checked = selectedSmartIds.has(s.id)
                        return (
                          <label key={s.id} className="flex items-start gap-2 px-3 py-2 text-xs hover:bg-muted/50 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => setSelectedSmartIds(prev => {
                                const next = new Set(prev)
                                if (checked) next.delete(s.id); else next.add(s.id)
                                return next
                              })}
                              className="mt-0.5"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-medium">{s.name}</span>
                                <span className="text-muted-foreground flex-shrink-0">{new Date(s.created_at).toLocaleDateString('pt-BR')}</span>
                              </div>
                              <div className="flex items-center gap-1 flex-wrap mt-1">
                                {s.reasons.map(r => (
                                  <span key={r} className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 text-[10px]">
                                    {REASON_LABELS[r] ?? r}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </label>
                        )
                      })}
                    </div>
                  )}
                  {selectedSmartIds.size >= PURGE_TYPED_CONFIRM_THRESHOLD && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-destructive">
                        Volume alto — digite exatamente "{selectedSmartIds.size}" pra confirmar que quer apagar tudo isso:
                      </p>
                      <Input value={purgeConfirmText} onChange={e => setPurgeConfirmText(e.target.value)} placeholder={String(selectedSmartIds.size)} />
                    </div>
                  )}
                </div>
              )
            ) : !purgePreview ? (
              <div className="py-6 flex items-center justify-center text-sm text-muted-foreground">
                <CircleNotch size={16} className="animate-spin mr-2" /> Carregando pré-visualização...
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm">
                  <strong>{purgePreview.total}</strong> lead{purgePreview.total !== 1 ? 's' : ''} ser{purgePreview.total !== 1 ? 'ão' : 'á'} apagado{purgePreview.total !== 1 ? 's' : ''} permanentemente — {PURGE_BUCKETS.find(b => b.key === purgeBucket)?.label}.
                </p>
                {purgePreview.total === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhum lead corresponde a este grupo agora.</p>
                ) : (
                  <div className="rounded-lg border max-h-48 overflow-y-auto">
                    {purgePreview.sample.map(s => (
                      <div key={s.id} className="px-3 py-1.5 text-xs border-b last:border-b-0 flex items-center justify-between">
                        <span className="truncate">{s.name}</span>
                        <span className="text-muted-foreground flex-shrink-0 ml-2">{new Date(s.created_at).toLocaleDateString('pt-BR')}</span>
                      </div>
                    ))}
                    {purgePreview.total > purgePreview.sample.length && (
                      <p className="px-3 py-1.5 text-[11px] text-muted-foreground">
                        ...e mais {purgePreview.total - purgePreview.sample.length}.
                      </p>
                    )}
                  </div>
                )}
                {purgePreview.total >= PURGE_TYPED_CONFIRM_THRESHOLD && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-destructive">
                      Volume alto — digite exatamente "{purgePreview.total}" pra confirmar que quer apagar tudo isso:
                    </p>
                    <Input value={purgeConfirmText} onChange={e => setPurgeConfirmText(e.target.value)} placeholder={String(purgePreview.total)} />
                  </div>
                )}
              </div>
            )}
            <DialogFooter>
              {purgeBucket && (
                <Button variant="outline" onClick={() => { setPurgeBucket(null); setPurgePreview(null); setPurgeConfirmText(''); setSmartSuggestions(null) }}>Voltar</Button>
              )}
              <Button variant="outline" onClick={() => { setShowLiberarEspaco(false); setPurgeBucket(null); setPurgePreview(null); setPurgeConfirmText(''); setSmartSuggestions(null) }}>
                {purgeBucket ? 'Cancelar' : 'Fechar'}
              </Button>
              {purgeBucket === SMART_BUCKET_KEY && smartSuggestions && selectedSmartIds.size > 0 && (
                <Button
                  onClick={confirmSmartPurge}
                  disabled={purging || (selectedSmartIds.size >= PURGE_TYPED_CONFIRM_THRESHOLD && purgeConfirmText.trim() !== String(selectedSmartIds.size))}
                  className="bg-destructive hover:bg-destructive/90"
                >
                  {purging ? <CircleNotch size={14} className="animate-spin" /> : null}
                  {purging ? 'Apagando…' : `Apagar ${selectedSmartIds.size} lead${selectedSmartIds.size !== 1 ? 's' : ''}`}
                </Button>
              )}
              {purgeBucket && purgeBucket !== SMART_BUCKET_KEY && purgePreview && purgePreview.total > 0 && (
                <Button
                  onClick={confirmPurge}
                  disabled={purging || (purgePreview.total >= PURGE_TYPED_CONFIRM_THRESHOLD && purgeConfirmText.trim() !== String(purgePreview.total))}
                  className="bg-destructive hover:bg-destructive/90"
                >
                  {purging ? <CircleNotch size={14} className="animate-spin" /> : null}
                  {purging ? 'Apagando…' : `Apagar ${purgePreview.total} lead${purgePreview.total !== 1 ? 's' : ''}`}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

