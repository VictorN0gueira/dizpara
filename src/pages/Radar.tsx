import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { NicheSuggestions } from '@/components/features/leads/NicheSuggestions'
import { toast } from 'sonner'

interface Monitor {
  id: string
  query: string
  location: string
  max_per_scan: number
  scan_interval_days: number
  active: boolean
  last_scan_at: string | null
  created_at: string
}

interface Opportunity {
  id: string
  name: string
  phone: string | null
  website: string | null
  rating: number | null
  category: string | null
  city: string | null
  state: string | null
  radar_monitor_id: string | null
  created_at: string
}

const PLAN_LABELS: Record<string, string> = {
  basico: 'Básico', inicial: 'Starter', pro: 'Pro', business: 'Business',
}

type Frequency = 'diaria' | 'semanal' | 'quinzenal'
const FREQ_DAYS: Record<Frequency, number> = { diaria: 1, semanal: 7, quinzenal: 14 }
function frequencyLabel(f: Frequency): string {
  return f === 'diaria' ? 'Diária' : f === 'quinzenal' ? 'Quinzenal' : 'Semanal'
}
function frequencyDescription(f: Frequency): string {
  return f === 'diaria' ? 'Todo dia às 8h da manhã'
    : f === 'quinzenal' ? 'A cada 15 dias, às 8h da manhã'
    : 'Toda semana, às 8h da manhã'
}
// Subtexto mostrado dentro de cada opção do seletor (cadência + horário)
function frequencySub(f: Frequency): string {
  return f === 'diaria' ? 'Todo dia · 8h' : f === 'quinzenal' ? 'A cada 15 dias · 8h' : 'A cada 7 dias · 8h'
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const d = Math.floor(diff / 86_400_000)
  if (d > 0) return `há ${d} dia${d > 1 ? 's' : ''}`
  const h = Math.floor(diff / 3_600_000)
  if (h > 0) return `há ${h}h`
  const m = Math.floor(diff / 60_000)
  return m > 0 ? `há ${m}min` : 'agora'
}

// Classifica a "temperatura" da oportunidade combinando a avaliação do Google
// (proxy de quão sólido/popular é o negócio) com a completude do contato.
// Quanto melhor avaliado e mais contactável, mais "quente" o lead.
type Temp = { label: string; emoji: string; chip: string; ring: string; avatar: string }
function classifyLead(o: { rating: number | null; phone: string | null; website: string | null }): Temp {
  let score = 0
  if (o.rating != null) score += o.rating >= 4.5 ? 3 : o.rating >= 4.0 ? 2 : o.rating >= 3.5 ? 1 : 0
  if (o.phone) score += 1
  if (o.website) score += 1
  if (score >= 4) return { label: 'Quente', emoji: '🔥', chip: 'bg-red-50 text-red-600 border-red-200', ring: 'border-l-red-400', avatar: 'bg-red-100 text-red-500' }
  if (score >= 2) return { label: 'Morno', emoji: '🌤️', chip: 'bg-amber-50 text-amber-600 border-amber-200', ring: 'border-l-amber-400', avatar: 'bg-amber-100 text-amber-500' }
  return { label: 'Frio', emoji: '❄️', chip: 'bg-sky-50 text-sky-600 border-sky-200', ring: 'border-l-sky-400', avatar: 'bg-sky-100 text-sky-500' }
}

// Categoria do Google às vezes vem genérica ('establishment'); deixa apresentável.
function prettyCategory(c: string | null): string | null {
  if (!c) return null
  const generic = ['establishment', 'point of interest', 'point_of_interest', 'food']
  if (generic.includes(c.toLowerCase())) return null
  return c.charAt(0).toUpperCase() + c.slice(1)
}

