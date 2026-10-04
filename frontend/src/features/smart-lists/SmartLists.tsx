import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  FunnelSimple, Plus, Trash, PencilSimple, Users,
  CircleNotch, X, FloppyDisk, Lightning,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { invalidateSmartLists } from '@/shared/lib/invalidate'
import { Button } from '@/shared/ui/button'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { ColorPickerTrigger } from '@/shared/ui/color-picker'
import { toast } from 'sonner'
import type { DbSmartList, SmartListRule, SmartListDefinition } from '@/shared/types/database'

// ── Filter helpers ────────────────────────────────────────────────────────────

const FIELD_OPTIONS: { value: SmartListRule['field']; label: string; type: 'enum' | 'number' | 'text' | 'bool' | 'tag' }[] = [
  { value: 'status',                label: 'Status do lead',       type: 'enum' },
  { value: 'lead_score',            label: 'Score',                type: 'number' },
  { value: 'tags',                  label: 'Tag',                  type: 'tag' },
  { value: 'city',                  label: 'Cidade',               type: 'text' },
  { value: 'state',                 label: 'Estado (UF)',          type: 'text' },
  { value: 'source',                label: 'Origem',               type: 'enum' },
  { value: 'has_email',             label: 'Tem e-mail',           type: 'bool' },
  { value: 'has_phone',             label: 'Tem telefone',         type: 'bool' },
  { value: 'is_favorite',           label: 'Favorito',             type: 'bool' },
  { value: 'unsubscribed_email',    label: 'Descadastrado email',  type: 'bool' },
  { value: 'unsubscribed_whatsapp', label: 'Descadastrado WA',     type: 'bool' },
]

const OP_BY_TYPE: Record<string, { value: SmartListRule['op']; label: string }[]> = {
  enum:   [{ value: 'eq', label: 'é igual a' }, { value: 'neq', label: 'não é' }],
  number: [{ value: 'gte', label: '≥' }, { value: 'lte', label: '≤' }],
  text:   [{ value: 'contains', label: 'contém' }, { value: 'eq', label: 'é exatamente' }],
  tag:    [{ value: 'contains', label: 'tem a tag' }, { value: 'not_contains', label: 'não tem a tag' }],
  bool:   [{ value: 'eq', label: '' }],
}

const ENUM_VALUES: Partial<Record<SmartListRule['field'], { value: string; label: string }[]>> = {
  status: [
    { value: 'novo', label: 'Novo' },
    { value: 'em_contato', label: 'Em contato' },
    { value: 'qualificado', label: 'Qualificado' },
    { value: 'descartado', label: 'Descartado' },
  ],
  source: [
    { value: 'google_maps', label: 'Google Maps' },
    { value: 'manual', label: 'Manual' },
    { value: 'csv', label: 'CSV' },
    { value: 'api', label: 'API' },
  ],
}

const BOOL_VALUES = [{ value: 'true', label: 'Sim' }, { value: 'false', label: 'Não' }]

// Escapa caracteres especiais do LIKE/ILIKE para evitar wildcard injection
// Usuário digitando "%" ou "_" não deve virar coringa na query
function escapeLike(v: string): string {
  return v.replace(/[%_\\]/g, c => '\\' + c)
}

// Fase 9 da auditoria: regra sem valor selecionado não é rejeitada em lugar
// nenhum — vira filtro silenciosamente errado em applyFilters (booleano sem
// valor cai no branch "Não"; city/state com "contém" vazio vira ilike '%%',
// que bate com tudo; lead_score vazio vira gte 0, um no-op). Bloqueia salvar
// e pré-visualizar até toda regra ter um valor real.
function findIncompleteRuleIndex(rules: SmartListRule[]): number {
  return rules.findIndex(r => String(r.value ?? '').trim() === '')
}

