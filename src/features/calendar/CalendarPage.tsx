import { useState, useMemo, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  CaretLeft, CaretRight,
  EnvelopeSimple, WhatsappLogo,
  CalendarBlank, MegaphoneSimple,
  CheckCircle, Clock, ArrowClockwise, XCircle,
  Plus, VideoCamera, FileText, UsersThree,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { CampaignCreateModal } from '@/features/campaigns/components/CampaignCreateModal'
import type { CampaignPrefill } from '@/features/campaigns/components/CampaignCreateModal'
import type { CampaignChannel, CampaignStatus } from '@/shared/types/database'
import { safeHttpUrl } from '@/shared/lib/safeUrl'

interface CalendarCampaign {
  id: string
  name: string
  channel: CampaignChannel
  status: CampaignStatus
  scheduled_at: string | null
  started_at: string | null
  created_at: string
  sent_count: number
  total_recipients: number
  media_url: string | null
  media_type: string | null
  subject: string | null
  body_text: string | null
  body_variants: { body: string }[] | null
}

interface SequenceStepRow {
  id: string
  campaign_id: string
  step_order: number
  channel: CampaignChannel
  delay_hours: number
  status: string
  started_at: string | null
}

interface SequenceStepEntry {
  id: string
  campaignId: string
  campaignName: string
  stepOrder: number
  channel: CampaignChannel
  dateStr: string
  isEstimated: boolean
}

const MONTHS_PT = [
  'Janeiro','Fevereiro','Março','Abril','Maio','Junho',
  'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro',
]
const DAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

const STATUS_META: Record<CampaignStatus, {
  label: string; icon: React.ReactNode; color: string; bg: string; borderColor: string
}> = {
  rascunho:  { label: 'Rascunho',  icon: <Clock size={11} />,                                  color: 'text-muted-foreground', bg: 'bg-muted/60',                         borderColor: '#94a3b8' },
  agendada:  { label: 'Agendada',  icon: <CalendarBlank size={11} />,                           color: 'text-amber-600',        bg: 'bg-amber-50 dark:bg-amber-950/30',   borderColor: '#f59e0b' },
  enviando:  { label: 'Enviando',  icon: <ArrowClockwise size={11} className="animate-spin" />, color: 'text-brand-cyan',       bg: 'bg-brand-cyan/10',                   borderColor: '#09C0E0' },
  concluida: { label: 'Concluída', icon: <CheckCircle size={11} />,                             color: 'text-green-600',        bg: 'bg-green-50 dark:bg-green-950/30',   borderColor: '#22c55e' },
  pausada:   { label: 'Pausada',   icon: <Clock size={11} />,                                   color: 'text-amber-600',        bg: 'bg-amber-50/60',                     borderColor: '#fbbf24' },
  erro:      { label: 'Erro',      icon: <XCircle size={11} />,                                 color: 'text-destructive',      bg: 'bg-destructive/8',                   borderColor: '#ef4444' },
}

// Retorna data em timezone local (evita offset UTC causando dia errado em BRT)
function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function campaignDate(c: CalendarCampaign): string {
  // Achado 16.6: auto-resume-campaigns zera scheduled_at (claim atômico) ao
  // disparar uma campanha 'agendada' — sem o fallback pra started_at, a
  // campanha caía direto pra created_at (pode ser um mês bem diferente do
  // que ela foi agendada/disparada de verdade) e "sumia" do mês certo.
  const iso = c.scheduled_at ?? c.started_at ?? c.created_at
  return localDateStr(new Date(iso))
}

function buildGrid(year: number, month: number): (Date | null)[] {
  const first = new Date(year, month, 1)
  const last  = new Date(year, month + 1, 0)
  const days: (Date | null)[] = []
  for (let i = 0; i < first.getDay(); i++) days.push(null)
  for (let d = 1; d <= last.getDate(); d++) days.push(new Date(year, month, d))
  while (days.length % 7 !== 0) days.push(null)
  return days
}

// Status de maior prioridade do dia para exibir o dot de cor
function dominantStatus(list: CalendarCampaign[]): CampaignStatus | null {
  if (!list.length) return null
  const priority: CampaignStatus[] = ['erro', 'enviando', 'agendada', 'pausada', 'concluida', 'rascunho']
  for (const s of priority) {
    if (list.some(c => c.status === s)) return s
  }
  return list[0].status
}

// Formata hora de scheduled_at quando não é meia-noite (hora real foi definida).
// Achado 17.4: o comentário já prometia esse comportamento, mas o corpo
// nunca checava — toda campanha, mesmo uma que só teve a DATA escolhida
// (scheduled_at cai à meia-noite local por padrão), mostrava "00:00" no
// calendário como se fosse um horário real definido pelo usuário.
function formatTime(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (d.getHours() === 0 && d.getMinutes() === 0) return null
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

// Deriva o texto de preview do card: assunto (email) ou início do corpo
// (WhatsApp — com fallback pra primeira variante A/B/C se body_text estiver
// vazio). Trunca em 40 caracteres pra caber numa linha sem quebrar o layout.
function previewText(c: CalendarCampaign): string | null {
  const raw = c.channel === 'email'
    ? c.subject
    : (c.body_text || c.body_variants?.[0]?.body) ?? null
  const text = (raw ?? '').trim()
  if (!text) return null
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

type FilterChannel = 'all' | 'email' | 'whatsapp'
type FilterStatus  = 'all' | 'agendada' | 'concluida' | 'erro'
type PanelTab      = 'all' | 'email' | 'whatsapp'
type StatItem      = { label: string; value: number; color: string; bg: string }

export default function CalendarPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const today = new Date()
  const [year, setYear]                   = useState(today.getFullYear())
  const [month, setMonth]                 = useState(today.getMonth())
  const [selectedDate, setSelectedDate]   = useState<string | null>(null)
  const [showCreate, setShowCreate]       = useState(false)
  const [createPrefill, setCreatePrefill] = useState<CampaignPrefill | undefined>()
  const [filterChannel, setFilterChannel] = useState<FilterChannel>('all')
  const [filterStatus,  setFilterStatus]  = useState<FilterStatus>('all')
  const [panelTab,      setPanelTab]      = useState<PanelTab>('all')
  const [brokenImageIds, setBrokenImageIds] = useState<Set<string>>(new Set())

  // Intervalo do mês visível em UTC — new Date(year, month, dia) usa componentes
  // locais (mesma base de localDateStr/campaignDate abaixo), então o ISO resultante
  // bate com a mesma "meia-noite local" que o calendário já usa pra bucketizar.
  // Fim EXCLUSIVO (1º dia do mês seguinte) evita cortar horários tarde no último dia.
  const monthRangeStartIso = new Date(year, month, 1).toISOString()
  const monthRangeEndIso = new Date(year, month + 1, 1).toISOString()

  const { data: campaigns = [], isLoading } = useQuery<CalendarCampaign[]>({
    // Antes baixava TODO o histórico de campanhas da org e filtrava por mês em
    // memória — degradava em orgs com histórico grande. Agora busca só o mês
    // visível (refaz o fetch ao navegar), com um limit de segurança.
    queryKey: ['campaigns-calendar', org?.id, year, month],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name, channel, status, scheduled_at, started_at, created_at, sent_count, total_recipients, media_url, media_type, subject, body_text, body_variants')
        .eq('org_id', org!.id)
        // campaignDate() usa scheduled_at, senão started_at, senão created_at
        // — o filtro precisa cobrir os três casos pra não sumir campanha do mês.
        .or(`and(scheduled_at.gte.${monthRangeStartIso},scheduled_at.lt.${monthRangeEndIso}),and(scheduled_at.is.null,started_at.gte.${monthRangeStartIso},started_at.lt.${monthRangeEndIso}),and(scheduled_at.is.null,started_at.is.null,created_at.gte.${monthRangeStartIso},created_at.lt.${monthRangeEndIso})`)
        .order('created_at', { ascending: false })
        .limit(1000)
      if (error) throw error
      return (data ?? []) as CalendarCampaign[]
    },
    enabled: !!org?.id,
  })

  // IDs das campanhas do mês visível — reaproveitado pelas 2 queries abaixo
  // (badge de grupo, passos de sequência). campaignIdsKey estabiliza a
  // queryKey sem re-fetch a cada render (join de ids muda só quando a lista
  // de campanhas muda).
  const campaignIds = useMemo(() => campaigns.map(c => c.id), [campaigns])
  const campaignIdsKey = campaignIds.slice().sort().join(',')

  // IDs de campanha com destinatário de GRUPO de WhatsApp — usado só pra
  // diferenciar visualmente no calendário. RLS já restringe campaign_recipients
  // à org do usuário (via join com campaigns), sem precisar filtrar org_id aqui.
  // Fase 9 da auditoria: antes buscava TODOS os recipients wa_group da org
  // inteira (sem filtro de campanha), com .limit(5000) — campanhas além disso
  // perdiam o badge em silêncio. Escopado só às campanhas do mês visível,
  // eliminando a necessidade do limit.
  const { data: groupRecipientRows = [] } = useQuery<{ campaign_id: string }[]>({
    queryKey: ['campaigns-calendar-group-flags', org?.id, campaignIdsKey],
    queryFn: async () => {
      if (campaignIds.length === 0) return []
      const { data, error } = await supabase
        .from('campaign_recipients')
        .select('campaign_id')
        .eq('recipient_type', 'wa_group')
        .in('campaign_id', campaignIds)
      if (error) throw error
      return (data ?? []) as { campaign_id: string }[]
    },
    enabled: !!org?.id && campaignIds.length > 0,
  })
  const groupCampaignIds = useMemo(
    () => new Set(groupRecipientRows.map(r => r.campaign_id)),
    [groupRecipientRows],
  )

  // Passos de sequência (step_order > 1) — antes só a data da campanha raiz
  // (scheduled_at/created_at) aparecia no calendário; passos seguintes, que
  // disparam em datas diferentes (delay_hours depois do passo anterior),
  // nunca eram mostrados.
  const { data: sequenceSteps = [] } = useQuery<SequenceStepRow[]>({
    queryKey: ['campaigns-calendar-steps', org?.id, campaignIdsKey],
    queryFn: async () => {
      if (campaignIds.length === 0) return []
      const { data, error } = await supabase
        .from('campaign_steps')
        .select('id, campaign_id, step_order, channel, delay_hours, status, started_at')
        .in('campaign_id', campaignIds)
        .gt('step_order', 1)
        .order('step_order', { ascending: true })
      if (error) throw error
      return (data ?? []) as SequenceStepRow[]
    },
    enabled: !!org?.id && campaignIds.length > 0,
  })

  // Achado 16.6: os passos acima só cobrem sequências cuja campanha-RAIZ cai
  // no mês visível (via campaignIds, derivado da query já filtrada por mês).
  // Uma sequência criada em janeiro com um passo disparando em fevereiro
  // (delay_hours grande) nunca aparecia ao navegar pra fevereiro, porque a
  // raiz nunca entrava em campaignIds. Query separada busca passos REAIS
  // (já disparados — started_at é fato, não estimativa) que caem no mês
  // visível direto pelo started_at, com o nome da campanha via embed —
  // sem depender da raiz estar no mês corrente.
  const { data: crossMonthRealSteps = [] } = useQuery<Array<SequenceStepRow & { campaigns: { name: string } | null }>>({
    queryKey: ['campaigns-calendar-cross-month-steps', org?.id, year, month],
    queryFn: async () => {
      // Fase 17.6 (Ultimate Code Review, achado real via varredura de menu):
      // campaigns!inner ficou ambíguo depois que campaigns.next_batch_step_id
      // (FK reversa pra campaign_steps.id, usada pelo watchdog de sequência)
      // criou um SEGUNDO caminho de embed entre as duas tabelas — PostgREST
      // não consegue mais escolher sozinho qual FK usar (PGRST201). Essa
      // query quebrava com 400 em TODA visita ao Calendário, silenciosamente
      // (query isolada, sem afetar o resto da página). Hint explícito da FK
      // certa (campaign_id, não next_batch_step_id) resolve.
      const { data, error } = await supabase
        .from('campaign_steps')
        .select('id, campaign_id, step_order, channel, delay_hours, status, started_at, campaigns!campaign_steps_campaign_id_fkey!inner(name, org_id)')
        .eq('campaigns.org_id', org!.id)
        .gt('step_order', 1)
        .not('started_at', 'is', null)
        .gte('started_at', monthRangeStartIso)
        .lt('started_at', monthRangeEndIso)
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as Array<SequenceStepRow & { campaigns: { name: string } | null }>
    },
    enabled: !!org?.id,
  })

  // Data de exibição de cada passo: real (started_at) se já rodou, senão
  // estimada — soma cumulativa de delay_hours de todos os passos anteriores a
  // partir da data da campanha raiz. Estimativa porque delay_condition
  // ('if_not_opened'/'if_not_clicked'/'if_not_replied') pode disparar o passo
  // antes do delay_hours completo se a condição for satisfeita cedo — não dá
  // pra saber a data exata sem o evento já ter acontecido.
  const stepEntries = useMemo(() => {
    const campaignsById = new Map(campaigns.map(c => [c.id, c]))
    const stepsByCampaign = new Map<string, SequenceStepRow[]>()
    for (const s of sequenceSteps) {
      if (!stepsByCampaign.has(s.campaign_id)) stepsByCampaign.set(s.campaign_id, [])
      stepsByCampaign.get(s.campaign_id)!.push(s)
    }
    const entries: SequenceStepEntry[] = []
    for (const [campaignId, steps] of stepsByCampaign) {
      const root = campaignsById.get(campaignId)
      if (!root) continue
      // Fase 8 da mega-auditoria (MÉDIO): faltava o mesmo fallback de 3 níveis
      // que campaignDate() já usa (Achado 16.6) — sem o intermediário
      // started_at, uma campanha disparada bem depois de criada (auto-resume
      // zera scheduled_at ao disparar) calculava a estimativa dos passos
      // seguintes a partir de created_at, ficando errada por semanas.
      let cursor = root.scheduled_at ? new Date(root.scheduled_at)
        : root.started_at ? new Date(root.started_at)
        : new Date(root.created_at)
      for (const step of steps.sort((a, b) => a.step_order - b.step_order)) {
        const isReal = step.started_at != null
        const date = isReal ? new Date(step.started_at!) : new Date(cursor.getTime() + step.delay_hours * 3_600_000)
        entries.push({
          id: step.id,
          campaignId,
          campaignName: root.name,
          stepOrder: step.step_order,
          channel: step.channel,
          dateStr: localDateStr(date),
          isEstimated: !isReal,
        })
        cursor = date // próximo passo conta a partir deste, real ou estimado
      }
    }
    // Mescla os passos reais de sequências cuja raiz está fora do mês
    // visível — dedupa por campaign_id pra não repetir o que o loop acima
    // já cobriu (raiz no mês corrente).
    const rootedCampaignIds = new Set(stepsByCampaign.keys())
    for (const s of crossMonthRealSteps) {
      if (rootedCampaignIds.has(s.campaign_id)) continue
      entries.push({
        id: s.id,
        campaignId: s.campaign_id,
        campaignName: s.campaigns?.name ?? '—',
        stepOrder: s.step_order,
        channel: s.channel,
        dateStr: localDateStr(new Date(s.started_at!)),
        isEstimated: false,
      })
    }
    return entries
  }, [sequenceSteps, campaigns, crossMonthRealSteps])

  const stepsByDate = useMemo(() => {
    const map = new Map<string, SequenceStepEntry[]>()
    stepEntries.forEach(s => map.set(s.dateStr, [...(map.get(s.dateStr) ?? []), s]))
    return map
  }, [stepEntries])

  const monthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`
  const monthEnd   = `${year}-${String(month + 1).padStart(2, '0')}-${String(new Date(year, month + 1, 0).getDate()).padStart(2, '0')}`

  // Campanhas do mês sem filtro — usadas para stats (mostra totais reais)
  const monthCampaigns = useMemo(
    () => campaigns.filter(c => { const d = campaignDate(c); return d >= monthStart && d <= monthEnd }),
    [campaigns, monthStart, monthEnd],
  )

  const statsThisMonth = useMemo(() => ({
    total:      monthCampaigns.length,
    agendadas:  monthCampaigns.filter(c => c.status === 'agendada').length,
    concluidas: monthCampaigns.filter(c => c.status === 'concluida').length,
    erros:      monthCampaigns.filter(c => c.status === 'erro').length,
  }), [monthCampaigns])

  // Campanhas filtradas por canal + status — usadas para o grid
  const filteredCampaigns = useMemo(
    () => campaigns.filter(c => {
      if (filterChannel !== 'all' && c.channel !== filterChannel) return false
      if (filterStatus  !== 'all' && c.status  !== filterStatus)  return false
      return true
    }),
    [campaigns, filterChannel, filterStatus],
  )

  // byDate usa filteredCampaigns (responde aos filtros do grid)
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarCampaign[]>()
    filteredCampaigns.forEach(c => { const k = campaignDate(c); map.set(k, [...(map.get(k) ?? []), c]) })
    return map
  }, [filteredCampaigns])

  // rawByDate usa campaigns sem filtro (painel lateral mostra tudo no dia)
  const rawByDate = useMemo(() => {
    const map = new Map<string, CalendarCampaign[]>()
    campaigns.forEach(c => { const k = campaignDate(c); map.set(k, [...(map.get(k) ?? []), c]) })
    return map
  }, [campaigns])

  const grid = useMemo(() => buildGrid(year, month), [year, month])

  function prevMonth() {
    if (month === 0) { setMonth(11); setYear(y => y - 1) } else setMonth(m => m - 1)
  }
  function nextMonth() {
    if (month === 11) { setMonth(0); setYear(y => y + 1) } else setMonth(m => m + 1)
  }
  function goToday() {
    const now = new Date()
    setYear(now.getFullYear())
    setMonth(now.getMonth())
  }

  // Reseta filtros do grid ao trocar de mês
  useEffect(() => { setFilterChannel('all'); setFilterStatus('all') }, [month, year])

  // Reseta tab do painel ao trocar data selecionada
  useEffect(() => { setPanelTab('all') }, [selectedDate])

  // Realtime: mantém o calendário sincronizado com campanhas criadas/atualizadas/
  // excluídas por qualquer membro da equipe, e com o badge de "destino grupo".
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`calendar-${org.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'campaigns',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        // Fase 8 da mega-auditoria (ALTO): a query real usa a chave
        // ['campaigns-calendar', org.id, year, month] (4 elementos) —
        // setQueryData faz match EXATO de chave, então o setQueryData com só
        // 2 elementos nunca batia com nada, e este handler nunca tocava a
        // query realmente renderizada (criava uma entrada de cache órfã).
        // invalidateQueries faz match por prefixo, igual o handler de INSERT
        // logo abaixo já fazia corretamente.
        qc.invalidateQueries({ queryKey: ['campaigns-calendar', org.id] })
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'campaigns',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        qc.invalidateQueries({ queryKey: ['campaigns-calendar', org.id] })
      })
      .on('postgres_changes', {
        event: 'DELETE',
        schema: 'public',
        table: 'campaigns',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        // Fase 8 da mega-auditoria (ALTO): mesmo bug de chave do handler de UPDATE.
        qc.invalidateQueries({ queryKey: ['campaigns-calendar', org.id] })
      })
      .on('postgres_changes', {
        // Fase 9 da auditoria: filtrava só por recipient_type=eq.wa_group, sem
        // org_id (a coluna não existia — migration 336 adicionou). Sem filtro
        // de org, o cliente recebia via WebSocket eventos de QUALQUER org da
        // plataforma. Realtime só aceita 1 condição de filtro por assinatura,
        // então filtramos por org_id (como os outros listeners deste efeito)
        // e checamos recipient_type dentro do callback.
        event: 'INSERT',
        schema: 'public',
        table: 'campaign_recipients',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        if ((payload.new as { recipient_type?: string }).recipient_type !== 'wa_group') return
        // Recipient de grupo novo — reconsulta o Set de IDs pra atualizar o badge
        qc.invalidateQueries({ queryKey: ['campaigns-calendar-group-flags', org.id] })
      })
      .subscribe((status) => {
        // Fase 9 da auditoria: conexão caída (erro/timeout) ficava silenciosa —
        // usuário via dados desatualizados sem saber que o Realtime parou.
        // Não reconecta automaticamente (o supabase-js já faz isso); só avisa.
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn(`[CalendarPage] Realtime status=${status} — atualizações em tempo real podem estar pausadas`)
        }
      })
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  // Navegação por teclado: ← → mudam mês, Esc fecha painel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return
      if (e.key === 'ArrowLeft') {
        setMonth(m => { if (m === 0) { setYear(y => y - 1); return 11 } return m - 1 })
      }
      if (e.key === 'ArrowRight') {
        setMonth(m => { if (m === 11) { setYear(y => y + 1); return 0 } return m + 1 })
      }
      if (e.key === 'Escape') setSelectedDate(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const todayStr             = localDateStr(today)
  const allSelectedCampaigns = selectedDate ? (rawByDate.get(selectedDate) ?? []) : []
  const selectedCampaigns    = panelTab === 'all'
    ? allSelectedCampaigns
    : allSelectedCampaigns.filter(c => c.channel === panelTab)
  const allSelectedSteps = selectedDate ? (stepsByDate.get(selectedDate) ?? []) : []
  const selectedSteps    = panelTab === 'all'
    ? allSelectedSteps
    : allSelectedSteps.filter(s => s.channel === panelTab)
  const MAX_CHIPS = 2

  const statsItems: StatItem[] = [
    { label: 'Total',      value: statsThisMonth.total,      color: '#64748b', bg: 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700/50' },
    { label: 'Agendadas',  value: statsThisMonth.agendadas,  color: '#f59e0b', bg: 'bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/40' },
    { label: 'Concluídas', value: statsThisMonth.concluidas, color: '#22c55e', bg: 'bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-800/40' },
    { label: 'Erros',      value: statsThisMonth.erros,      color: '#ef4444', bg: 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-800/40' },
  ]

  return (
    <div className="flex gap-5 h-[calc(100vh-88px)] min-h-0">

      {/* ── Main calendar ── */}
      <div className={`flex flex-col min-w-0 space-y-3 transition-all duration-300 ${selectedDate ? 'flex-1' : 'w-full'}`}>

        {/* Header */}
        <div className="flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">Calendário</h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              {monthCampaigns.length} campanha{monthCampaigns.length !== 1 ? 's' : ''} em {MONTHS_PT[month]} {year}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={goToday}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border hover:bg-muted transition-colors"
            >
              Hoje
            </button>
            <div className="flex items-center gap-1 bg-muted rounded-xl p-1">
              <button
                onClick={prevMonth}
                aria-label="Mês anterior"
                className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-background hover:shadow-sm transition-all"
              >
                <CaretLeft size={14} weight="bold" />
              </button>
              <span className="text-sm font-bold px-3 min-w-[140px] text-center">
                {MONTHS_PT[month]} {year}
              </span>
              <button
                onClick={nextMonth}
                aria-label="Próximo mês"
                className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-background hover:shadow-sm transition-all"
              >
                <CaretRight size={14} weight="bold" />
              </button>
            </div>
          </div>
        </div>

        {/* Stats Strip */}
        <div className="flex items-center gap-3 flex-shrink-0">
          {statsItems.map(s => (
            <div key={s.label} className={`flex items-center gap-2.5 px-4 py-2 rounded-xl border ${s.bg}`}>
              <span
                className="text-xl font-black tabular-nums leading-none"
                style={{ color: s.value > 0 ? s.color : '#94a3b8' }}
              >
                {s.value}
              </span>
              <span className="text-xs text-muted-foreground font-medium">{s.label}</span>
            </div>
          ))}
          <div className="flex-1" />
          <span className="text-[10px] text-muted-foreground/40 hidden lg:block select-none">← → para navegar</span>
        </div>

        {/* Filter Bar */}
        <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap">
          <span className="text-[11px] text-muted-foreground font-semibold mr-0.5">Canal:</span>
          {(['all', 'email', 'whatsapp'] as const).map(ch => (
            <button
              key={ch}
              onClick={() => setFilterChannel(ch)}
              className={[
                'flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all border',
                filterChannel === ch
                  ? 'bg-foreground text-background border-transparent'
                  : 'text-muted-foreground border-border hover:text-foreground hover:border-foreground/30',
              ].join(' ')}
            >
              {ch === 'email' && <EnvelopeSimple size={10} />}
              {ch === 'whatsapp' && <WhatsappLogo size={10} />}
              {ch === 'all' ? 'Todos' : ch === 'email' ? 'Email' : 'WhatsApp'}
            </button>
          ))}
          <div className="w-px h-4 bg-border mx-1" />
          <span className="text-[11px] text-muted-foreground font-semibold mr-0.5">Status:</span>
          {(['all', 'agendada', 'concluida', 'erro'] as const).map(st => (
            <button
              key={st}
              onClick={() => setFilterStatus(st)}
              className={[
                'flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all border',
                filterStatus === st
                  ? 'bg-foreground text-background border-transparent'
                  : 'text-muted-foreground border-border hover:text-foreground hover:border-foreground/30',
              ].join(' ')}
            >
              {st === 'all' ? 'Todos' : STATUS_META[st].label}
            </button>
          ))}
          {(filterChannel !== 'all' || filterStatus !== 'all') && (
            <button
              onClick={() => { setFilterChannel('all'); setFilterStatus('all') }}
              className="ml-1 text-[10px] text-muted-foreground hover:text-foreground px-2 py-1 rounded-lg border border-dashed hover:border-foreground/30 transition-all"
            >
              Limpar
            </button>
          )}
        </div>

        {/* Calendar grid */}
        <div className="flex-1 flex flex-col min-h-0 rounded-2xl border bg-card shadow-sm overflow-hidden">
          {/* Weekday headers */}
          <div className="grid grid-cols-7 border-b flex-shrink-0">
            {DAYS_PT.map(d => (
              <div key={d} className="py-2.5 text-center text-[11px] font-black text-muted-foreground uppercase tracking-widest">
                {d}
              </div>
            ))}
          </div>

          {isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="w-8 h-8 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <div className="flex-1 grid grid-cols-7 min-h-0" style={{ gridAutoRows: '1fr' }}>
              {grid.map((day, i) => {
                if (!day) return <div key={`empty-${i}`} className="border-r border-b last:border-r-0 bg-muted/10" />

                const dateStr      = localDateStr(day)
                const dayCampaigns = byDate.get(dateStr) ?? []
                const daySteps     = stepsByDate.get(dateStr) ?? []
                const isToday      = dateStr === todayStr
                const isSelected   = dateStr === selectedDate
                const isCurrentMonth = day.getMonth() === month
                const dot          = dominantStatus(dayCampaigns)
                const hasCampaigns = dayCampaigns.length > 0

                return (
                  <div
                    key={dateStr}
                    onClick={() => setSelectedDate(isSelected ? null : dateStr)}
                    className={[
                      'border-r border-b last:border-r-0 p-1.5 flex flex-col gap-1 cursor-pointer transition-all',
                      isSelected    ? 'bg-brand-blue/5 ring-1 ring-inset ring-brand-blue/30'
                        : hasCampaigns ? 'hover:bg-muted/40 bg-brand-blue/[0.015]'
                        : 'hover:bg-muted/30',
                      !isCurrentMonth ? 'opacity-40' : '',
                    ].join(' ')}
                  >
                    {/* Day number + status dot */}
                    <div className="flex items-center justify-between">
                      <span
                        className={[
                          'w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold flex-shrink-0',
                          isToday    ? 'text-white font-black'
                            : isSelected ? 'text-brand-blue'
                            : 'text-foreground',
                        ].join(' ')}
                        style={isToday ? { background: 'linear-gradient(135deg, #008BFE, #09C0E0)' } : undefined}
                      >
                        {day.getDate()}
                      </span>
                      <div className="flex items-center gap-1">
                        {dayCampaigns.length > MAX_CHIPS && (
                          <span className="text-[9px] font-black text-muted-foreground">
                            +{dayCampaigns.length - MAX_CHIPS}
                          </span>
                        )}
                        {dot && (
                          <div
                            className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                            style={{ background: STATUS_META[dot].borderColor }}
                          />
                        )}
                      </div>
                    </div>

                    {/* Campaign chips com borda de status + horário */}
                    <div className="flex flex-col gap-0.5 overflow-hidden">
                      {dayCampaigns.slice(0, MAX_CHIPS).map(c => {
                        const sm   = STATUS_META[c.status]
                        const time = formatTime(c.scheduled_at)
                        return (
                          <div
                            key={c.id}
                            className="flex items-center gap-1 px-1 py-0.5 rounded-sm text-[9px] font-semibold bg-muted/50 border-l-2 overflow-hidden"
                            style={{ borderLeftColor: sm.borderColor }}
                          >
                            {c.channel === 'email'
                              ? <EnvelopeSimple size={8} weight="fill" className="flex-shrink-0 text-brand-blue" />
                              : <WhatsappLogo   size={8} weight="fill" className="flex-shrink-0 text-green-600" />
                            }
                            {groupCampaignIds.has(c.id) && (
                              <span title="Disparo para grupo de WhatsApp">
                                <UsersThree size={8} weight="fill" className="flex-shrink-0 text-purple-500" />
                              </span>
                            )}
                            <span className="truncate flex-1 text-foreground/80">{c.name}</span>
                            {time && <span className="flex-shrink-0 text-muted-foreground font-mono">{time}</span>}
                          </div>
                        )
                      })}
                      {daySteps.length > 0 && (
                        <div
                          className="flex items-center gap-1 px-1 py-0.5 rounded-sm text-[9px] font-semibold bg-muted/30 border-l-2 border-dashed border-muted-foreground/40 overflow-hidden"
                          title="Passos de sequência (data estimada se ainda não disparou)"
                        >
                          <ArrowClockwise size={8} className="flex-shrink-0 text-muted-foreground" />
                          <span className="truncate flex-1 text-muted-foreground">
                            {daySteps.length} passo{daySteps.length !== 1 ? 's' : ''} de sequência
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── Side panel ── */}
      {selectedDate && (
        <div className="w-72 flex-shrink-0 flex flex-col animate-fade-in">
          <div className="flex flex-col h-full rounded-2xl border bg-card overflow-hidden">

            {/* Header */}
            <div className="px-5 py-4 border-b flex-shrink-0">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold text-sm capitalize">
                    {new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR', {
                      weekday: 'long', day: 'numeric', month: 'long',
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {allSelectedCampaigns.length} campanha{allSelectedCampaigns.length !== 1 ? 's' : ''}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedDate(null)}
                  aria-label="Fechar painel lateral"
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <Plus size={14} className="rotate-45" />
                </button>
              </div>
            </div>

            {/* Channel tabs — só aparece quando há campanhas */}
            {allSelectedCampaigns.length > 0 && (
              <div className="px-3 pt-2.5 pb-0 flex gap-1 flex-shrink-0">
                {(['all', 'email', 'whatsapp'] as const).map(tab => {
                  const count = tab === 'all'
                    ? allSelectedCampaigns.length
                    : allSelectedCampaigns.filter(c => c.channel === tab).length
                  if (tab !== 'all' && count === 0) return null
                  return (
                    <button
                      key={tab}
                      onClick={() => setPanelTab(tab)}
                      className={[
                        'flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all',
                        panelTab === tab
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                      ].join(' ')}
                    >
                      {tab === 'email'    && <EnvelopeSimple size={10} />}
                      {tab === 'whatsapp' && <WhatsappLogo   size={10} />}
                      {tab === 'all' ? 'Todos' : tab === 'email' ? 'Email' : 'WhatsApp'}
                      <span className="ml-0.5 opacity-60">{count}</span>
                    </button>
                  )
                })}
              </div>
            )}

            {/* Campaign list */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {selectedCampaigns.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full py-10 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-muted flex items-center justify-center mb-3">
                    <MegaphoneSimple size={20} className="text-muted-foreground opacity-40" />
                  </div>
                  <p className="text-sm text-muted-foreground font-medium">
                    {panelTab === 'all'
                      ? 'Nenhuma campanha'
                      : `Nenhuma campanha de ${panelTab === 'email' ? 'email' : 'WhatsApp'}`}
                  </p>
                  <p className="text-[11px] text-muted-foreground/60 mt-1">neste dia</p>
                </div>
              ) : (
                selectedCampaigns.map(c => {
                  const sm      = STATUS_META[c.status]
                  const isEmail = c.channel === 'email'
                  const rate    = c.total_recipients > 0
                    ? Math.round((c.sent_count / c.total_recipients) * 100)
                    : null
                  const time    = formatTime(c.scheduled_at)
                  const preview = previewText(c)

                  return (
                    <Link key={c.id} to={`/campaigns/${c.id}`}>
                      <div className="p-3 rounded-xl border hover:border-border hover:bg-muted/30 transition-all group cursor-pointer">
                        <div className="flex items-start gap-2.5">
                          {c.media_type === 'image' && safeHttpUrl(c.media_url) && !brokenImageIds.has(c.id) ? (
                            <img
                              src={safeHttpUrl(c.media_url)!}
                              alt=""
                              loading="lazy"
                              className="w-16 h-16 rounded-lg object-cover flex-shrink-0"
                              onError={() => setBrokenImageIds(prev => new Set(prev).add(c.id))}
                            />
                          ) : (
                            <div className={[
                              'w-16 h-16 rounded-lg flex items-center justify-center flex-shrink-0',
                              isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40',
                            ].join(' ')}>
                              {c.media_type === 'video'
                                ? <VideoCamera size={20} className={isEmail ? 'text-brand-blue' : 'text-green-600'} weight="fill" />
                                : c.media_type === 'document'
                                ? <FileText size={20} className={isEmail ? 'text-brand-blue' : 'text-green-600'} weight="fill" />
                                : isEmail
                                ? <EnvelopeSimple size={14} className="text-brand-blue" weight="fill" />
                                : <WhatsappLogo   size={14} className="text-green-600"   weight="fill" />
                              }
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-1">
                              <p className="text-sm font-semibold truncate group-hover:text-brand-blue transition-colors">
                                {c.name}
                              </p>
                              {time && (
                                <span className="text-[10px] text-muted-foreground font-mono flex-shrink-0 mt-0.5">
                                  {time}
                                </span>
                              )}
                            </div>
                            {preview && (
                              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                {preview}
                              </p>
                            )}
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className={`flex items-center gap-1 text-[10px] font-medium ${sm.color}`}>
                                {sm.icon} {sm.label}
                              </span>
                              {groupCampaignIds.has(c.id) && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-purple-600 dark:text-purple-400 bg-purple-100 dark:bg-purple-950/40 px-1.5 py-0.5 rounded-full">
                                  <UsersThree size={10} weight="fill" /> Grupo
                                </span>
                              )}
                            </div>
                            {c.total_recipients > 0 && (
                              <div className="mt-2">
                                <div className="flex items-center justify-between mb-1">
                                  <span className="text-[10px] text-muted-foreground">{c.sent_count}/{c.total_recipients}</span>
                                  {rate !== null && <span className="text-[10px] font-bold text-green-600">{rate}%</span>}
                                </div>
                                <div className="h-1 bg-muted rounded-full overflow-hidden">
                                  <div
                                    className="h-full rounded-full transition-all duration-500"
                                    style={{ width: `${rate ?? 0}%`, background: rate === 100 ? '#22c55e' : '#008BFE' }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </Link>
                  )
                })
              )}

              {selectedSteps.length > 0 && (
                <div className="pt-1">
                  <p className="px-1 pb-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Passos de sequência
                  </p>
                  <div className="space-y-1.5">
                    {selectedSteps.map(s => (
                      <Link key={s.id} to={`/campaigns/${s.campaignId}`}>
                        <div className="flex items-center gap-2 p-2 rounded-lg border border-dashed hover:border-border hover:bg-muted/30 transition-all">
                          {s.channel === 'email'
                            ? <EnvelopeSimple size={12} weight="fill" className="flex-shrink-0 text-brand-blue" />
                            : <WhatsappLogo   size={12} weight="fill" className="flex-shrink-0 text-green-600" />
                          }
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium truncate">{s.campaignName}</p>
                            <p className="text-[10px] text-muted-foreground">
                              Passo {s.stepOrder}{s.isEstimated ? ' · data estimada' : ''}
                            </p>
                          </div>
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-3 border-t flex-shrink-0">
              <Button
                size="sm"
                className="w-full"
                onClick={() => {
                  setCreatePrefill(selectedDate ? { scheduled_at: `${selectedDate}T09:00` } : undefined)
                  setShowCreate(true)
                }}
              >
                <Plus size={14} weight="bold" />
                Nova campanha
              </Button>
            </div>
          </div>
        </div>
      )}

      {showCreate && (
        <CampaignCreateModal
          onClose={() => { setShowCreate(false); setCreatePrefill(undefined) }}
          onSuccess={() => {
            setShowCreate(false)
            setCreatePrefill(undefined)
            qc.invalidateQueries({ queryKey: ['campaigns-calendar', org?.id] })
          }}
          prefill={createPrefill}
        />
      )}
    </div>
  )
}
