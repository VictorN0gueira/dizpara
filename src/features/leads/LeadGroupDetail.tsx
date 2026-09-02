import { useState, useMemo, useCallback, useEffect } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, MagnifyingGlass, Plus, X, Check,
  EnvelopeSimple, Phone, MapPin, Tag, UserMinus,
  CheckSquare, Square, UsersThree, PencilSimple,
  WarningCircle, CaretLeft, CaretRight, CaretDown,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { invalidateGroups } from '@/shared/lib/invalidate'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Badge } from '@/shared/ui/badge'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/shared/ui/dialog'
import { AlertDialog } from '@/shared/ui/alert-dialog'
import { toast } from 'sonner'
import type { DbLeadGroup, DbLead } from '@/shared/types/database'
import { GroupIcon, GroupFormDialog } from '@/features/leads/LeadGroups'
import { LeadQualitySignals } from '@/features/leads/components/LeadQualitySignals'

// ── Tipos locais ──────────────────────────────────────────────────────────────
interface MemberWithLead {
  id: string
  lead_id: string
  added_at: string
  leads: DbLead | null
}

const STATUS_LABEL: Record<string, string> = {
  novo:        'Novo',
  em_contato:  'Em contato',
  qualificado:  'Qualificado',
  descartado:  'Descartado',
}
const STATUS_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'destructive' | 'secondary'> = {
  novo:       'default',
  em_contato: 'warning',
  qualificado: 'success',
  descartado: 'destructive',
}