// Fase 9 da auditoria: a regra "Favorito" filtrava leads.is_favorite — coluna
// morta desde a migration 152 (favoritos moveram pra lead_favorites,
// por-usuário). RLS de lead_favorites já escopa pro usuário atual, então não
// precisa passar user_id explícito. Só busca se a lista de regras de fato
// usa is_favorite — evita uma query extra no caso comum.
export async function fetchFavoriteIdsIfNeeded(rules: SmartListRule[]): Promise<string[] | null> {
  if (!rules.some(r => r.field === 'is_favorite')) return null
  const { data } = await supabase.from('lead_favorites').select('lead_id')
  return ((data ?? []) as { lead_id: string }[]).map(r => r.lead_id)
}

// Fase 13 da auditoria (13.7): exportada pra Leads.tsx poder compor as regras
// da Smart List DIRETO na mesma query de leads (list/count/export), em vez de
// resolver pra um array de IDs primeiro e filtrar por `.in('id', [...])` — que
// em org grande (Business: até 15.000 leads) gera uma URL de ~560KB e cai em
// 414/400 no Kong. Composto como filtro de coluna normal, não tem esse teto.
export function applyFilters(
  query: ReturnType<typeof supabase['from']>,
  rules: SmartListRule[],
  favIds: string[] | null = null,
): ReturnType<typeof supabase['from']> {
  // Mesmo motivo de src/lib/leadFilters.ts: o tipo do builder encadeado do
  // Supabase muda a cada .eq()/.ilike()/.is() — any é o escape hatch já
  // usado aqui, coberto pelo retorno tipado ReturnType<typeof supabase['from']>.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q = query as any
  for (const rule of rules) {
    const { field, op, value } = rule
    switch (field) {
      case 'lead_score':
        if (op === 'gte') q = q.gte('lead_score', Number(value))
        else if (op === 'lte') q = q.lte('lead_score', Number(value))
        break
      case 'status':
      case 'source':
        if (op === 'eq') q = q.eq(field, value)
        else if (op === 'neq') q = q.neq(field, value)
        break
      case 'tags':
        // not_contains construía o literal de array do Postgres à mão
        // (`{${value}}`), sem escapar — uma tag com vírgula virava dois
        // elementos, e uma tag com `}`/`"` quebrava o parser do array e
        // gerava 400. Passar o array pro `.not()` (mesmo serializador
        // seguro que `.contains()` já usa) resolve os dois casos.
        if (op === 'contains') q = q.contains('tags', [value])
        else if (op === 'not_contains') q = q.not('tags', 'cs', [value])
        break
      case 'city':
      case 'state':
        if (op === 'contains') q = q.ilike(field, `%${escapeLike(value)}%`)
        else if (op === 'eq') q = q.ilike(field, escapeLike(value))
        break
      case 'has_email':
        if (value === 'true') q = q.not('email', 'is', null)
        else q = q.is('email', null)
        break
      case 'has_phone':
        if (value === 'true') q = q.not('phone', 'is', null)
        else q = q.is('phone', null)
        break
      case 'is_favorite': {
        const ids = favIds ?? []
        q = value === 'true'
          ? q.in('id', ids.length > 0 ? ids : ['00000000-0000-0000-0000-000000000000'])
          : q.not('id', 'in', `(${ids.length > 0 ? ids.join(',') : '00000000-0000-0000-0000-000000000000'})`)
        break
      }
      case 'unsubscribed_email':
        q = q.eq('unsubscribed_email', value === 'true')
        break
      case 'unsubscribed_whatsapp':
        q = q.eq('unsubscribed_whatsapp', value === 'true')
        break
    }
  }
  return q
}