export default function RadarPage() {
  const { org, plan, monitorLimit } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const orgId = org?.id

  const [showForm, setShowForm] = useState(false)
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null)
  const [query, setQuery] = useState('')
  const [location, setLocation] = useState('')
  const [maxPerScan, setMaxPerScan] = useState(15)
  const [frequency, setFrequency] = useState<Frequency>('semanal')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const [processingId, setProcessingId] = useState<string | null>(null) // item em aceitar/recusar individual

  const PAGE_SIZE = 8

  // ── Queries ───────────────────────────────────────────────────────────────
  const { data: monitors, isLoading: loadingMonitors, isError: errorMonitors, refetch: refetchMonitors } = useQuery({
    queryKey: ['radar-monitors', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Monitor[]> => {
      const { data, error } = await supabase.from('radar_monitors')
        .select('id, query, location, max_per_scan, scan_interval_days, active, last_scan_at, created_at')
        .eq('org_id', orgId!)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data ?? []
    },
  })

  const { data: opportunities, isLoading: loadingOpps, isError: errorOpps, refetch: refetchOpps } = useQuery({
    queryKey: ['radar-opportunities', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Opportunity[]> => {
      const { data, error } = await supabase.from('leads')
        .select('id, name, phone, website, rating, category, city, state, radar_monitor_id, created_at')
        .eq('org_id', orgId!)
        .eq('radar_status', 'pendente')
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as Opportunity[]
    },
  })

  // Realtime: novos achados / mudanças → atualiza a Caixa e os monitores
  useEffect(() => {
    if (!orgId) return
    const channel = supabase
      .channel(`radar:${orgId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'leads', filter: `org_id=eq.${orgId}` },
        (payload) => {
          // A Caixa só lista radar_status='pendente'. Só invalida quando a mudança
          // toca uma oportunidade pendente (entrou na Caixa, ou saiu por aceite/recusa).
          // Evita re-fetch a cada edição de lead da busca manual em orgs movimentadas.
          const nv = payload.new as { radar_status?: string } | null
          const ov = payload.old as { radar_status?: string } | null
          if (nv?.radar_status === 'pendente' || ov?.radar_status === 'pendente') {
            qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
          }
        })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'radar_monitors', filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] }))
      .subscribe()
    return () => { channel.unsubscribe(); supabase.removeChannel(channel) }
  }, [orgId, qc])

  const activeCount = (monitors ?? []).filter(m => m.active).length
  const atLimit = activeCount >= monitorLimit
  const monitorById = new Map((monitors ?? []).map(m => [m.id, m]))

  // ── Mutations ───────────────────────────────────────────────────────────────
  const createMonitor = useMutation({
    mutationFn: async () => {
      const q = query.trim(), loc = location.trim()
      if (!q || !loc) throw new Error('Preencha o nicho e a cidade.')
      // Vírgula vira múltiplas buscas (produto cartesiano) na varredura, consumindo
      // mais cota do que o cliente espera de um único monitor. Um monitor = um nicho
      // em uma cidade. Para vários, crie monitores separados.
      if (q.includes(',') || loc.includes(','))
        throw new Error('Use um nicho e uma cidade por monitor (sem vírgulas). Crie monitores separados para mais.')
      const { error } = await supabase.from('radar_monitors').insert({
        org_id: orgId!, created_by: user?.id ?? null,
        query: q, location: loc, max_per_scan: maxPerScan, active: true,
        scan_interval_days: FREQ_DAYS[frequency],
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Monitor criado! O Radar vai buscar negócios novos automaticamente.')
      setShowForm(false); setQuery(''); setLocation(''); setMaxPerScan(15); setFrequency('semanal')
      qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] })
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : 'Erro ao criar monitor'
      // Mensagem amigável quando o trigger de limite barra
      toast.error(/plan_limit_exceeded|Limite de/.test(msg)
        ? `Limite de ${monitorLimit} monitor(es) do plano ${PLAN_LABELS[plan] ?? plan} atingido. Pause um ou faça upgrade.`
        : msg)
    },
  })

  const toggleMonitor = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from('radar_monitors').update({ active }).eq('id', id).eq('org_id', orgId!)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] }),
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : 'Erro'
      toast.error(/plan_limit_exceeded|Limite de/.test(msg)
        ? `Limite de ${monitorLimit} monitor(es) ativo(s) atingido. Pause outro antes de ativar este.`
        : msg)
    },
  })

  const deleteMonitor = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('radar_monitors').delete().eq('id', id).eq('org_id', orgId!)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Monitor removido'); qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] }) },
  })

  const updateMonitor = useMutation({
    mutationFn: async (id: string) => {
      const q = query.trim(), loc = location.trim()
      if (!q || !loc) throw new Error('Preencha o nicho e a cidade.')
      if (q.includes(',') || loc.includes(','))
        throw new Error('Use um nicho e uma cidade por monitor (sem vírgulas).')
      const { error } = await supabase.from('radar_monitors')
        .update({ query: q, location: loc, max_per_scan: maxPerScan, scan_interval_days: FREQ_DAYS[frequency] })
        .eq('id', id).eq('org_id', orgId!)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Monitor atualizado!')
      setShowForm(false); setEditingMonitor(null)
      setQuery(''); setLocation(''); setMaxPerScan(15); setFrequency('semanal')
      qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] })
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao atualizar monitor'),
  })

  function openEdit(m: Monitor) {
    const freq: Frequency = m.scan_interval_days === 1 ? 'diaria' : m.scan_interval_days === 14 ? 'quinzenal' : 'semanal'
    setQuery(m.query)
    setLocation(m.location)
    setMaxPerScan(m.max_per_scan)
    setFrequency(freq)
    setEditingMonitor(m)
    setShowForm(true)
  }

  const acceptOpps = useMutation({
    mutationFn: async (ids: string[]) => {
      const { data, error } = await supabase.rpc('radar_accept_opportunity', { p_lead_ids: ids })
      if (error) throw error
      return Number(data ?? 0)
    },
    onSuccess: (n) => {
      toast.success(`${n} lead${n !== 1 ? 's' : ''} aceito${n !== 1 ? 's' : ''} — já estão na sua base de leads.`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao aceitar'),
  })

  const archiveOpps = useMutation({
    mutationFn: async (ids: string[]) => {
      const { data, error } = await supabase.rpc('radar_archive_opportunity', { p_lead_ids: ids })
      if (error) throw error
      return Number(data ?? 0)
    },
    onSuccess: (n) => {
      toast.success(`${n} oportunidade${n !== 1 ? 's' : ''} recusada${n !== 1 ? 's' : ''}.`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao arquivar'),
  })

  const opps = opportunities ?? []
  const allSelected = opps.length > 0 && selected.size === opps.length

  // Paginação da Caixa — evita estourar a tela quando há muitas oportunidades.
  const totalPages = Math.max(1, Math.ceil(opps.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages - 1)
  const pagedOpps = opps.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  // Reajusta a página se ela sair do intervalo (ex.: após aceitar/recusar em lote)
  useEffect(() => {
    if (page > totalPages - 1) setPage(Math.max(0, totalPages - 1))
  }, [page, totalPages])

  // Resumo por temperatura (para priorização visual no topo da Caixa)
  const tempSummary = opps.reduce(
    (acc, o) => { acc[classifyLead(o).label]++; return acc },
    { Quente: 0, Morno: 0, Frio: 0 } as Record<string, number>,
  )

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-2">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(9,192,224,0.12)' }}>
            <Broadcast size={22} weight="fill" style={{ color: '#09C0E0' }} />
          </div>
          <div>
            <h1 className="text-xl font-extrabold text-foreground">Radar de Oportunidades</h1>
            <p className="text-sm text-muted-foreground">Negócios novos chegam até você, no automático.</p>
          </div>
        </div>
        <Button
          onClick={() => setShowForm(v => !v)}
          disabled={atLimit && !showForm}
          title={atLimit ? `Limite de ${monitorLimit} monitor(es) atingido` : undefined}
        >
          <Plus size={16} weight="bold" /> Novo monitor
        </Button>
      </div>

      {/* Como funciona / cota */}
      <div className="flex gap-2 p-3 rounded-xl bg-blue-50 border border-blue-200 my-4 text-xs text-blue-800 leading-relaxed">
        <MagnifyingGlass size={15} weight="fill" className="flex-shrink-0 mt-0.5 text-blue-500" />
        <span>
          O Radar varre o Google Maps toda semana e traz os negócios novos do seu nicho.
          Ele usa a sua <strong>cota mensal de leads</strong> — os achados já entram contados na cota e ficam aqui na
          Caixa de Oportunidades para você <strong>aceitar</strong> (vão para seus Leads) ou <strong>recusar</strong> (arquivar).
        </span>
      </div>

      {/* Aviso de limite atingido */}
      {atLimit && !showForm && (
        <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-xs text-amber-700 mb-4">
          <Warning size={14} weight="fill" />
          Limite de {monitorLimit} monitor{monitorLimit !== 1 ? 'es' : ''} ativo{monitorLimit !== 1 ? 's' : ''} do plano {PLAN_LABELS[plan] ?? plan}. Pause um existente ou faça upgrade para monitorar mais nichos.
        </div>
      )}

      {/* Modal novo / editar monitor (estilo card — painel azul + formulário) */}
      {showForm && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => { setShowForm(false); setEditingMonitor(null) }} />
          <div className="relative flex w-full max-w-[720px] max-h-[90vh] rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">

            {/* Painel esquerdo (preview) */}
            <div className="hidden sm:flex w-52 flex-shrink-0 flex-col p-6" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
              <div className="flex flex-col items-center gap-2 mb-8 pt-2">
                <div className="w-16 h-16 rounded-2xl flex items-center justify-center" style={{ background: 'rgba(9,192,224,0.18)', border: '2px solid rgba(9,192,224,0.35)' }}>
                  <Broadcast size={30} weight="fill" className="text-cyan-300" />
                </div>
                <p className="font-bold text-sm text-center mt-1 leading-snug text-white">{query.trim() || 'Novo monitor'}</p>
                <p className="text-[11px] text-center text-white/60">{location.trim() || 'Radar de Oportunidades'}</p>
              </div>
              <div className="mt-auto flex flex-col gap-1.5">
                <p className="text-[9px] font-black uppercase tracking-widest text-white/45">Varredura</p>
                <div className="flex items-center gap-2 text-white/80">
                  <Clock size={13} />
                  <span className="text-[11px]">{frequencyDescription(frequency)}</span>
                </div>
              </div>
            </div>

            {/* Painel direito (formulário) */}
            <div className="flex-1 flex flex-col bg-card min-w-0">
              <div className="flex items-center justify-between px-7 pt-6 pb-5 border-b flex-shrink-0">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <div className="w-5 h-5 rounded-md flex items-center justify-center" style={{ background: 'rgba(9,192,224,0.15)' }}>
                      <Broadcast size={12} className="text-cyan-500" />
                    </div>
                    <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">{editingMonitor ? 'Editar monitor do Radar' : 'Novo monitor do Radar'}</span>
                  </div>
                  <h3 className="text-lg font-bold">{editingMonitor ? 'Editar monitor' : 'Criar monitor'}</h3>
                </div>
                <button onClick={() => { setShowForm(false); setEditingMonitor(null) }} aria-label="Fechar" className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"><X size={17} /></button>
              </div>

              <div className="flex-1 overflow-y-auto px-7 py-5 scrollbar-thin space-y-5">
                <div className="space-y-1.5">
                  <Label htmlFor="radar-query">Nicho / categoria *</Label>
                  <Input id="radar-query" value={query} onChange={e => setQuery(e.target.value)} placeholder="Ex.: clínica odontológica" autoFocus />
                  <NicheSuggestions selected={query.trim() ? [query.trim().toLowerCase()] : []} closeOnPick onPick={setQuery} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="radar-location">Cidade / região *</Label>
                  <Input id="radar-location" value={location} onChange={e => setLocation(e.target.value)} placeholder="Ex.: Recife PE" />
                </div>

                <div className="space-y-2">
                  <Label>Frequência da varredura</Label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['diaria', 'semanal', 'quinzenal'] as const).map(f => (
                      <button
                        key={f} type="button" onClick={() => setFrequency(f)}
                        className={`flex flex-col items-center justify-center gap-0.5 py-2 px-1 rounded-lg border transition-all ${frequency === f ? 'bg-cyan-50 border-cyan-300 ring-1 ring-cyan-300' : 'border-border/60 hover:bg-muted'}`}
                      >
                        <span className={`text-xs font-bold ${frequency === f ? 'text-cyan-700' : 'text-foreground'}`}>{frequencyLabel(f)}</span>
                        <span className={`flex items-center gap-0.5 text-[10px] ${frequency === f ? 'text-cyan-600' : 'text-muted-foreground'}`}>
                          <Clock size={9} weight="fill" /> {frequencySub(f)}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">As oportunidades já estarão na Caixa quando você começar o dia.</p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="radar-max">
                    Máximo de leads por varredura: <span className="text-foreground font-bold">{maxPerScan}</span>
                  </Label>
                  <input
                    id="radar-max" type="range" min={5} max={50} step={5} value={maxPerScan}
                    onChange={e => setMaxPerScan(Number(e.target.value))} className="w-full accent-cyan-500"
                    aria-label="Máximo de leads por varredura"
                    aria-valuetext={`${maxPerScan} leads`}
                  />
                  <div className="flex justify-between text-[10px] text-muted-foreground"><span>5</span><span>50</span></div>
                  <p className="text-[11px] text-muted-foreground">Controla quanto da sua cota mensal cada varredura pode consumir.</p>
                </div>
              </div>

              <div className="flex items-center justify-between px-7 py-4 border-t flex-shrink-0">
                <button type="button" onClick={() => { setShowForm(false); setEditingMonitor(null) }} className="text-sm text-muted-foreground hover:text-foreground transition-colors">Cancelar</button>
                {editingMonitor ? (
                  <Button onClick={() => updateMonitor.mutate(editingMonitor.id)} disabled={updateMonitor.isPending}>
                    {updateMonitor.isPending ? <CircleNotch size={16} className="animate-spin" /> : <Check size={16} weight="bold" />}
                    Salvar alterações
                  </Button>
                ) : (
                  <Button onClick={() => createMonitor.mutate()} disabled={createMonitor.isPending}>
                    {createMonitor.isPending ? <CircleNotch size={16} className="animate-spin" /> : <Check size={16} weight="bold" />}
                    Criar monitor
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Monitores ativos */}
      <section className="mb-8">
        <h2 className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3">
          Seus monitores {monitors ? `(${activeCount} ativo${activeCount !== 1 ? 's' : ''} de ${monitorLimit === 9999 ? '∞' : monitorLimit})` : ''}
        </h2>
        {loadingMonitors ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><CircleNotch size={18} className="animate-spin" /> Carregando…</div>
        ) : errorMonitors ? (
          <div className="text-center py-8 rounded-2xl border border-red-200 bg-red-50/50">
            <Warning size={28} className="mx-auto mb-2 text-red-400" weight="fill" />
            <p className="text-sm font-medium text-foreground">Não foi possível carregar os monitores</p>
            <button onClick={() => refetchMonitors()} className="text-xs text-cyan-600 hover:underline mt-1">Tentar novamente</button>
          </div>
        ) : (monitors ?? []).length === 0 ? (
          <div className="text-center py-10 rounded-2xl border border-dashed border-border/60 bg-muted/20">
            <Broadcast size={32} className="mx-auto mb-2 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">Nenhum monitor ainda</p>
            <p className="text-xs text-muted-foreground mt-1">Crie um monitor e receba negócios novos toda semana, sem buscar.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(monitors ?? []).map(m => (
              <div key={m.id} className={`p-4 rounded-xl border bg-white ${m.active ? 'border-border/60' : 'border-border/40 opacity-70'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-sm text-foreground truncate" title={m.query}>{m.query}</p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5"><MapPin size={11} /> {m.location}</p>
                    <span className="inline-flex items-center gap-1 mt-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-cyan-50 text-cyan-700 border border-cyan-100">
                      <Clock size={10} weight="fill" /> {frequencyLabel((m.scan_interval_days === 1 ? 'diaria' : m.scan_interval_days === 14 ? 'quinzenal' : 'semanal'))}
                    </span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${m.active ? 'bg-green-100 text-green-700' : 'bg-zinc-100 text-zinc-500'}`}>
                    {m.active ? 'Ativo' : 'Pausado'}
                  </span>
                </div>
                <div className="flex items-center justify-between mt-3 pt-3 border-t border-border/30">
                  <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Clock size={11} /> {m.last_scan_at ? `varrido ${timeAgo(m.last_scan_at)}` : 'aguardando 1ª varredura'}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => openEdit(m)}
                      aria-label="Editar monitor"
                      title="Editar"
                      className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                    >
                      <PencilSimple size={15} />
                    </button>
                    <button
                      onClick={() => toggleMonitor.mutate({ id: m.id, active: !m.active })}
                      disabled={toggleMonitor.isPending}
                      aria-label={m.active ? 'Pausar monitor' : 'Ativar monitor'}
                      title={m.active ? 'Pausar' : 'Ativar'}
                      className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                    >
                      {m.active ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                    <button
                      onClick={() => confirm({
                        title: 'Remover monitor?',
                        description: `O monitor "${m.query}" deixará de buscar novos negócios. As oportunidades já encontradas não são afetadas.`,
                        confirmLabel: 'Remover', variant: 'destructive',
                        onConfirm: () => deleteMonitor.mutate(m.id),
                      })}
                      aria-label="Remover monitor"
                      title="Remover"
                      className="p-1.5 rounded-md hover:bg-red-50 text-muted-foreground hover:text-red-500"
                    >
                      <Trash size={15} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Caixa de Oportunidades */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-black uppercase tracking-widest text-muted-foreground">
            Caixa de Oportunidades {opps.length > 0 ? `(${opps.length})` : ''}
          </h2>
          {opps.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSelected(allSelected ? new Set() : new Set(opps.map(o => o.id)))}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                {allSelected ? 'Limpar seleção' : 'Selecionar todos'}
              </button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const targets = selected.size > 0 ? [...selected] : opps.map(o => o.id)
                  confirm({
                    title: `Recusar ${targets.length} oportunidade${targets.length > 1 ? 's' : ''}?`,
                    description: 'As recusadas vão para o arquivo e não voltam à Caixa. A cota já consumida na varredura não é devolvida.',
                    confirmLabel: 'Recusar', variant: 'destructive',
                    onConfirm: () => archiveOpps.mutate(targets),
                  })
                }}
                disabled={archiveOpps.isPending || acceptOpps.isPending}
                className="text-red-600 hover:text-red-700 hover:bg-red-50"
              >
                {archiveOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <X size={14} weight="bold" />}
                Recusar {selected.size > 0 ? `(${selected.size})` : `todas (${opps.length})`}
              </Button>
              <Button
                size="sm"
                onClick={() => acceptOpps.mutate(selected.size > 0 ? [...selected] : opps.map(o => o.id))}
                disabled={acceptOpps.isPending || archiveOpps.isPending}
              >
                {acceptOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <CheckCircle size={14} weight="fill" />}
                Aceitar {selected.size > 0 ? `(${selected.size})` : `todos (${opps.length})`}
              </Button>
            </div>
          )}
        </div>

        {/* Aviso quando a Caixa atinge o teto de carregamento (200) */}
        {opps.length >= 200 && (
          <div className="flex items-center gap-2 p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-[11px] text-amber-700 mb-3">
            <Warning size={13} weight="fill" className="flex-shrink-0" />
            Mostrando as 200 oportunidades mais recentes. Aceite ou recuse algumas para ver as demais.
          </div>
        )}

        {/* Resumo por temperatura */}
        {opps.length > 0 && (
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            {tempSummary.Quente > 0 && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-50 text-red-600 border border-red-200">🔥 {tempSummary.Quente} quente{tempSummary.Quente > 1 ? 's' : ''}</span>}
            {tempSummary.Morno > 0 && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-600 border border-amber-200">🌤️ {tempSummary.Morno} morno{tempSummary.Morno > 1 ? 's' : ''}</span>}
            {tempSummary.Frio > 0 && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-600 border border-sky-200">❄️ {tempSummary.Frio} frio{tempSummary.Frio > 1 ? 's' : ''}</span>}
          </div>
        )}

        {loadingOpps ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><CircleNotch size={18} className="animate-spin" /> Carregando…</div>
        ) : errorOpps ? (
          <div className="text-center py-8 rounded-2xl border border-red-200 bg-red-50/50">
            <Warning size={28} className="mx-auto mb-2 text-red-400" weight="fill" />
            <p className="text-sm font-medium text-foreground">Não foi possível carregar a Caixa</p>
            <button onClick={() => refetchOpps()} className="text-xs text-cyan-600 hover:underline mt-1">Tentar novamente</button>
          </div>
        ) : opps.length === 0 ? (
          <div className="text-center py-10 rounded-2xl border border-dashed border-border/60 bg-muted/20">
            <Storefront size={32} className="mx-auto mb-2 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">Nenhuma oportunidade nova</p>
            <p className="text-xs text-muted-foreground mt-1">Quando o Radar encontrar negócios novos, eles aparecem aqui para você revisar.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {pagedOpps.map(o => {
              const mon = o.radar_monitor_id ? monitorById.get(o.radar_monitor_id) : null
              const isSel = selected.has(o.id)
              const temp = classifyLead(o)
              const cat = prettyCategory(o.category)
              return (
                <div
                  key={o.id}
                  className={`flex items-start sm:items-center gap-3 p-3 pl-4 rounded-xl border border-l-[3px] bg-white transition-all hover:shadow-sm ${isSel ? 'border-cyan-300 bg-cyan-50/40 border-l-cyan-400' : `border-border/60 ${temp.ring}`}`}
                >
                  <input
                    type="checkbox" checked={isSel}
                    onChange={() => setSelected(prev => { const n = new Set(prev); n.has(o.id) ? n.delete(o.id) : n.add(o.id); return n })}
                    className="accent-cyan-500 w-4 h-4 flex-shrink-0 mt-1 sm:mt-0"
                    aria-label={`Selecionar ${o.name}`}
                  />
                  {/* Avatar com a cor da temperatura */}
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${temp.avatar}`}>
                    <Storefront size={18} weight="fill" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-sm text-foreground truncate max-w-full sm:max-w-[240px]" title={o.name}>{o.name}</p>
                      {/* Badge de temperatura */}
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${temp.chip}`}>
                        <span aria-hidden="true">{temp.emoji}</span>{temp.label}
                      </span>
                      {o.rating != null && (
                        <span className="text-[11px] text-amber-600 flex items-center gap-0.5 flex-shrink-0 font-medium"><Star size={11} weight="fill" />{o.rating}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground mt-1 flex-wrap">
                      {cat && <span className="truncate max-w-[120px]" title={cat}>{cat}</span>}
                      {(o.city || o.state) && <span className="flex items-center gap-0.5 truncate max-w-[160px]" title={[o.city, o.state].filter(Boolean).join(' - ')}><MapPin size={10} className="flex-shrink-0" />{[o.city, o.state].filter(Boolean).join(' - ')}</span>}
                      {o.phone && <span className="flex items-center gap-0.5" title={o.phone}><Phone size={10} className="flex-shrink-0" />{o.phone}</span>}
                      {o.website && <a href={o.website.startsWith('http') ? o.website : `https://${o.website}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 text-brand-blue hover:underline"><Globe size={10} />site</a>}
                      <span className="opacity-60">{timeAgo(o.created_at)}</span>
                    </div>
                    {mon && (
                      <div className="mt-1.5">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-cyan-50 text-cyan-700 border border-cyan-100 max-w-full truncate" title={`${mon.query}${mon.location ? ` · ${mon.location}` : ''}`}>
                          <Broadcast size={10} weight="fill" className="flex-shrink-0" /> {mon.query}{mon.location ? ` · ${mon.location}` : ''}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => { setProcessingId(o.id); acceptOpps.mutate([o.id], { onSettled: () => setProcessingId(null) }) }}
                      disabled={processingId === o.id}
                      aria-label="Aceitar oportunidade" title="Aceitar — vira lead na sua base"
                      className="flex items-center justify-center w-8 h-8 rounded-lg bg-green-50 text-green-600 hover:bg-green-100 transition-colors disabled:opacity-50"
                    >{processingId === o.id ? <CircleNotch size={15} className="animate-spin" /> : <Check size={16} weight="bold" />}</button>
                    <button
                      onClick={() => { setProcessingId(o.id); archiveOpps.mutate([o.id], { onSettled: () => setProcessingId(null) }) }}
                      disabled={processingId === o.id}
                      aria-label="Recusar oportunidade" title="Recusar (arquivar)"
                      className="flex items-center justify-center w-8 h-8 rounded-lg bg-zinc-50 text-zinc-400 hover:bg-red-50 hover:text-red-500 transition-colors disabled:opacity-50"
                    ><X size={16} weight="bold" /></button>
                  </div>
                </div>
              )
            })}

            {/* Controles de paginação */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-3 mt-1 border-t border-border/40">
                <span className="text-xs text-muted-foreground">
                  {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, opps.length)} de {opps.length}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage(p => Math.max(0, p - 1))}
                    disabled={safePage === 0}
                    aria-label="Página anterior"
                    className="p-1.5 rounded-md border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none"
                  ><CaretLeft size={15} weight="bold" /></button>
                  <span className="text-xs text-muted-foreground px-2 tabular-nums">{safePage + 1} / {totalPages}</span>
                  <button
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={safePage >= totalPages - 1}
                    aria-label="Próxima página"
                    className="p-1.5 rounded-md border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none"
                  ><CaretRight size={15} weight="bold" /></button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
      {dialog}
    </div>
  )
}