// ── Modal de adição de leads ──────────────────────────────────────────────────
function AddLeadsDialog({
  open, group, existingLeadIds, onClose,
}: {
  open: boolean
  group: DbLeadGroup
  existingLeadIds: string[]
  onClose: () => void
}) {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [search, setSearch]               = useState('')
  const [selected, setSelected]           = useState<Set<string>>(new Set())
  const [filterStatus, setFilterStatus]   = useState('todos')
  const [filterRegion, setFilterRegion]   = useState('todos')
  const [filterTag, setFilterTag]         = useState('todos')
  const [filterGroupId, setFilterGroupId] = useState('todos')
  const [filterCategory, setFilterCategory] = useState<string[]>([])
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)
  const [customQty, setCustomQty]         = useState('')
  const [imgFailedIds, setImgFailedIds]   = useState<Set<string>>(new Set())

  const { data: availableLeads = [], isLoading } = useQuery<DbLead[]>({
    queryKey: ['available-leads', group.id, existingLeadIds.join(',')],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('leads')
        .select('id, name, email, phone, city, state, category, status, photo_url, tags, created_at')
        .eq('org_id', group.org_id)
        .neq('status', 'descartado')
        // Oportunidades do Radar pendentes/recusadas não podem ser adicionadas
        // a um grupo (que também alimenta campanhas) — mesmo filtro do Leads.tsx.
        .or('radar_status.is.null,radar_status.eq.aceito')
        .order('name')
        .limit(500)
      if (error) throw error
      // Exclusão dos leads já no grupo feita em memória (não via .not('id','in',...))
      // — um grupo com muitos membros gerava uma URL com centenas/milhares de UUIDs
      // crus, arriscando estourar o limite de tamanho de URL/header e falhar com
      // um 4xx silencioso. O candidato já vem limitado a 500 leads, então filtrar
      // aqui é barato e sem esse risco.
      const excludeSet = new Set(existingLeadIds)
      return ((data ?? []) as DbLead[]).filter(l => !excludeSet.has(l.id))
    },
    enabled: open,
  })

  // Vínculos de todos os leads com grupos da org (para filtro de membros)
  const { data: allGroupMembers = [] } = useQuery<{ lead_id: string; group_id: string }[]>({
    queryKey: ['all-group-members-brief', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_group_members')
        .select('lead_id, group_id')
        .eq('org_id', org!.id)
        .limit(10000)
      if (error) throw error
      return (data ?? []) as { lead_id: string; group_id: string }[]
    },
    enabled: open && !!org,
  })

  // Lista resumida de grupos (para as opções do filtro de vínculo)
  const { data: allGroups = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['all-groups-brief', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_groups')
        .select('id, name')
        .eq('org_id', org!.id)
        .order('name')
      if (error) throw error
      return (data ?? []) as { id: string; name: string }[]
    },
    enabled: open && !!org,
  })

  const leadsInAnyGroup = useMemo(
    () => new Set(allGroupMembers.map(m => m.lead_id)),
    [allGroupMembers]
  )

  const leadsInGroupMap = useMemo(() => {
    const map = new Map<string, Set<string>>()
    allGroupMembers.forEach(m => {
      if (!map.has(m.group_id)) map.set(m.group_id, new Set())
      map.get(m.group_id)!.add(m.lead_id)
    })
    return map
  }, [allGroupMembers])

  const uniqueStates = useMemo(() => {
    const set = new Set<string>()
    availableLeads.forEach(l => l.state && set.add(l.state))
    return Array.from(set).sort()
  }, [availableLeads])

  const uniqueTags = useMemo(() => {
    const set = new Set<string>()
    availableLeads.forEach(l => l.tags?.forEach(t => t && set.add(t)))
    return Array.from(set).sort()
  }, [availableLeads])

  const uniqueCategories = useMemo(() => {
    const set = new Set<string>()
    availableLeads.forEach(l => l.category && set.add(l.category))
    return Array.from(set).sort()
  }, [availableLeads])

  const groupMembershipOptions = useMemo(() => [
    { value: 'todos', label: 'Todos os leads' },
    { value: 'sem_grupo', label: 'Sem grupo' },
    ...allGroups
      .filter(g => g.id !== group.id)
      .map(g => ({ value: g.id, label: `Não em: ${g.name}` })),
  ], [allGroups, group.id])

  const filtered = useMemo(() => {
    let list = availableLeads
    if (search) {
      const q = search.toLowerCase()
      list = list.filter(l =>
        l.name.toLowerCase().includes(q) ||
        (l.email ?? '').toLowerCase().includes(q) ||
        (l.phone ?? '').toLowerCase().includes(q) ||
        (l.city ?? '').toLowerCase().includes(q)
      )
    }
    if (filterStatus !== 'todos') list = list.filter(l => l.status === filterStatus)
    if (filterRegion !== 'todos') list = list.filter(l => l.state === filterRegion)
    if (filterTag !== 'todos') list = list.filter(l => l.tags?.includes(filterTag))
    if (filterGroupId === 'sem_grupo') {
      list = list.filter(l => !leadsInAnyGroup.has(l.id))
    } else if (filterGroupId !== 'todos') {
      const inGroup = leadsInGroupMap.get(filterGroupId) ?? new Set()
      list = list.filter(l => !inGroup.has(l.id))
    }
    if (filterCategory.length > 0) list = list.filter(l => l.category && filterCategory.includes(l.category))
    return list
  }, [availableLeads, search, filterStatus, filterRegion, filterTag, filterGroupId, filterCategory, leadsInAnyGroup, leadsInGroupMap])

  const toggleAll = useCallback(() => {
    setSelected(prev =>
      prev.size === filtered.length ? new Set() : new Set(filtered.map(l => l.id))
    )
  }, [filtered])

  const toggle = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  function selectQuantity() {
    const n = parseInt(customQty, 10)
    if (isNaN(n) || n < 1) return
    setSelected(new Set(filtered.slice(0, n).map(l => l.id)))
  }

  const addMutation = useMutation({
    mutationFn: async () => {
      const rows = [...selected].map(lead_id => ({
        group_id: group.id, lead_id, org_id: org!.id,
      }))
      const { error } = await supabase.from('lead_group_members').insert(rows)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      toast.success(`${selected.size} lead${selected.size > 1 ? 's adicionados' : ' adicionado'} ao grupo!`)
      invalidateGroups(qc)
      handleClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  function handleClose() {
    setSelected(new Set()); setSearch('')
    setFilterStatus('todos'); setFilterRegion('todos'); setFilterTag('todos')
    setFilterGroupId('todos'); setFilterCategory([]); setShowCategoryDropdown(false); setCustomQty('')
    onClose()
  }

  const allSelected  = filtered.length > 0 && selected.size === filtered.length
  const someSelected = selected.size > 0 && selected.size < filtered.length

  return (
    <Dialog open={open} onOpenChange={v => !v && handleClose()}>
      <DialogContent className="max-w-3xl flex flex-col gap-4" style={{ maxHeight: '88vh' }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: group.color }}>
              <GroupIcon name={group.icon} size={15} className="text-white" />
            </div>
            <span className="truncate">Adicionar leads — &ldquo;{group.name}&rdquo;</span>
          </DialogTitle>
        </DialogHeader>

        {/* Toolbar: linha 1 = busca full-width; linha 2 = 4 selects iguais */}
        <div className="space-y-2">
          <div className="relative">
            <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <Input
              placeholder="Buscar por nome, email, telefone, cidade..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-9 h-10 text-sm"
            />
            {search && (
              <button
                type="button"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => setSearch('')}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
            <CustomSelect
              value={filterStatus}
              onValueChange={setFilterStatus}
              options={[
                { value: 'todos', label: 'Todos os status' },
                { value: 'novo', label: 'Novo' },
                { value: 'em_contato', label: 'Em contato' },
                { value: 'qualificado', label: 'Qualificado' },
              ]}
              className="h-10 w-full"
            />
            <CustomSelect
              value={filterRegion}
              onValueChange={setFilterRegion}
              options={[
                { value: 'todos', label: 'Todas as regiões' },
                ...uniqueStates.map(uf => ({ value: uf, label: uf })),
              ]}
              className="h-10 w-full"
              disabled={uniqueStates.length === 0}
            />
            <CustomSelect
              value={filterTag}
              onValueChange={setFilterTag}
              options={[
                { value: 'todos', label: 'Todas as tags' },
                ...uniqueTags.map(t => ({ value: t, label: t })),
              ]}
              className="h-10 w-full"
              disabled={uniqueTags.length === 0}
            />
            <CustomSelect
              value={filterGroupId}
              onValueChange={setFilterGroupId}
              options={groupMembershipOptions}
              className="h-10 w-full"
            />
            <div className="relative h-10 w-full">
              <button
                type="button"
                onClick={() => uniqueCategories.length > 0 && setShowCategoryDropdown(v => !v)}
                disabled={uniqueCategories.length === 0}
                className={`flex w-full h-full items-center justify-between rounded-xl border px-3 text-xs font-medium transition-colors ${
                  uniqueCategories.length === 0
                    ? 'border-input bg-background text-muted-foreground opacity-50 cursor-not-allowed'
                    : filterCategory.length > 0
                      ? 'border-brand-navy/40 bg-background text-brand-navy'
                      : 'border-input bg-background text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
                }`}
              >
                <span className="truncate">
                  {filterCategory.length === 0
                    ? 'Todas as categorias'
                    : filterCategory.length === 1
                      ? filterCategory[0]
                      : `${filterCategory.length} categorias`}
                </span>
                <CaretDown size={10} weight="bold" className="text-muted-foreground flex-shrink-0 ml-1" />
              </button>
              {showCategoryDropdown && (
                <>
                  <div className="fixed inset-0 z-[200]" onClick={() => setShowCategoryDropdown(false)} />
                  <div className="absolute top-full left-0 mt-1 z-[201] bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-full max-h-52 overflow-y-auto">
                    {uniqueCategories.map(cat => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFilterCategory(prev =>
                          prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]
                        )}
                        className="w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 hover:bg-muted/60"
                      >
                        <span className={`w-3.5 h-3.5 rounded flex-shrink-0 border flex items-center justify-center ${
                          filterCategory.includes(cat) ? 'bg-brand-navy border-brand-navy' : 'border-border'
                        }`}>
                          {filterCategory.includes(cat) && <Check size={9} weight="bold" className="text-white" />}
                        </span>
                        <span className="truncate">{cat}</span>
                      </button>
                    ))}
                    {filterCategory.length > 0 && (
                      <div className="border-t border-border mt-1 pt-1">
                        <button
                          type="button"
                          onClick={() => { setFilterCategory([]); setShowCategoryDropdown(false) }}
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
          </div>
        </div>

        {/* Selecionar todos + quantidade personalizada + contador */}
        <div className="flex items-center gap-2 text-xs px-1 flex-wrap">
          <button
            type="button"
            className="flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors font-medium"
            onClick={toggleAll}
          >
            {allSelected
              ? <CheckSquare size={15} style={{ color: group.color }} weight="fill" />
              : someSelected ? <CheckSquare size={15} /> : <Square size={15} />
            }
            {allSelected ? 'Desmarcar todos' : 'Selecionar todos'}
          </button>
          <span className="text-muted-foreground/40">|</span>
          <div className="flex items-center gap-1">
            <input
              type="text"
              inputMode="numeric"
              value={customQty}
              onChange={e => setCustomQty(e.target.value.replace(/\D/g, ''))}
              onKeyDown={e => e.key === 'Enter' && selectQuantity()}
              placeholder="Qtd."
              className="w-14 h-7 rounded-md border border-border bg-background px-2 text-xs text-center outline-none focus:ring-1 focus:ring-primary"
            />
            <button
              type="button"
              onClick={selectQuantity}
              disabled={!customQty || parseInt(customQty, 10) < 1}
              className="h-7 px-2.5 rounded-md border border-border text-xs text-muted-foreground hover:text-foreground hover:border-primary/60 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
            >
              Selecionar primeiros
            </button>
          </div>
          <span className="text-muted-foreground ml-auto">
            <span className="font-semibold text-foreground">{filtered.length}</span> lead{filtered.length !== 1 ? 's' : ''} dispon{filtered.length !== 1 ? 'íveis' : 'ível'}
          </span>
        </div>

        {/* Lista — rows com mais espaço */}
        <div className="flex-1 overflow-y-auto rounded-xl border divide-y" style={{ minHeight: 0, maxHeight: '52vh' }}>
          {isLoading ? (
            <div className="p-10 text-center text-sm text-muted-foreground">Carregando leads...</div>
          ) : filtered.length === 0 ? (
            <div className="p-12 text-center">
              <UsersThree size={36} className="text-muted-foreground/30 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">
                {availableLeads.length === 0 ? 'Todos os leads já estão neste grupo' : 'Nenhum resultado para os filtros aplicados'}
              </p>
            </div>
          ) : (
            filtered.map(lead => {
              const isSel = selected.has(lead.id)
              const hasPhoto = lead.photo_url && !imgFailedIds.has(lead.id)
              return (
                <button
                  key={lead.id} type="button" onClick={() => toggle(lead.id)}
                  className="w-full text-left px-4 py-3.5 flex items-center gap-3.5 hover:bg-muted/40 transition-colors"
                  style={isSel ? { background: `${group.color}0f` } : {}}
                >
                  {/* Checkbox */}
                  <div
                    className="w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0 transition-all"
                    style={isSel ? { background: group.color, borderColor: group.color } : { borderColor: '#d1d5db' }}
                  >
                    {isSel && <Check size={11} className="text-white" weight="bold" />}
                  </div>
                  {/* Avatar — foto se houver, senão letra */}
                  <div className="w-10 h-10 rounded-xl overflow-hidden flex-shrink-0 ring-1 ring-border/50 bg-muted">
                    {hasPhoto ? (
                      <img
                        src={lead.photo_url!}
                        alt={lead.name}
                        loading="lazy"
                        className="w-full h-full object-cover"
                        onError={() => setImgFailedIds(prev => new Set(prev).add(lead.id))}
                      />
                    ) : (
                      <div
                        className="w-full h-full flex items-center justify-center text-sm font-bold text-white"
                        style={{ background: isSel ? group.color : '#94a3b8' }}
                      >
                        {lead.name.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                  </div>
                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">{lead.name}</p>
                    <div className="flex items-center gap-x-3 gap-y-0.5 mt-0.5 flex-wrap">
                      {lead.email && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground truncate max-w-[180px]">
                          <EnvelopeSimple size={10} className="flex-shrink-0" />{lead.email}
                        </span>
                      )}
                      {lead.phone && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <Phone size={10} className="flex-shrink-0" />{lead.phone}
                        </span>
                      )}
                      {(lead.city || lead.state) && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <MapPin size={10} className="flex-shrink-0" />
                          {[lead.city, lead.state].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </div>
                  </div>
                  {/* Status badge */}
                  <Badge variant={STATUS_VARIANT[lead.status] ?? 'secondary'} className="text-[10px] flex-shrink-0">
                    {STATUS_LABEL[lead.status] ?? lead.status}
                  </Badge>
                </button>
              )
            })
          )}
        </div>

        <DialogFooter className="border-t pt-3">
          <div className="flex items-center justify-between w-full">
            <p className="text-sm text-muted-foreground">
              {selected.size > 0
                ? <span className="font-semibold" style={{ color: group.color }}>{selected.size} selecionado{selected.size > 1 ? 's' : ''}</span>
                : 'Selecione os leads para adicionar'
              }
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={handleClose}>Cancelar</Button>
              <Button
                onClick={() => addMutation.mutate()}
                disabled={selected.size === 0 || addMutation.isPending}
                style={selected.size > 0 ? { background: group.color, color: '#fff' } : {}}
              >
                {addMutation.isPending
                  ? 'Adicionando...'
                  : `Adicionar${selected.size > 0 ? ` ${selected.size}` : ''} lead${selected.size !== 1 ? 's' : ''}`}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Página de detalhe ─────────────────────────────────────────────────────────
export default function LeadGroupDetailPage() {
  const { id } = useParams<{ id: string }>()
  const qc = useQueryClient()

  const [search, setSearch]               = useState('')
  const [filterStatus, setFilterStatus]   = useState('todos')
  const [addOpen, setAddOpen]             = useState(false)
  const [editOpen, setEditOpen]           = useState(false)
  const [removeTarget, setRemoveTarget]   = useState<MemberWithLead | null>(null)
  const [bulkSelected, setBulkSelected]   = useState<Set<string>>(new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [page, setPage]                   = useState(0)

  const PAGE_SIZE = 20

  const { data: group, isLoading: loadingGroup } = useQuery<DbLeadGroup>({
    queryKey: ['lead-group', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('lead_groups').select('*').eq('id', id!).single()
      if (error) throw error
      return data as DbLeadGroup
    },
    enabled: !!id,
  })

  const { data: members = [], isLoading: loadingMembers } = useQuery<MemberWithLead[]>({
    queryKey: ['group-members', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lead_group_members')
        .select('id, lead_id, added_at, leads(*)')
        .eq('group_id', id!)
        .order('added_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as MemberWithLead[]
    },
    enabled: !!id,
  })

  // Fase 9 da auditoria: sem Realtime, editar o grupo ou adicionar/remover
  // membro em outra aba/sessão só aparecia após reload manual.
  useEffect(() => {
    if (!id) return
    const channel = supabase
      .channel(`lead-group-detail-rt-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lead_groups', filter: `id=eq.${id}` },
        () => qc.invalidateQueries({ queryKey: ['lead-group', id] }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lead_group_members', filter: `group_id=eq.${id}` },
        () => qc.invalidateQueries({ queryKey: ['group-members', id] }))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [id, qc])

  const removeMutation = useMutation({
    mutationFn: async (memberId: string) => {
      const { error } = await supabase.from('lead_group_members').delete().eq('id', memberId)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      toast.success('Lead removido do grupo.')
      invalidateGroups(qc)
      setRemoveTarget(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const bulkRemoveMutation = useMutation({
    mutationFn: async (memberIds: string[]) => {
      const { error } = await supabase.from('lead_group_members').delete().in('id', memberIds)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      toast.success(`${bulkSelected.size} lead${bulkSelected.size > 1 ? 's removidos' : ' removido'}.`)
      invalidateGroups(qc)
      setBulkSelected(new Set())
      setBulkDeleteOpen(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const filtered = useMemo(() => {
    let list = members
    if (search) {
      const q = search.toLowerCase()
      list = list.filter(m =>
        (m.leads?.name ?? '').toLowerCase().includes(q) ||
        (m.leads?.email ?? '').toLowerCase().includes(q) ||
        (m.leads?.phone ?? '').toLowerCase().includes(q) ||
        (m.leads?.city ?? '').toLowerCase().includes(q)
      )
    }
    if (filterStatus !== 'todos') list = list.filter(m => m.leads?.status === filterStatus)
    return list
  }, [members, search, filterStatus])

  // Paginação da lista de membros — 20 por página
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const pageItems = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  useEffect(() => { setPage(0) }, [search, filterStatus])
  useEffect(() => {
    if (page > totalPages - 1) setPage(totalPages - 1)
  }, [page, totalPages])

  const existingLeadIds = useMemo(() => members.map(m => m.lead_id), [members])
  const withEmail  = members.filter(m => m.leads?.email).length
  const withPhone  = members.filter(m => m.leads?.phone).length
  const allChecked = filtered.length > 0 && bulkSelected.size === filtered.length
  const someChecked = bulkSelected.size > 0 && bulkSelected.size < filtered.length

  function toggleBulk(memberId: string) {
    setBulkSelected(prev => {
      const next = new Set(prev)
      if (next.has(memberId)) next.delete(memberId)
      else next.add(memberId)
      return next
    })
  }
  function toggleAllBulk() {
    setBulkSelected(allChecked ? new Set() : new Set(filtered.map(m => m.id)))
  }

  if (loadingGroup) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }
  if (!group) {
    return (
      <div className="text-center py-20">
        <p className="text-muted-foreground">Grupo não encontrado.</p>
        <Link to="/groups"><Button variant="outline" className="mt-4">Voltar</Button></Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* ── Hero ── */}
      <div
        className="rounded-3xl overflow-hidden relative"
        style={{ background: `linear-gradient(135deg, ${group.color}25 0%, ${group.color}0f 100%)`, border: `1.5px solid ${group.color}30` }}
      >
        <div className="absolute -right-12 -top-12 w-48 h-48 rounded-full opacity-10" style={{ background: group.color }} />
        <div className="absolute right-32 bottom-4 w-16 h-16 rounded-full opacity-5" style={{ background: group.color }} />

        <div className="relative p-6 sm:p-8">
          <Link to="/groups" className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors mb-5">
            <ArrowLeft size={13} /> Grupos de Leads
          </Link>

          <div className="flex flex-col sm:flex-row sm:items-start gap-5">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center flex-shrink-0 shadow-lg"
              style={{ background: group.color, boxShadow: `0 8px 24px ${group.color}50` }}
            >
              <GroupIcon name={group.icon} size={28} className="text-white" />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="text-2xl font-extrabold text-foreground">{group.name}</h2>
                  {group.description && <p className="text-sm text-muted-foreground mt-1">{group.description}</p>}
                </div>
                <Button variant="outline" size="sm" onClick={() => setEditOpen(true)} className="gap-1.5 flex-shrink-0">
                  <PencilSimple size={13} /> Editar grupo
                </Button>
              </div>

              <div className="flex flex-wrap gap-3 mt-4">
                {[
                  { label: 'leads no grupo', value: members.length, icon: UsersThree },
                  { label: 'com e-mail',     value: withEmail,      icon: EnvelopeSimple },
                  { label: 'com telefone',   value: withPhone,      icon: Phone },
                ].map(s => (
                  <div
                    key={s.label}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium"
                    style={{ background: `${group.color}18`, color: group.color, border: `1px solid ${group.color}30` }}
                  >
                    <s.icon size={12} weight="fill" />
                    <span className="font-bold">{s.value}</span>
                    <span className="opacity-70">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Toolbar ── */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <Input placeholder="Buscar leads no grupo..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8" />
          {search && (
            <button className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setSearch('')}>
              <X size={13} />
            </button>
          )}
        </div>

        <CustomSelect
          value={filterStatus}
          onValueChange={setFilterStatus}
          options={[
            { value: 'todos', label: 'Todos os status' },
            { value: 'novo', label: 'Novo' },
            { value: 'em_contato', label: 'Em contato' },
            { value: 'qualificado', label: 'Qualificado' },
            { value: 'descartado', label: 'Descartado' },
          ]}
          className="h-9 w-44"
        />

        {bulkSelected.size > 0 && (
          <Button variant="destructive" size="sm" onClick={() => setBulkDeleteOpen(true)} className="gap-1.5">
            <UserMinus size={14} />
            Remover {bulkSelected.size} selecionado{bulkSelected.size > 1 ? 's' : ''}
          </Button>
        )}

        <Button onClick={() => setAddOpen(true)} className="gap-1.5 ml-auto" style={{ background: group.color, color: '#fff' }}>
          <Plus size={14} weight="bold" /> Adicionar leads
        </Button>
      </div>

      {/* ── Tabela ── */}
      <div className="rounded-2xl border bg-card overflow-hidden">
        {/* Cabeçalho */}
        <div className="px-4 py-3 border-b bg-muted/30 flex items-center gap-3">
          <button
            className="w-5 h-5 rounded border-2 flex items-center justify-center flex-shrink-0 transition-all"
            style={allChecked ? { background: group.color, borderColor: group.color } : someChecked ? { background: `${group.color}50`, borderColor: group.color } : { borderColor: '#d1d5db' }}
            onClick={toggleAllBulk}
          >
            {(allChecked || someChecked) && <Check size={10} className="text-white" weight="bold" />}
          </button>
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex-1">Lead</span>
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden sm:block w-36">Contato</span>
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden md:block w-28">Cidade</span>
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden lg:block w-24">Status</span>
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden lg:block w-32">Adicionado</span>
          <span className="w-8" />
        </div>

        {loadingMembers ? (
          <div className="py-16 text-center text-sm text-muted-foreground">Carregando leads...</div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center">
            <UsersThree size={36} className="text-muted-foreground/20 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">
              {members.length === 0 ? 'Este grupo ainda não tem leads.' : 'Nenhum lead corresponde ao filtro.'}
            </p>
            {members.length === 0 && (
              <Button size="sm" className="mt-3 gap-1.5" style={{ background: group.color, color: '#fff' }} onClick={() => setAddOpen(true)}>
                <Plus size={13} weight="bold" /> Adicionar primeiro lead
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y">
            {pageItems.map(member => {
              const lead = member.leads
              const isSel = bulkSelected.has(member.id)
              return (
                <div
                  key={member.id}
                  className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
                  style={isSel ? { background: `${group.color}08` } : {}}
                >
                  <button
                    className="w-5 h-5 rounded border-2 flex items-center justify-center flex-shrink-0 transition-all"
                    style={isSel ? { background: group.color, borderColor: group.color } : { borderColor: '#d1d5db' }}
                    onClick={() => toggleBulk(member.id)}
                  >
                    {isSel && <Check size={10} className="text-white" weight="bold" />}
                  </button>

                  <div className="flex items-center gap-2.5 flex-1 min-w-0">
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white flex-shrink-0"
                      style={{ background: isSel ? group.color : '#94a3b8' }}
                    >
                      {(lead?.name ?? '?').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">{lead?.name ?? 'Lead desconhecido'}</p>
                      {lead?.category && (
                        <p className="text-[11px] text-muted-foreground flex items-center gap-1 truncate">
                          <Tag size={9} />{lead.category}
                        </p>
                      )}
                      {/* Sinais compartilhados (Fase 2.0) — grupo alimenta campanha,
                          então opt-out/WhatsApp inválido precisam aparecer aqui também. */}
                      {lead && <LeadQualitySignals lead={lead} />}
                    </div>
                  </div>

                  <div className="hidden sm:flex flex-col gap-0.5 w-36 min-w-0">
                    {lead?.email && <span className="text-[11px] text-muted-foreground flex items-center gap-1 truncate"><EnvelopeSimple size={10} />{lead.email}</span>}
                    {lead?.phone && <span className="text-[11px] text-muted-foreground flex items-center gap-1"><Phone size={10} />{lead.phone}</span>}
                  </div>

                  {lead?.city && (
                    <span className="hidden md:flex items-center gap-1 text-[11px] text-muted-foreground w-28 truncate">
                      <MapPin size={10} />{lead.city}
                    </span>
                  )}

                  <div className="hidden lg:block w-24">
                    {lead?.status && (
                      <Badge variant={STATUS_VARIANT[lead.status] ?? 'secondary'} className="text-[10px]">
                        {STATUS_LABEL[lead.status]}
                      </Badge>
                    )}
                  </div>

                  <span className="hidden lg:block text-[10px] text-muted-foreground w-32 text-right">
                    {new Date(member.added_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: '2-digit' })}
                  </span>

                  <button
                    onClick={() => setRemoveTarget(member)}
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors flex-shrink-0"
                    title="Remover do grupo"
                  >
                    <X size={13} />
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {filtered.length > 0 && (
          <div className="px-4 py-2.5 border-t bg-muted/20 flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {filtered.length === members.length
                ? `${members.length} lead${members.length !== 1 ? 's' : ''} no grupo`
                : `${filtered.length} de ${members.length} exibidos`}
            </p>
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  title="Página anterior"
                >
                  <CaretLeft size={14} />
                </button>
                <span className="text-xs text-muted-foreground tabular-nums px-1">
                  {page + 1} / {totalPages}
                </span>
                <button
                  onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  title="Próxima página"
                >
                  <CaretRight size={14} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Modais ── */}
      <AddLeadsDialog open={addOpen} group={group} existingLeadIds={existingLeadIds} onClose={() => setAddOpen(false)} />

      <GroupFormDialog
        open={editOpen}
        initial={group}
        onClose={() => {
          setEditOpen(false)
          invalidateGroups(qc)
        }}
      />

      <AlertDialog
        open={!!removeTarget}
        title={`Remover "${removeTarget?.leads?.name}" do grupo?`}
        description="O lead não será excluído do sistema, apenas removido deste grupo."
        confirmLabel="Remover"
        variant="destructive"
        onConfirm={() => removeTarget && removeMutation.mutate(removeTarget.id)}
        onCancel={() => setRemoveTarget(null)}
      />

      <AlertDialog
        open={bulkDeleteOpen}
        title={`Remover ${bulkSelected.size} lead${bulkSelected.size > 1 ? 's' : ''} do grupo?`}
        description={`Os leads serão removidos de "${group.name}" mas não serão apagados do sistema.`}
        confirmLabel={`Remover ${bulkSelected.size} lead${bulkSelected.size > 1 ? 's' : ''}`}
        variant="destructive"
        onConfirm={() => bulkRemoveMutation.mutate([...bulkSelected])}
        onCancel={() => setBulkDeleteOpen(false)}
      />

      {/* Warning icon decorativo para bulk delete */}
      {bulkDeleteOpen && <WarningCircle size={0} className="hidden" />}
    </div>
  )
}