export async function resolveSmartList(orgId: string, filters: SmartListDefinition): Promise<string[]> {
  // Fase 13 da auditoria: sem regra nenhuma, applyFilters não aplica filtro
  // algum e a query de baixo devolveria TODOS os leads da org — o inverso do
  // que uma Smart List vazia deveria significar. Isso acontece de verdade
  // quando delete_tag remove a única regra restante de uma lista. Fail-closed:
  // lista sem regra resolve pra 0 leads, nunca pra org inteira.
  if (filters.rules.length === 0) return []

  // Sem .limit() explícito, PostgREST retorna no máximo 1000 linhas (default).
  // Busca em batches de 1000 para cobrir planos business (até 15.000 leads).
  // Fase 13 da auditoria (13.6): .range() sem .order() não garante página
  // estável — o Postgres pode devolver a mesma linha em duas páginas (rows
  // duplicadas na lista final) ou pular uma linha inteira (lead nunca entra
  // na campanha) se houver qualquer escrita concorrente entre as chamadas.
  // .order('id') fixa um cursor determinístico.
  const allIds: string[] = []
  const PAGE = 1000
  let offset = 0
  const favIds = await fetchFavoriteIdsIfNeeded(filters.rules)
  while (true) {
    let q = supabase
      .from('leads')
      .select('id')
      .eq('org_id', orgId)
      .neq('status', 'descartado')
      // Oportunidades do Radar pendentes/recusadas não entram em Smart Lists
      // (que alimentam campanhas) — mesmo filtro do Leads.tsx.
      .or('radar_status.is.null,radar_status.eq.aceito')
      .order('id')
      .range(offset, offset + PAGE - 1)
    q = applyFilters(q, filters.rules, favIds) as typeof q
    // Fase 9 da auditoria: erro descartado silenciosamente devolvia lista
    // truncada/vazia "com sucesso" — usada pra montar destinatário de campanha,
    // então uma falha de rede virava "0 leads selecionados" sem nenhum aviso.
    const { data, error } = await q
    if (error) throw error
    const ids = (data ?? []).map((r: { id: string }) => r.id)
    allIds.push(...ids)
    if (ids.length < PAGE) break  // última página — sai do loop
    offset += PAGE
  }
  return allIds
}

// ── Component ─────────────────────────────────────────────────────────────────

const COLORS = ['#3B82F6', '#06B6D4', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#F97316']

export default function SmartListsPage() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [showEditor, setShowEditor] = useState(false)
  const [editing, setEditing] = useState<DbSmartList | null>(null)

  const { data: lists = [], isLoading } = useQuery<DbSmartList[]>({
    queryKey: ['smart-lists', org?.id],
    queryFn: async () => {
      const { data } = await supabase.from('smart_lists').select('*').eq('org_id', org!.id).order('created_at', { ascending: false })
      return (data ?? []) as DbSmartList[]
    },
    enabled: !!org?.id,
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('smart_lists').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { invalidateSmartLists(qc); toast.success('Lista excluída') },
    onError: () => toast.error('Erro ao excluir'),
  })

  // Realtime: smart lists criadas/editadas/excluídas por outro membro da
  // equipe, e contadores de lead recalculados quando QUALQUER lead da org
  // muda (novo lead, status, tags, etc. — qualquer um pode afetar qualquer
  // filtro de smart list, então invalida todos os contadores de uma vez).
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`smart-lists-${org.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'smart_lists',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        const updated = payload.new as DbSmartList
        qc.setQueryData<DbSmartList[]>(['smart-lists', org.id], old =>
          old ? old.map(l => l.id === updated.id ? { ...l, ...updated } : l) : old
        )
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'smart_lists',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ['smart-lists', org.id] })
      })
      .on('postgres_changes', {
        event: 'DELETE',
        schema: 'public',
        table: 'smart_lists',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        const deletedId = (payload.old as { id?: string }).id
        if (!deletedId) return
        qc.setQueryData<DbSmartList[]>(['smart-lists', org.id], old =>
          old ? old.filter(l => l.id !== deletedId) : old
        )
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'leads',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        // Qualquer alteração em leads pode mudar o resultado de qualquer
        // filtro — invalida todos os contadores (prefixo do query key).
        qc.invalidateQueries({ queryKey: ['smart-list-count'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  function openNew() { setEditing(null); setShowEditor(true) }
  function openEdit(list: DbSmartList) { setEditing(list); setShowEditor(true) }

  return (
    <div className="space-y-6">
      {dialog}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Smart Lists</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Segmentos dinâmicos — sempre atualizados ao visualizar ou filtrar leads. Ao usar numa campanha, a lista de destinatários é fixada no momento da criação.
          </p>
        </div>
        <Button onClick={openNew}><Plus size={16} weight="bold" /> Nova smart list</Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><CircleNotch size={24} className="animate-spin text-muted-foreground/40" /></div>
      ) : lists.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center space-y-3 bg-card rounded-2xl border">
          <div className="w-14 h-14 rounded-2xl bg-brand-blue/10 flex items-center justify-center">
            <FunnelSimple size={26} className="text-brand-blue" />
          </div>
          <p className="text-lg font-semibold">Nenhuma smart list ainda</p>
          <p className="text-sm text-muted-foreground max-w-xs">
            Crie segmentos de leads com filtros dinâmicos para usar em campanhas sem precisar selecionar manualmente.
          </p>
          <Button onClick={openNew} className="mt-2"><Plus size={15} weight="bold" /> Criar primeira smart list</Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {lists.map(list => (
            <SmartListCard
              key={list.id}
              list={list}
              orgId={org!.id}
              onEdit={() => openEdit(list)}
              onDelete={isAdmin ? () => confirm({
                title: `Excluir "${list.name}"?`,
                description: 'A lista será excluída permanentemente. Campanhas que usaram esta lista não são afetadas.',
                onConfirm: () => deleteMutation.mutate(list.id),
              }) : undefined}
            />
          ))}
        </div>
      )}

      {showEditor && (
        <SmartListEditor
          initial={editing}
          onClose={() => setShowEditor(false)}
          onSaved={() => { invalidateSmartLists(qc); setShowEditor(false) }}
        />
      )}
    </div>
  )
}

// ── SmartListCard ─────────────────────────────────────────────────────────────

function SmartListCard({ list, orgId, onEdit, onDelete }: {
  list: DbSmartList
  orgId: string
  onEdit: () => void
  onDelete?: () => void
}) {
  const { data: count, isLoading } = useQuery<number>({
    queryKey: ['smart-list-count', list.id],
    queryFn: async () => {
      const favIds = await fetchFavoriteIdsIfNeeded(list.filters.rules)
      let q = supabase.from('leads').select('id', { count: 'exact', head: true }).eq('org_id', orgId).neq('status', 'descartado')
        .or('radar_status.is.null,radar_status.eq.aceito')
      q = applyFilters(q, list.filters.rules, favIds)
      // Fase 9 da auditoria: erro descartado silenciosamente mostrava "0 leads"
      // pra uma lista saudável quando a query falhava (não quando de fato tinha 0).
      const { count: c, error } = await q
      if (error) throw error
      return c ?? 0
    },
  })

  const ruleCount = list.filters.rules.length

  return (
    <div className="bg-card border rounded-2xl p-4 flex flex-col gap-3 hover:shadow-sm transition-shadow">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg flex-shrink-0 flex items-center justify-center" style={{ background: `${list.color}22` }}>
            <FunnelSimple size={15} style={{ color: list.color }} weight="fill" />
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm leading-tight truncate">{list.name}</p>
            <p className="text-[11px] text-muted-foreground">{ruleCount} filtro{ruleCount !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button onClick={onEdit} className="p-1.5 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
            <PencilSimple size={13} />
          </button>
          {onDelete && (
            <button onClick={onDelete} className="p-1.5 rounded-lg hover:bg-destructive/10 transition-colors text-muted-foreground hover:text-destructive">
              <Trash size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-muted/50 border">
        <Users size={14} className="text-brand-blue flex-shrink-0" />
        {isLoading ? (
          <CircleNotch size={13} className="animate-spin text-muted-foreground/40" />
        ) : (
          <span className="text-sm font-bold">{count?.toLocaleString('pt-BR') ?? 0} lead{count !== 1 ? 's' : ''}</span>
        )}
        <span className="text-[11px] text-muted-foreground ml-auto">agora</span>
      </div>

      <div className="space-y-1">
        {list.filters.rules.slice(0, 3).map((r, i) => (
          <p key={i} className="text-[11px] text-muted-foreground truncate">
            <span className="font-medium text-foreground/70">{FIELD_OPTIONS.find(f => f.value === r.field)?.label ?? r.field}</span>
            {' '}{OP_BY_TYPE[FIELD_OPTIONS.find(f => f.value === r.field)?.type ?? 'text']?.find(o => o.value === r.op)?.label ?? r.op}{' '}
            <span className="font-medium text-foreground/70">{r.value}</span>
          </p>
        ))}
        {list.filters.rules.length > 3 && (
          <p className="text-[10px] text-muted-foreground/60">+{list.filters.rules.length - 3} filtro{list.filters.rules.length - 3 !== 1 ? 's' : ''}</p>
        )}
      </div>
    </div>
  )
}

// ── SmartListEditor ───────────────────────────────────────────────────────────

function SmartListEditor({ initial, onClose, onSaved }: {
  initial: DbSmartList | null
  onClose: () => void
  onSaved: () => void
}) {
  const { org } = useOrg()
  const [name, setName] = useState(initial?.name ?? '')
  const [color, setColor] = useState(initial?.color ?? COLORS[0])
  const [rules, setRules] = useState<SmartListRule[]>(initial?.filters.rules ?? [])
  const [loading, setLoading] = useState(false)
  const [previewCount, setPreviewCount] = useState<number | null>(null)
  const [previewing, setPreviewing] = useState(false)

  function addRule() {
    setRules(prev => [...prev, { field: 'status', op: 'eq', value: 'novo' }])
  }

  function removeRule(i: number) {
    setRules(prev => prev.filter((_, idx) => idx !== i))
  }

  function updateRule(i: number, partial: Partial<SmartListRule>) {
    setRules(prev => prev.map((r, idx) => idx === i ? { ...r, ...partial } : r))
  }

  async function preview() {
    if (!org) return
    const incompleteIdx = findIncompleteRuleIndex(rules)
    if (incompleteIdx !== -1) {
      const fieldLabel = FIELD_OPTIONS.find(f => f.value === rules[incompleteIdx].field)?.label ?? rules[incompleteIdx].field
      toast.error(`Filtro "${fieldLabel}" está sem valor selecionado`)
      return
    }
    setPreviewing(true)
    try {
      const favIds = await fetchFavoriteIdsIfNeeded(rules)
      let q = supabase.from('leads').select('id', { count: 'exact', head: true }).eq('org_id', org.id).neq('status', 'descartado')
        .or('radar_status.is.null,radar_status.eq.aceito')
      q = applyFilters(q, rules, favIds)
      const { count, error } = await q
      if (error) throw error
      setPreviewCount(count ?? 0)
    } catch {
      toast.error('Erro ao calcular prévia da lista')
    } finally {
      setPreviewing(false)
    }
  }

  async function save() {
    if (!name.trim()) { toast.error('Nome obrigatório'); return }
    if (!org) return
    const incompleteIdx = findIncompleteRuleIndex(rules)
    if (incompleteIdx !== -1) {
      const fieldLabel = FIELD_OPTIONS.find(f => f.value === rules[incompleteIdx].field)?.label ?? rules[incompleteIdx].field
      toast.error(`Filtro "${fieldLabel}" está sem valor selecionado`)
      return
    }
    setLoading(true)
    try {
      const payload = { name: name.trim(), color, filters: { operator: 'AND' as const, rules }, org_id: org.id, updated_at: new Date().toISOString() }
      if (initial) {
        const { error } = await supabase.from('smart_lists').update(payload).eq('id', initial.id)
        if (error) throw error
      } else {
        const { error } = await supabase.from('smart_lists').insert(payload)
        if (error) throw error
      }
      toast.success(initial ? 'Lista atualizada' : 'Smart list criada')
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setLoading(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-card rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <h3 className="font-bold text-base">{initial ? 'Editar smart list' : 'Nova smart list'}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Name + color */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Nome</label>
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="Ex: Leads quentes de SP"
                className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Cor</label>
              <div className="flex gap-2 flex-wrap items-center">
                {COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-7 h-7 rounded-lg border-2 transition-all ${color === c ? 'border-foreground scale-110' : 'border-transparent'}`}
                    style={{ background: c }}
                  />
                ))}
                <ColorPickerTrigger
                  value={color}
                  onChange={setColor}
                  presets={COLORS}
                />
              </div>
            </div>
          </div>

          {/* Filter rules */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Filtros (AND)</label>
              <button
                type="button"
                onClick={addRule}
                className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80"
              >
                <Plus size={10} /> Adicionar filtro
              </button>
            </div>

            {rules.length === 0 ? (
              <div className="py-4 text-center text-sm text-muted-foreground border-2 border-dashed rounded-xl">
                Sem filtros = todos os leads da organização
              </div>
            ) : (
              <div className="space-y-2">
                {rules.map((rule, i) => {
                  const fieldMeta = FIELD_OPTIONS.find(f => f.value === rule.field)
                  const ops = OP_BY_TYPE[fieldMeta?.type ?? 'text']
                  const isEnum = fieldMeta?.type === 'enum'
                  const isBool = fieldMeta?.type === 'bool'
                  const enumOpts = ENUM_VALUES[rule.field] ?? BOOL_VALUES
                  return (
                    <div key={i} className="flex items-center gap-2 p-2.5 bg-muted/40 rounded-xl border">
                      {/* Field */}
                      <CustomSelect
                        size="sm"
                        value={rule.field}
                        onValueChange={v => updateRule(i, { field: v as SmartListRule['field'], op: OP_BY_TYPE[FIELD_OPTIONS.find(f => f.value === v)?.type ?? 'text'][0].value, value: '' })}
                        options={FIELD_OPTIONS.map(f => ({ value: f.value, label: f.label }))}
                        className="flex-1 min-w-0"
                      />
                      {/* Operator */}
                      {!isBool && (
                        <CustomSelect
                          size="sm"
                          value={rule.op}
                          onValueChange={v => updateRule(i, { op: v as SmartListRule['op'] })}
                          options={ops}
                          className="w-28 flex-shrink-0"
                        />
                      )}
                      {/* Value */}
                      {(isEnum || isBool) ? (
                        <CustomSelect
                          size="sm"
                          value={rule.value}
                          onValueChange={v => updateRule(i, { value: v })}
                          options={(isBool ? BOOL_VALUES : enumOpts)}
                          className="flex-1 min-w-0"
                        />
                      ) : (
                        <input
                          value={rule.value}
                          onChange={e => updateRule(i, { value: e.target.value })}
                          placeholder={fieldMeta?.type === 'number' ? '0' : 'valor…'}
                          type={fieldMeta?.type === 'number' ? 'number' : 'text'}
                          className="flex-1 min-w-0 text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-1 focus:ring-brand-blue/30"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => removeRule(i)}
                        className="text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Preview */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={preview}
              disabled={previewing}
              className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
            >
              {previewing ? <CircleNotch size={12} className="animate-spin" /> : <Lightning size={12} weight="fill" />}
              Pré-visualizar resultado
            </button>
            {previewCount !== null && !previewing && (
              <span className="text-xs font-bold text-foreground bg-brand-blue/10 px-2 py-0.5 rounded-full">
                {previewCount.toLocaleString('pt-BR')} lead{previewCount !== 1 ? 's' : ''}
              </span>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t flex-shrink-0 flex items-center justify-end gap-3">
          <Button variant="outline" onClick={onClose} disabled={loading}>Cancelar</Button>
          <Button onClick={save} disabled={loading}>
            {loading ? <CircleNotch size={14} className="animate-spin" /> : <FloppyDisk size={14} />}
            {initial ? 'Salvar alterações' : 'Criar smart list'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
