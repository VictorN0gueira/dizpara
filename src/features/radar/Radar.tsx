import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  MagnifyingGlass, MapPin, Plus, Trash, CircleNotch, X, Check, CheckCircle,
  Pause, Play, Storefront, Star, Clock, Warning, Phone, Globe, Broadcast,
  CaretLeft, CaretRight, PencilSimple, EnvelopeSimple, IdentificationCard, WhatsappLogo,
} from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import { supabase } from '@/shared/lib/supabase'
import { normalizeWebsiteInput } from '@/shared/lib/safeUrl'
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { CustomSelect } from '@/shared/ui/custom-select'
import { NicheSuggestions } from '@/features/leads/components/NicheSuggestions'
import { LeadQualitySignals } from '@/features/leads/components/LeadQualitySignals'
import { AmbiguousEmailPickerDialog } from '@/features/leads/components/AmbiguousEmailPickerDialog'
import { useLeadEnrichmentActions } from '@/shared/hooks/useLeadEnrichmentActions'
import { toast } from 'sonner'

// 'generico' está no CHECK da coluna e no tipo por simetria com o backend, mas
// hoje o seletor do modal só grava null (botão "Genérico") ou 'site'/'trafego' —
// nenhum caminho da UI persiste a string 'generico' explicitamente.
type OfferType = 'site' | 'trafego' | 'generico'

interface AutoAcceptCriteria {
  require_no_website?: boolean
  require_phone?: boolean
  min_rating?: number
  max_reviews?: number
  only_operational?: boolean
}

interface Monitor {
  id: string
  query: string
  location: string
  max_per_scan: number
  scan_interval_days: number
  active: boolean
  last_scan_at: string | null
  created_at: string
  offer_type: OfferType | null
  auto_accept: boolean
  auto_accept_criteria: AutoAcceptCriteria
  auto_enroll_campaign_id: string | null
  auto_tag: string | null
  monthly_lead_cap: number | null
}

interface EnrollCampaign {
  id: string
  name: string
}

interface MonitorStatRow {
  monitor_id: string
  found: number
  accepted: number
  archived: number
  pending: number
  accept_rate: number
}

interface Opportunity {
  id: string
  name: string
  phone: string | null
  website: string | null
  rating: number | null
  review_count: number | null
  business_status: string | null
  category: string | null
  city: string | null
  state: string | null
  radar_monitor_id: string | null
  created_at: string
  email: string | null
  email_source: string | null
  cnpj: string | null
  company_name: string | null
  whatsapp_valid: boolean | null
  notes: string | null
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
}

// Negócio fechado (permanente ou temporariamente) segundo o Google. Leads sem
// business_status (capturados antes da Task 1.2, ou vindos do cache antigo)
// são tratados como "aberto" — não há como saber, e não é razão pra escondê-los.
function isClosed(status: string | null): boolean {
  return status === 'CLOSED_PERMANENTLY' || status === 'CLOSED_TEMPORARILY'
}

const FEW_REVIEWS_THRESHOLD = 10

// Múltiplos nichos/cidades por monitor (Task 2.4) — mesmo limite usado no
// backend (run-radar-scans): até 3 termos por campo (3x3 = 9 combos no máximo).
const MAX_TERMS_PER_FIELD = 3
function splitTerms(raw: string): string[] {
  return [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))]
}
function parseTerms(raw: string): string[] {
  return splitTerms(raw).slice(0, MAX_TERMS_PER_FIELD)
}

// Fase 9 da auditoria: nada avisava sobre monitor duplicado (mesmo nicho×cidade
// já monitorado) — cota redundante ao Google Maps. Normaliza (minúsculo, sem
// espaço, ordem dos termos não importa) pra pegar "Padaria,Bar" === "bar, padaria".
function normalizeTermSet(raw: string): string {
  return splitTerms(raw).map(t => t.toLowerCase()).sort().join('|')
}

// Teto mensal: vazio ou não-positivo = sem teto. Sem essa validação, um "0" ou
// "-5" digitado por engano seria salvo como monthly_lead_cap e pausaria o
// monitor pra sempre (Freio 3 do backend trata capRemaining <= 0 como esgotado).
function parseMonthlyCap(raw: string): number | null {
  const n = Number(raw.trim())
  return raw.trim() && Number.isFinite(n) && n > 0 ? Math.floor(n) : null
}

function offerTypeLabel(o: OfferType | null): string {
  return o === 'site' ? 'Sites' : o === 'trafego' ? 'Tráfego/Marketing' : 'Genérico'
}

type ScoreLead = { rating: number | null; review_count: number | null; website: string | null; phone: string | null; business_status: string | null }

// Score de oportunidade (0-100): quanto menos presença/maturidade digital o
// negócio tem, maior a chance de ele precisar do que o usuário vende — e o
// "fit" pelo offer_type do monitor pesa o que mais importa pra cada oferta.
// Negócio fechado permanentemente não é oportunidade real (score 0).
function opportunityScore(lead: ScoreLead, offerType: OfferType | null): number {
  if (lead.business_status === 'CLOSED_PERMANENTLY') return 0

  const hasWebsite = !!lead.website
  const hasPhone = !!lead.phone
  const rating = lead.rating
  const reviews = lead.review_count ?? 0

  let maturityGap = 0
  if (!hasWebsite) maturityGap += 45
  if (!hasPhone) maturityGap += 10
  if (reviews < 5) maturityGap += 15
  else if (reviews < 20) maturityGap += 8

  let fit = 15 // baseline neutro (genérico/sem preset)
  if (offerType === 'site') {
    fit = hasWebsite ? 5 : 40
  } else if (offerType === 'trafego') {
    // Tráfego/marketing faz mais sentido pra quem já tem site mas pouca visibilidade
    fit = hasWebsite ? ((reviews < 20 || (rating != null && rating < 4)) ? 35 : 15) : 10
  }

  let score = maturityGap + fit
  if (lead.business_status === 'CLOSED_TEMPORARILY') score *= 0.3
  return Math.max(0, Math.min(100, Math.round(score)))
}

// Motivos legíveis por trás do score, pro tooltip do badge.
function opportunityReasons(lead: ScoreLead, offerType: OfferType | null): string[] {
  if (lead.business_status === 'CLOSED_PERMANENTLY') return ['Negócio fechado permanentemente']
  const reasons: string[] = []
  if (!lead.website) reasons.push('Sem site')
  else if (offerType === 'site') reasons.push('Já tem site (menor fit pra venda de site)')
  if (!lead.phone) reasons.push('Sem telefone')
  const reviews = lead.review_count ?? 0
  if (reviews < 5) reasons.push('Poucas avaliações')
  else if (reviews < 20) reasons.push('Avaliações moderadas')
  if (offerType === 'trafego' && hasLowVisibility(lead)) reasons.push('Pouca visibilidade — bom fit pra tráfego/marketing')
  if (lead.business_status === 'CLOSED_TEMPORARILY') reasons.push('Fechado temporariamente')
  if (reasons.length === 0) reasons.push('Negócio já bem estabelecido digitalmente')
  return reasons
}
function hasLowVisibility(lead: ScoreLead): boolean {
  return !!lead.website && ((lead.review_count ?? 0) < 20 || (lead.rating != null && lead.rating < 4))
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
    : f === 'quinzenal' ? 'A cada 14 dias, às 8h da manhã'
    : 'Toda semana, às 8h da manhã'
}
// Subtexto mostrado dentro de cada opção do seletor (cadência + horário)
function frequencySub(f: Frequency): string {
  return f === 'diaria' ? 'Todo dia · 8h' : f === 'quinzenal' ? 'A cada 14 dias · 8h' : 'A cada 7 dias · 8h'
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
  const {
    org, plan, monitorLimit,
    leadsUsed, extraLeads, effectiveLeadsLimit, leadsRemaining,
    isOverLeadsLimit, isNearLeadsLimit, daysUntilReset,
    isOverStorageCap, isNearStorageCap,
  } = useOrg()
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
  const [offerType, setOfferType] = useState<OfferType | null>(null)
  const [autoAccept, setAutoAccept] = useState(false)
  const [critNoWebsite, setCritNoWebsite] = useState(false)
  const [critPhone, setCritPhone] = useState(false)
  const [critMinRating, setCritMinRating] = useState('')
  const [critMaxReviews, setCritMaxReviews] = useState('')
  const [critOnlyOperational, setCritOnlyOperational] = useState(false)
  const [autoEnrollCampaignId, setAutoEnrollCampaignId] = useState('')
  const [autoTag, setAutoTag] = useState('')
  const [enrollCampaignId, setEnrollCampaignId] = useState('') // campanha p/ "Aceitar e enviar" na Caixa
  const [scanningNowId, setScanningNowId] = useState<string | null>(null) // monitor em "Varrer agora"
  // Guarda em ref (não em state) porque precisa ser síncrona: um duplo-clique
  // rápido dispara os dois eventos de click ANTES do React re-renderizar e
  // desabilitar o botão via `disabled={scanningNowId === m.id}` — o state por
  // si só não fecha essa corrida a tempo.
  const scanningNowRef = useRef<string | null>(null)
  const [monthlyLeadCap, setMonthlyLeadCap] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const [processingId, setProcessingId] = useState<string | null>(null) // item em aceitar/recusar individual

  // Filtros da Caixa: só organizam a EXIBIÇÃO — não persistem, não afetam a
  // cota (que já foi consumida na varredura) e não escondem nada do banco.
  const [filterNoWebsite, setFilterNoWebsite] = useState(false)
  const [filterHasPhone, setFilterHasPhone] = useState(false)
  const [filterFewReviews, setFilterFewReviews] = useState(false)
  const [filterOnlyOpen, setFilterOnlyOpen] = useState(false)
  const [filterMinRating, setFilterMinRating] = useState<number | null>(null)

  const PAGE_SIZE = 8

  // ── Queries ───────────────────────────────────────────────────────────────
  const { data: monitors, isLoading: loadingMonitors, isError: errorMonitors, refetch: refetchMonitors } = useQuery({
    queryKey: ['radar-monitors', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Monitor[]> => {
      const { data, error } = await supabase.from('radar_monitors')
        .select('id, query, location, max_per_scan, scan_interval_days, active, last_scan_at, created_at, offer_type, auto_accept, auto_accept_criteria, auto_enroll_campaign_id, auto_tag, monthly_lead_cap')
        .eq('org_id', orgId!)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as Monitor[]
    },
  })

  // Monitor já existente com o MESMO nicho×cidade normalizado (ordem dos termos
  // não importa) — aviso não-bloqueante no form pra evitar cota redundante ao
  // Google Maps. Exclui o próprio monitor sendo editado.
  const duplicateMonitor = useMemo(() => {
    if (!query.trim() || !location.trim() || !monitors) return null
    const qKey = normalizeTermSet(query)
    const lKey = normalizeTermSet(location)
    return monitors.find(m =>
      m.id !== editingMonitor?.id &&
      normalizeTermSet(m.query) === qKey &&
      normalizeTermSet(m.location) === lKey,
    ) ?? null
  }, [query, location, monitors, editingMonitor])

  const { data: opportunities, isLoading: loadingOpps, isError: errorOpps, refetch: refetchOpps } = useQuery({
    queryKey: ['radar-opportunities', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Opportunity[]> => {
      const { data, error } = await supabase.from('leads')
        .select('id, name, phone, website, rating, review_count, business_status, category, city, state, radar_monitor_id, created_at, email, email_source, cnpj, company_name, whatsapp_valid, notes, unsubscribed_email, unsubscribed_whatsapp')
        .eq('org_id', orgId!)
        .eq('radar_status', 'pendente')
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as unknown as Opportunity[]
    },
  })

  // Mesma query de Leads.tsx (instância de WhatsApp conectada), com chave
  // própria — cada tela busca sua própria vez, custo baixo e cacheado.
  const { data: connectedWaInstance } = useQuery<{ id: string; instance_name: string } | null>({
    queryKey: ['radar-connected-wa-instance', orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name')
        .eq('org_id', orgId!)
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle()
      return data as { id: string; instance_name: string } | null
    },
    enabled: !!orgId,
    staleTime: 30_000,
  })

  const {
    findingEmails, bulkFindEmails,
    findingCnpjRdap, bulkFindCnpj,
    cnpjProgress, bulkEnrichCnpj,
    validatingWhatsApp, bulkValidateWhatsApp,
    ambiguousEmailQueue, setAmbiguousEmailQueue, applyAmbiguousEmailPicks,
  } = useLeadEnrichmentActions({
    leads: opportunities ?? [],
    selected,
    connectedWaInstanceId: connectedWaInstance?.id ?? null,
    onEnriched: () => qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] }),
    onCnpjEnriched: () => qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] }),
  })

  // Campanhas de WhatsApp ainda não finalizadas — usadas no auto-enroll do monitor
  // e no "Aceitar e enviar" da Caixa. Enviar pra uma campanha já concluída/errada
  // não faria nada (nada redispara sozinho), então essas ficam fora da lista.
  const { data: enrollCampaigns } = useQuery({
    queryKey: ['radar-enroll-campaigns', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<EnrollCampaign[]> => {
      const { data, error } = await supabase.from('campaigns')
        .select('id, name')
        .eq('org_id', orgId!)
        .eq('channel', 'whatsapp')
        .in('status', ['rascunho', 'agendada', 'pausada'])
        .order('created_at', { ascending: false })
      if (error) throw error
      return data ?? []
    },
  })

  // Insights por monitor (achados/aceitos/arquivados/taxa de aceite, desde sempre —
  // não é só da semana). RPC já filtra pela org do chamador.
  const { data: monitorStats } = useQuery({
    queryKey: ['radar-monitor-stats', orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<MonitorStatRow[]> => {
      const { data, error } = await supabase.rpc('radar_monitor_stats')
      if (error) throw error
      return data ?? []
    },
  })
  const statsByMonitor = useMemo(
    () => new Map((monitorStats ?? []).map(s => [s.monitor_id, s])),
    [monitorStats],
  )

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
            qc.invalidateQueries({ queryKey: ['radar-monitor-stats', orgId] })
          }
        })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'radar_monitors', filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] }))
      .subscribe()
    return () => { channel.unsubscribe(); supabase.removeChannel(channel) }
  }, [orgId, qc])

  const activeCount = (monitors ?? []).filter(m => m.active).length
  const atLimit = activeCount >= monitorLimit
  const monitorById = useMemo(() => new Map((monitors ?? []).map(m => [m.id, m])), [monitors])

  // ── Mutations ───────────────────────────────────────────────────────────────
  // Monta o jsonb de critérios a partir do estado do formulário — chaves ausentes
  // (não marcadas / vazias) não restringem nada no backend.
  // Fase 26.12: sem clamp, `min_rating: 45` salvava sem erro e o critério
  // nunca casava com nenhum resultado real do Google (rating é 0-5) — toda
  // varredura seguinte queimava cota sem nunca aceitar nada. `Number('4,5')`
  // (vírgula decimal, comum em pt-BR) também virava NaN → null, desativando
  // o filtro em silêncio mesmo com o campo preenchido na tela.
  function buildAutoAcceptCriteria(): AutoAcceptCriteria {
    const c: AutoAcceptCriteria = {}
    if (critNoWebsite) c.require_no_website = true
    if (critPhone) c.require_phone = true
    if (critMinRating.trim()) {
      const parsed = Number(critMinRating.trim().replace(',', '.'))
      if (!Number.isFinite(parsed)) throw new Error('Nota mínima inválida — use um número entre 0 e 5.')
      c.min_rating = Math.min(5, Math.max(0, parsed))
    }
    if (critMaxReviews.trim()) {
      const parsed = Number(critMaxReviews.trim().replace(',', '.'))
      if (!Number.isFinite(parsed)) throw new Error('Máximo de avaliações inválido — use um número inteiro.')
      c.max_reviews = Math.max(0, Math.round(parsed))
    }
    if (critOnlyOperational) c.only_operational = true
    return c
  }
  function resetAutoAcceptForm() {
    setAutoAccept(false); setCritNoWebsite(false); setCritPhone(false)
    setCritMinRating(''); setCritMaxReviews(''); setCritOnlyOperational(false)
    setAutoEnrollCampaignId(''); setAutoTag('')
  }

  const createMonitor = useMutation({
    mutationFn: async () => {
      const q = query.trim(), loc = location.trim()
      if (!q || !loc) throw new Error('Preencha o nicho e a cidade.')
      // Vírgula agora vira múltiplas buscas (produto cartesiano de nichos x cidades)
      // na varredura — até 3 termos por campo, pra não multiplicar demais as
      // chamadas ao Google numa só varredura. Mais que isso, crie outro monitor.
      if (splitTerms(q).length > MAX_TERMS_PER_FIELD || splitTerms(loc).length > MAX_TERMS_PER_FIELD)
        throw new Error(`No máximo ${MAX_TERMS_PER_FIELD} nichos e ${MAX_TERMS_PER_FIELD} cidades por monitor. Crie outro monitor para mais.`)
      const { error } = await supabase.from('radar_monitors').insert({
        org_id: orgId!, created_by: user?.id ?? null,
        query: q, location: loc, max_per_scan: maxPerScan, active: true,
        scan_interval_days: FREQ_DAYS[frequency], offer_type: offerType,
        auto_accept: autoAccept, auto_accept_criteria: buildAutoAcceptCriteria(),
        auto_enroll_campaign_id: autoEnrollCampaignId || null, auto_tag: autoTag.trim() || null,
        monthly_lead_cap: parseMonthlyCap(monthlyLeadCap),
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Monitor criado! O Radar vai buscar negócios novos automaticamente.')
      setShowForm(false); setQuery(''); setLocation(''); setMaxPerScan(15); setFrequency('semanal'); setOfferType(null)
      setMonthlyLeadCap('')
      resetAutoAcceptForm()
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

  // "Varrer agora" — força a varredura de 1 monitor via run-radar-scans, autenticado
  // com o JWT do usuário (mesmo padrão de chamada de Edge Function já usado em
  // LeadSearchModal.tsx pro collect-leads). Consome cota normalmente, igual a
  // qualquer outra varredura — nada de gratuito aqui.
  const scanNowMutation = useMutation({
    mutationFn: async (monitorId: string) => {
      const { data: sessionData } = await supabase.auth.getSession()
      const session = sessionData?.session
      if (!session) throw new Error('Sessão expirada. Faça login novamente.')
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      if (!supabaseUrl) throw new Error('URL do Supabase não configurada')
      const res = await fetch(`${supabaseUrl}/functions/v1/run-radar-scans`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ monitor_id: monitorId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        const waitMin = json.retry_after_seconds != null ? Math.ceil(json.retry_after_seconds / 60) : null
        const suffix = waitMin != null ? ` Tente de novo em ~${waitMin} min.` : ''
        throw new Error((json.error ?? `Erro ${res.status}`) + suffix)
      }
      return json.results?.[0] as { status: string; inserted?: number; autoAccepted?: number; reason?: string } | undefined
    },
    onSuccess: (result) => {
      if (!result || result.status === 'completed') {
        const n = result?.inserted ?? 0
        toast.success(n > 0
          ? `${n} novo${n > 1 ? 's' : ''} negócio${n > 1 ? 's' : ''} encontrado${n > 1 ? 's' : ''}!`
          : 'Varredura concluída — nenhum negócio novo.')
      } else if (result.status === 'paused') {
        // Fase 9 da auditoria: `${result.reason}` interpolava direto no toast —
        // pra 'subscription:payment_overdue' (e outros códigos técnicos vindos
        // do backend) vazava texto interno pro usuário final. Mapeia pra
        // mensagens amigáveis conhecidas; qualquer código não mapeado cai num
        // texto genérico seguro, nunca o valor cru.
        const PAUSED_REASON_MESSAGES: Record<string, string> = {
          no_quota: 'Cota de leads esgotada — compre um pacote extra pra continuar.',
          monthly_cap_reached: 'Este monitor atingiu o teto mensal configurado.',
        }
        const friendly = result.reason?.startsWith('subscription:')
          ? 'Assinatura irregular — verifique o pagamento em Configurações.'
          : (result.reason ? PAUSED_REASON_MESSAGES[result.reason] : undefined)
        toast.warning(friendly ?? 'Varredura pausada.')
      } else if (result.status === 'skipped') {
        toast.info('Esse monitor já está sendo varrido agora.')
      } else {
        toast.error(result.reason ?? 'Varredura falhou.')
      }
      qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
      qc.invalidateQueries({ queryKey: ['radar-monitors', orgId] })
      qc.invalidateQueries({ queryKey: ['radar-monitor-stats', orgId] })
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao varrer agora'),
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
      if (splitTerms(q).length > MAX_TERMS_PER_FIELD || splitTerms(loc).length > MAX_TERMS_PER_FIELD)
        throw new Error(`No máximo ${MAX_TERMS_PER_FIELD} nichos e ${MAX_TERMS_PER_FIELD} cidades por monitor.`)
      const { error } = await supabase.from('radar_monitors')
        .update({
          query: q, location: loc, max_per_scan: maxPerScan, scan_interval_days: FREQ_DAYS[frequency], offer_type: offerType,
          auto_accept: autoAccept, auto_accept_criteria: buildAutoAcceptCriteria(),
          auto_enroll_campaign_id: autoEnrollCampaignId || null, auto_tag: autoTag.trim() || null,
          monthly_lead_cap: parseMonthlyCap(monthlyLeadCap),
        })
        .eq('id', id).eq('org_id', orgId!)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Monitor atualizado!')
      setShowForm(false); setEditingMonitor(null)
      setQuery(''); setLocation(''); setMaxPerScan(15); setFrequency('semanal'); setOfferType(null)
      setMonthlyLeadCap('')
      resetAutoAcceptForm()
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
    setOfferType(m.offer_type)
    setAutoAccept(m.auto_accept)
    const crit = m.auto_accept_criteria ?? {}
    setCritNoWebsite(!!crit.require_no_website)
    setCritPhone(!!crit.require_phone)
    setCritMinRating(crit.min_rating != null ? String(crit.min_rating) : '')
    setCritMaxReviews(crit.max_reviews != null ? String(crit.max_reviews) : '')
    setCritOnlyOperational(!!crit.only_operational)
    setAutoEnrollCampaignId(m.auto_enroll_campaign_id ?? '')
    setAutoTag(m.auto_tag ?? '')
    setMonthlyLeadCap(m.monthly_lead_cap != null ? String(m.monthly_lead_cap) : '')
    setEditingMonitor(m)
    setShowForm(true)
  }

  // Fase 14 da auditoria (achado 14.3): foto sob demanda — collect-leads só
  // gravou photo_reference pras oportunidades do Radar; a foto de verdade só
  // é baixada AQUI, quando o cliente aceita. Fire-and-forget: não bloqueia o
  // toast de sucesso do accept, e resolve-lead-photos é idempotente (pula
  // leads que já têm photo_url), então não tem problema disparar de novo se
  // o usuário aceitar o mesmo lote via duas abas.
  async function triggerPhotoResolve(ids: string[]) {
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const session = sessionData?.session
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      if (!session || !supabaseUrl) return
      await fetch(`${supabaseUrl}/functions/v1/resolve-lead-photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ lead_ids: ids }),
      })
    } catch {
      // Silencioso: a foto é um enriquecimento, não um requisito — o lead já
      // foi aceito com sucesso independentemente disso.
    }
  }

  const acceptOpps = useMutation({
    mutationFn: async (ids: string[]) => {
      const { data, error } = await supabase.rpc('radar_accept_opportunity', { p_lead_ids: ids })
      if (error) throw error
      return { count: Number(data ?? 0), ids }
    },
    onSuccess: ({ count: n, ids }) => {
      toast.success(`${n} lead${n !== 1 ? 's' : ''} aceito${n !== 1 ? 's' : ''} — já estão na sua base de leads.`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
      void triggerPhotoResolve(ids)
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

  // "Aceitar e enviar" — aceita (mesma RPC de sempre, org-scoped pelo JWT) e, se
  // deu certo, enfileira os aceitos na campanha escolhida (mesmo padrão de insert
  // em campaign_recipients já usado na criação manual de campanha). Conflito de
  // dedup (23505) é esperado se o lead já estiver na campanha — não é erro fatal.
  const acceptAndEnrollOpps = useMutation({
    mutationFn: async ({ ids, campaignId }: { ids: string[]; campaignId: string }) => {
      const { data, error } = await supabase.rpc('radar_accept_opportunity', { p_lead_ids: ids })
      if (error) throw error
      const n = Number(data ?? 0)
      if (n > 0) {
        // radar_accept_opportunity só retorna a contagem, não os ids que de fato
        // virou 'aceito' (podem ser menos que `ids` se algum já tinha sido
        // aceito/recusado por outra aba antes deste clique). Reconsulta escopado
        // à própria org antes de enfileirar — evita enfileirar leads que não
        // foram aceitos agora e, por defesa em profundidade, nunca deixa passar
        // um id fora da org (a RLS de campaign_recipients valida a campanha, não
        // o lead_id, então essa checagem aqui é a que garante o isolamento).
        const { data: accepted } = await supabase.from('leads')
          .select('id').in('id', ids).eq('org_id', orgId!).eq('radar_status', 'aceito')
        const acceptedIds = (accepted ?? []).map(l => l.id)
        if (acceptedIds.length > 0) {
          // Fase 26.1 (ALTO): upsert+ignoreDuplicates (não insert simples) —
          // um INSERT multi-linha sem ON CONFLICT falha o BATCH INTEIRO no
          // primeiro 23505 (lead já enfileirado antes), então nem os leads
          // realmente novos entravam. .select('id') devolve só as linhas que
          // REALMENTE foram inseridas (as duplicadas são silenciosamente
          // puladas, não retornadas) — total_recipients só cresce pelo que
          // de fato entrou, nunca pelo tamanho do array tentado.
          const { data: inserted, error: recipErr } = await supabase.from('campaign_recipients')
            .upsert(
              acceptedIds.map(lead_id => ({ campaign_id: campaignId, lead_id, status: 'pendente' as const })),
              { onConflict: 'campaign_id,lead_id', ignoreDuplicates: true },
            )
            .select('id')
          if (recipErr) throw recipErr
          if (inserted && inserted.length > 0) {
            const { error: incErr } = await supabase.rpc('increment_campaign_total_recipients', {
              p_campaign_id: campaignId, p_org_id: orgId!, p_delta: inserted.length,
            })
            if (incErr) console.error('[Radar] falha ao incrementar total_recipients:', incErr.message)
          }
        }
        return { count: n, ids: acceptedIds }
      }
      return { count: n, ids: [] as string[] }
    },
    onSuccess: ({ count: n, ids }) => {
      toast.success(`${n} lead${n !== 1 ? 's' : ''} aceito${n !== 1 ? 's' : ''} e enviado${n !== 1 ? 's' : ''} pra campanha.`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['radar-opportunities', orgId] })
      void triggerPhotoResolve(ids)
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao aceitar e enviar'),
  })

  const opps = opportunities ?? []

  // Score + offerType calculados 1x por oportunidade (não a cada comparação do sort
  // nem a cada render de linha) — reusado pelo filtro/ordenação e pelo badge da linha.
  const scoredOpps = useMemo(
    () => opps.map(o => {
      const offerType = o.radar_monitor_id ? monitorById.get(o.radar_monitor_id)?.offer_type ?? null : null
      return { ...o, offerType, score: opportunityScore(o, offerType) }
    }),
    [opps, monitorById],
  )

  const hasActiveFilters = filterNoWebsite || filterHasPhone || filterFewReviews || filterOnlyOpen || filterMinRating != null
  // Ordena por score de oportunidade (maior primeiro) — não afeta cota, só a ordem de exibição.
  const filteredOpps = useMemo(
    () => scoredOpps
      .filter(o => {
        if (filterNoWebsite && o.website) return false
        if (filterHasPhone && !o.phone) return false
        if (filterFewReviews && (o.review_count ?? 0) > FEW_REVIEWS_THRESHOLD) return false
        if (filterOnlyOpen && isClosed(o.business_status)) return false
        if (filterMinRating != null && (o.rating ?? 0) < filterMinRating) return false
        return true
      })
      .sort((a, b) => b.score - a.score),
    [scoredOpps, filterNoWebsite, filterHasPhone, filterFewReviews, filterOnlyOpen, filterMinRating],
  )
  function clearFilters() {
    setFilterNoWebsite(false); setFilterHasPhone(false); setFilterFewReviews(false)
    setFilterOnlyOpen(false); setFilterMinRating(null)
  }

  // Poda a seleção quando um filtro esconde um item já selecionado — sem isso,
  // "Aceitar (n)" agiria sobre leads que não estão mais visíveis na Caixa.
  useEffect(() => {
    setSelected(prev => {
      const visibleIds = new Set(filteredOpps.map(o => o.id))
      const next = new Set([...prev].filter(id => visibleIds.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [filteredOpps])

  const allSelected = filteredOpps.length > 0 && selected.size === filteredOpps.length

  // Paginação da Caixa — evita estourar a tela quando há muitas oportunidades.
  const totalPages = Math.max(1, Math.ceil(filteredOpps.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages - 1)
  const pagedOpps = filteredOpps.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  // Reajusta a página se ela sair do intervalo (ex.: após aceitar/recusar em lote, ou ao filtrar)
  useEffect(() => {
    if (page > totalPages - 1) setPage(Math.max(0, totalPages - 1))
  }, [page, totalPages])

  // Resumo por temperatura (para priorização visual no topo da Caixa) — reflete o que está filtrado/visível
  const tempSummary = filteredOpps.reduce(
    (acc, o) => { acc[classifyLead(o).label]++; return acc },
    { Quente: 0, Morno: 0, Frio: 0 } as Record<string, number>,
  )

  // Preview de consumo do formulário de monitor — precisa espelhar EXATAMENTE
  // a lógica de orçamento do backend (processMonitor em run-radar-scans): o
  // orçamento por varredura é max_per_scan DIVIDIDO entre os combos, não
  // multiplicado por eles (mais nichos/cidades = mais cobertura, não mais leads).
  const formComboCount = Math.max(1, parseTerms(query).length) * Math.max(1, parseTerms(location).length)
  const formScansPerMonth = 30 / FREQ_DAYS[frequency]
  const formRawEstimate = Math.round(maxPerScan * formScansPerMonth)
  const formCap = parseMonthlyCap(monthlyLeadCap)
  const formEstimate = formCap != null ? Math.min(formRawEstimate, formCap) : formRawEstimate

  const totalMonitorsFound = (monitorStats ?? []).reduce((s, r) => s + r.found, 0)
  const totalMonitorsAccepted = (monitorStats ?? []).reduce((s, r) => s + r.accepted, 0)

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
      {/* Header — Fase 17.6 (achado real via varredura de menu): sem
          flex-col no mobile, o botão "Novo monitor" ficava cortado fora da
          tela (nem o bloco de título nem o botão encolhiam/quebravam
          linha). */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-2">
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
          className="w-full sm:w-auto"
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

      {/* Cota de leads esgotada — o Radar consome a mesma cota da captação manual */}
      {isOverLeadsLimit && (
        <div className="p-4 bg-destructive/5 border-2 border-destructive/40 rounded-xl mb-4">
          <div className="flex items-start gap-3 mb-3">
            <div className="w-9 h-9 rounded-xl bg-destructive/10 flex items-center justify-center flex-shrink-0">
              <Warning size={18} weight="fill" className="text-destructive" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-destructive text-sm">Limite de leads atingido</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Você usou {leadsUsed.toLocaleString('pt-BR')} de {effectiveLeadsLimit.toLocaleString('pt-BR')} leads neste ciclo
                {extraLeads > 0 && ` (incluindo ${extraLeads.toLocaleString('pt-BR')} extras)`}. Seus monitores vão pausar as varreduras até você
                {daysUntilReset !== null && daysUntilReset > 0 ? ` aguardar ${daysUntilReset} ${daysUntilReset === 1 ? 'dia' : 'dias'}` : ' aguardar a renovação do ciclo'} ou comprar mais cota.
              </p>
            </div>
          </div>
          <Link
            to="/billing#topup"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold text-white transition-all hover:opacity-90 active:scale-[0.98]"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
          >
            Comprar pacote extra →
          </Link>
        </div>
      )}
      {!isOverLeadsLimit && isNearLeadsLimit && (
        <div className="flex items-center gap-3 p-3 bg-amber-500/8 border border-amber-500/30 rounded-xl text-sm mb-4">
          <Warning size={15} weight="fill" className="text-amber-600 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs text-amber-700">
              Você está perto do limite de leads do ciclo ({leadsUsed.toLocaleString('pt-BR')}/{effectiveLeadsLimit.toLocaleString('pt-BR')}).
              Restam <strong>{leadsRemaining.toLocaleString('pt-BR')}</strong> — o Radar também consome dessa cota a cada varredura.
              {' '}<Link to="/billing#topup" className="underline hover:text-brand-blue">Comprar pacote extra</Link>.
            </p>
          </div>
        </div>
      )}

      {/* Base de leads (capacidade de armazenamento) no limite — as oportunidades
          arquivadas aqui contam pra base, mesmo não aparecendo em /leads. */}
      {(isOverStorageCap || isNearStorageCap) && (
        <div className={`flex items-start gap-3 p-3 rounded-xl text-sm mb-4 ${isOverStorageCap ? 'bg-destructive/5 border-2 border-destructive/40' : 'bg-amber-500/8 border border-amber-500/30'}`}>
          <Warning size={15} weight="fill" className={`flex-shrink-0 mt-0.5 ${isOverStorageCap ? 'text-destructive' : 'text-amber-600'}`} />
          <div className="flex-1 min-w-0">
            <p className={`text-xs ${isOverStorageCap ? 'text-destructive font-semibold' : 'text-amber-700'}`}>
              {isOverStorageCap
                ? 'Sua base de leads está no limite do plano — capturas novas (incluindo o Radar) ficam pausadas até liberar espaço.'
                : 'Sua base de leads está perto do limite do plano.'}
              {' '}As oportunidades <strong>arquivadas</strong> aqui no Radar ocupam a base mesmo sem aparecer em Leads.
            </p>
            <Link
              to="/leads?purge=radar_arquivado"
              className={`inline-block mt-1.5 text-xs font-bold underline ${isOverStorageCap ? 'text-destructive' : 'text-amber-700'}`}
            >
              Esvaziar arquivados →
            </Link>
          </div>
        </div>
      )}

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

              <div className="flex-1 overflow-y-auto px-7 py-5 space-y-5">
                <div className="space-y-1.5">
                  <Label htmlFor="radar-query">Nicho / categoria *</Label>
                  <Input id="radar-query" value={query} onChange={e => setQuery(e.target.value)} placeholder="Ex.: clínica odontológica, salão de beleza" autoFocus />
                  <p className="text-[11px] text-muted-foreground">Até {MAX_TERMS_PER_FIELD} nichos separados por vírgula.</p>
                  <NicheSuggestions selected={query.trim() ? [query.trim().toLowerCase()] : []} closeOnPick onPick={setQuery} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="radar-location">Cidade / região *</Label>
                  <Input id="radar-location" value={location} onChange={e => setLocation(e.target.value)} placeholder="Ex.: Recife PE, Olinda PE" />
                  <p className="text-[11px] text-muted-foreground">Até {MAX_TERMS_PER_FIELD} cidades separadas por vírgula. Cada combinação nicho×cidade conta como uma busca na varredura.</p>
                  {duplicateMonitor && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                      Já existe {duplicateMonitor.active ? 'um monitor ativo' : 'um monitor pausado'} com esse mesmo nicho e cidade — criar outro vai gastar cota do Google Maps em duplicidade.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label id="radar-offer-type-label">O que você oferece? (opcional)</Label>
                  <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-labelledby="radar-offer-type-label">
                    {([null, 'site', 'trafego'] as const).map(o => (
                      <button
                        key={o ?? 'generico'} type="button" onClick={() => setOfferType(o)}
                        role="radio" aria-checked={offerType === o}
                        className={`py-2 px-1 rounded-lg border text-xs font-bold transition-all ${offerType === o ? 'bg-cyan-50 border-cyan-300 ring-1 ring-cyan-300 text-cyan-700' : 'border-border/60 hover:bg-muted text-foreground'}`}
                      >
                        {o === 'site' ? 'Sites' : o === 'trafego' ? 'Tráfego' : 'Genérico'}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">Usado só pra priorizar a Caixa por fit — não muda o que o Radar encontra.</p>
                </div>

                <div className="space-y-2 p-3 rounded-xl border border-border/60 bg-muted/20">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={autoAccept} onChange={e => setAutoAccept(e.target.checked)} className="accent-cyan-500 w-4 h-4" />
                    <span className="text-sm font-semibold">Auto-aceitar quem bater os critérios</span>
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    Quem não bater fica pendente na Caixa como sempre — a cota já foi consumida em todo caso.
                  </p>
                  {autoAccept && (
                    <div className="space-y-3 pt-2 border-t border-border/40 mt-2">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                          <input type="checkbox" checked={critNoWebsite} onChange={e => setCritNoWebsite(e.target.checked)} className="accent-cyan-500" />
                          Sem site
                        </label>
                        <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                          <input type="checkbox" checked={critPhone} onChange={e => setCritPhone(e.target.checked)} className="accent-cyan-500" />
                          Com telefone
                        </label>
                        <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                          <input type="checkbox" checked={critOnlyOperational} onChange={e => setCritOnlyOperational(e.target.checked)} className="accent-cyan-500" />
                          Só negócios abertos
                        </label>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label htmlFor="radar-crit-rating" className="text-xs">Nota mínima</Label>
                          <Input id="radar-crit-rating" type="number" min={0} max={5} step={0.5} value={critMinRating} onChange={e => setCritMinRating(e.target.value)} placeholder="ex.: 4" />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="radar-crit-reviews" className="text-xs">Máx. de avaliações</Label>
                          <Input id="radar-crit-reviews" type="number" min={0} value={critMaxReviews} onChange={e => setCritMaxReviews(e.target.value)} placeholder="ex.: 10" />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="radar-auto-campaign" className="text-xs">Enviar direto pra campanha (opcional)</Label>
                        <CustomSelect
                          value={autoEnrollCampaignId || '__none__'}
                          onValueChange={v => setAutoEnrollCampaignId(v === '__none__' ? '' : v)}
                          size="sm"
                          options={[{ value: '__none__', label: 'Nenhuma' }, ...(enrollCampaigns ?? []).map(c => ({ value: c.id, label: c.name }))]}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="radar-auto-tag" className="text-xs">Aplicar tag (opcional)</Label>
                        <Input id="radar-auto-tag" value={autoTag} onChange={e => setAutoTag(e.target.value)} placeholder="ex.: radar-qualificado" />
                      </div>
                    </div>
                  )}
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

                <div className="space-y-1.5">
                  <Label htmlFor="radar-cap">Teto mensal de leads deste monitor (opcional)</Label>
                  <Input
                    id="radar-cap" type="number" min={1} value={monthlyLeadCap}
                    onChange={e => setMonthlyLeadCap(e.target.value)} placeholder="Sem teto"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Estimativa: até <strong className="text-foreground">{formEstimate}</strong> leads/mês
                    {formComboCount > 1 && ` (orçamento dividido entre ${formComboCount} combinações de nicho×cidade)`}. Consome da sua cota de leads normalmente.
                  </p>
                  {formComboCount > maxPerScan && (
                    <p className="text-[11px] text-amber-600">
                      {formComboCount} combinações, mas o orçamento por varredura é {maxPerScan} — nem toda combinação é
                      varrida a cada vez (revezamento entre elas ao longo do tempo). Aumente o máximo por varredura pra cobrir todas de uma vez.
                    </p>
                  )}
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
        <div className="flex items-baseline justify-between mb-3 flex-wrap gap-1">
          <h2 className="text-xs font-black uppercase tracking-widest text-muted-foreground">
            Seus monitores {monitors ? `(${activeCount} ativo${activeCount !== 1 ? 's' : ''} de ${monitorLimit === 9999 ? '∞' : monitorLimit})` : ''}
          </h2>
          {monitorStats && monitorStats.length > 0 && (
            <span className="text-[11px] text-muted-foreground">
              No total: <strong className="text-foreground">{totalMonitorsFound}</strong> achados · <strong className="text-foreground">{totalMonitorsAccepted}</strong> aceitos
            </span>
          )}
        </div>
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
            {(monitors ?? []).map(m => {
              const stats = statsByMonitor.get(m.id)
              return (
              <div key={m.id} className={`p-4 rounded-xl border bg-white dark:bg-card ${m.active ? 'border-border/60' : 'border-border/40 opacity-70'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-sm text-foreground truncate" title={m.query}>{m.query}</p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5"><MapPin size={11} /> {m.location}</p>
                    <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-cyan-50 text-cyan-700 border border-cyan-100">
                        <Clock size={10} weight="fill" /> {frequencyLabel((m.scan_interval_days === 1 ? 'diaria' : m.scan_interval_days === 14 ? 'quinzenal' : 'semanal'))}
                      </span>
                      {m.offer_type && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-violet-50 text-violet-700 border border-violet-100">
                          {offerTypeLabel(m.offer_type)}
                        </span>
                      )}
                      {m.auto_accept && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-100">
                          <CheckCircle size={10} weight="fill" /> Auto-aceite
                        </span>
                      )}
                    </div>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${m.active ? 'bg-green-100 text-green-700' : 'bg-zinc-100 text-zinc-500'}`}>
                    {m.active ? 'Ativo' : 'Pausado'}
                  </span>
                </div>
                {stats && (
                  <div className="text-[11px] text-muted-foreground mt-2">
                    {stats.found} achado{stats.found !== 1 ? 's' : ''} · {stats.accepted} aceito{stats.accepted !== 1 ? 's' : ''}
                    {(stats.accepted + stats.archived) > 0 && ` (${stats.accept_rate}% de taxa de aceite)`}
                  </div>
                )}
                <div className="flex items-center justify-between mt-3 pt-3 border-t border-border/30">
                  <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Clock size={11} /> {m.last_scan_at ? `varrido ${timeAgo(m.last_scan_at)}` : 'aguardando 1ª varredura'}
                  </span>
                  <div className="flex items-center gap-1">
                    {m.active && (
                      <button
                        onClick={() => {
                          if (scanningNowRef.current === m.id) return
                          scanningNowRef.current = m.id
                          setScanningNowId(m.id)
                          scanNowMutation.mutate(m.id, { onSettled: () => { scanningNowRef.current = null; setScanningNowId(null) } })
                        }}
                        disabled={scanningNowId === m.id}
                        aria-label="Varrer agora"
                        title="Varrer agora — consome cota normalmente"
                        className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        {scanningNowId === m.id ? <CircleNotch size={15} className="animate-spin" /> : <MagnifyingGlass size={15} />}
                      </button>
                    )}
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
              )
            })}
          </div>
        )}
      </section>

      {/* Caixa de Oportunidades */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-black uppercase tracking-widest text-muted-foreground">
            Caixa de Oportunidades {opps.length > 0 ? `(${opps.length})` : ''}
          </h2>
          {filteredOpps.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSelected(allSelected ? new Set() : new Set(filteredOpps.map(o => o.id)))}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                {allSelected ? 'Limpar seleção' : 'Selecionar todos'}
              </button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const targets = selected.size > 0 ? [...selected] : filteredOpps.map(o => o.id)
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
                Recusar {selected.size > 0 ? `(${selected.size})` : `todas (${filteredOpps.length})`}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  const targets = selected.size > 0 ? [...selected] : filteredOpps.map(o => o.id)
                  // Fase 26.12: "Aceitar" agia sobre todos os filtrados sem
                  // confirmação, ao contrário de "Recusar" — e não há desfazer
                  // (a oportunidade vira lead de verdade na base).
                  confirm({
                    title: `Aceitar ${targets.length} oportunidade${targets.length > 1 ? 's' : ''}?`,
                    description: 'As aceitas viram leads na sua base imediatamente. Não há desfazer por aqui — pra reverter, exclua o lead depois.',
                    confirmLabel: 'Aceitar',
                    onConfirm: () => acceptOpps.mutate(targets),
                  })
                }}
                disabled={acceptOpps.isPending || archiveOpps.isPending}
              >
                {acceptOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <CheckCircle size={14} weight="fill" />}
                Aceitar {selected.size > 0 ? `(${selected.size})` : `todos (${filteredOpps.length})`}
              </Button>
              {(enrollCampaigns ?? []).length > 0 && (
                <>
                  <CustomSelect
                    value={enrollCampaignId || '__none__'}
                    onValueChange={v => setEnrollCampaignId(v === '__none__' ? '' : v)}
                    size="sm" className="w-auto min-w-[140px]"
                    options={[{ value: '__none__', label: 'Campanha…' }, ...(enrollCampaigns ?? []).map(c => ({ value: c.id, label: c.name }))]}
                  />
                  <Button
                    size="sm" variant="outline"
                    disabled={!enrollCampaignId || acceptAndEnrollOpps.isPending || archiveOpps.isPending || acceptOpps.isPending}
                    onClick={() => acceptAndEnrollOpps.mutate({
                      ids: selected.size > 0 ? [...selected] : filteredOpps.map(o => o.id),
                      campaignId: enrollCampaignId,
                    })}
                  >
                    {acceptAndEnrollOpps.isPending ? <CircleNotch size={14} className="animate-spin" /> : <Broadcast size={14} weight="fill" />}
                    Aceitar e enviar
                  </Button>
                </>
              )}
              {/* Enriquecimento — só com seleção explícita (nunca "todos os
                  filtrados" por padrão, diferente de Aceitar/Recusar): rodar
                  CNPJ/WhatsApp em até 200 itens sem confirmação seria
                  surpreendente, e o rate limit de CNPJ levaria 20+ minutos. */}
              {selected.size > 0 && (
                <>
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={findingEmails}
                    onClick={bulkFindEmails}
                    title="Busca e-mail via RDAP nos selecionados sem e-mail (grátis, sem IA)"
                  >
                    {findingEmails ? <CircleNotch size={13} className="animate-spin" /> : <EnvelopeSimple size={13} />}
                    {findingEmails ? 'Buscando…' : 'Buscar e-mails'}
                  </Button>
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={findingCnpjRdap}
                    onClick={bulkFindCnpj}
                    title="Descobre o CNPJ via RDAP do domínio .br (grátis, sem custo de IA)"
                  >
                    {findingCnpjRdap ? <CircleNotch size={13} className="animate-spin" /> : <IdentificationCard size={13} />}
                    {findingCnpjRdap ? 'Buscando…' : 'Descobrir CNPJ'}
                  </Button>
                  {(() => {
                    const cnpjEligibleCount = (opportunities ?? []).filter(o => selected.has(o.id) && !!o.cnpj).length
                    const handleBulkEnrichCnpj = () => {
                      if (cnpjEligibleCount <= 10) {
                        bulkEnrichCnpj()
                        return
                      }
                      const estimatedMinutes = Math.ceil((cnpjEligibleCount * 6.5) / 60)
                      confirm({
                        title: `Enriquecer CNPJ de ${cnpjEligibleCount} oportunidades?`,
                        description: `A API pública tem limite de 10/min, então isso leva cerca de ${estimatedMinutes} minuto${estimatedMinutes > 1 ? 's' : ''} — e não é possível cancelar no meio.`,
                        confirmLabel: 'Enriquecer',
                        onConfirm: bulkEnrichCnpj,
                      })
                    }
                    return (
                      <Button
                        variant="outline" size="sm" className="h-8 text-xs"
                        disabled={!!cnpjProgress || cnpjEligibleCount === 0}
                        onClick={handleBulkEnrichCnpj}
                        title={cnpjEligibleCount > 0
                          ? 'Enriquece dados da empresa a partir do CNPJ já cadastrado (limite de 10/min da API pública)'
                          : 'Nenhum selecionado tem CNPJ cadastrado — descubra primeiro via "Descobrir CNPJ"'}
                      >
                        {cnpjProgress
                          ? <><CircleNotch size={13} className="animate-spin" /> CNPJ {cnpjProgress.done}/{cnpjProgress.total}</>
                          : <><IdentificationCard size={13} /> Enriquecer CNPJ{cnpjEligibleCount > 0 ? ` (${cnpjEligibleCount})` : ''}</>
                        }
                      </Button>
                    )
                  })()}
                  <Button
                    variant="outline" size="sm" className="h-8 text-xs"
                    disabled={validatingWhatsApp || !connectedWaInstance}
                    onClick={bulkValidateWhatsApp}
                    title={connectedWaInstance ? 'Verifica se o número tem WhatsApp ativo' : 'Nenhuma instância de WhatsApp conectada'}
                  >
                    {validatingWhatsApp ? <CircleNotch size={13} className="animate-spin" /> : <WhatsappLogo size={13} weight="fill" />}
                    {validatingWhatsApp ? 'Validando…' : 'Validar WhatsApp'}
                  </Button>
                </>
              )}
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

        {/* Filtros da Caixa — só organizam a exibição, não afetam a cota */}
        {opps.length > 0 && (
          <div className="mb-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-muted-foreground mr-0.5">Filtrar:</span>
              {([
                { key: 'noWebsite', label: 'Sem site', active: filterNoWebsite, toggle: () => setFilterNoWebsite(v => !v) },
                { key: 'hasPhone', label: 'Com telefone', active: filterHasPhone, toggle: () => setFilterHasPhone(v => !v) },
                { key: 'fewReviews', label: `Poucas avaliações (≤${FEW_REVIEWS_THRESHOLD})`, active: filterFewReviews, toggle: () => setFilterFewReviews(v => !v) },
                { key: 'onlyOpen', label: 'Só abertos', active: filterOnlyOpen, toggle: () => setFilterOnlyOpen(v => !v) },
              ] as const).map(f => (
                <button
                  key={f.key}
                  type="button"
                  onClick={f.toggle}
                  aria-pressed={f.active}
                  className={`px-2 py-1 rounded-full text-[11px] font-medium border transition-colors ${f.active ? 'bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-400 border-cyan-300 dark:border-cyan-800' : 'bg-white dark:bg-card text-muted-foreground border-border/60 hover:bg-muted'}`}
                >
                  {f.label}
                </button>
              ))}
              <CustomSelect
                value={filterMinRating != null ? String(filterMinRating) : '__any__'}
                onValueChange={v => setFilterMinRating(v === '__any__' ? null : Number(v))}
                size="sm"
                className={`w-auto rounded-full px-2 py-1 text-[11px] font-medium border ${filterMinRating != null ? 'bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-400 border-cyan-300 dark:border-cyan-800' : 'bg-white dark:bg-card text-muted-foreground border-border/60'}`}
                options={[
                  { value: '__any__', label: 'Nota: qualquer' },
                  { value: '3', label: 'Nota ≥ 3' },
                  { value: '4', label: 'Nota ≥ 4' },
                  { value: '4.5', label: 'Nota ≥ 4,5' },
                ]}
              />
              {hasActiveFilters && (
                <button onClick={clearFilters} className="text-[11px] text-cyan-600 hover:underline ml-1">Limpar filtros</button>
              )}
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              O filtro só organiza o que já chegou — não muda sua cota de leads (os achados já foram contados) e não descarta nada.
            </p>
          </div>
        )}

        {/* Resumo por temperatura */}
        {filteredOpps.length > 0 && (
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
        ) : filteredOpps.length === 0 ? (
          <div className="text-center py-10 rounded-2xl border border-dashed border-border/60 bg-muted/20">
            <MagnifyingGlass size={32} className="mx-auto mb-2 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">Nenhuma oportunidade bate com os filtros</p>
            <button onClick={clearFilters} className="text-xs text-cyan-600 hover:underline mt-1">Limpar filtros</button>
          </div>
        ) : (
          <div className="space-y-2">
            {pagedOpps.map(o => {
              const mon = o.radar_monitor_id ? monitorById.get(o.radar_monitor_id) : null
              const isSel = selected.has(o.id)
              const temp = classifyLead(o)
              const cat = prettyCategory(o.category)
              const scoreReasons = opportunityReasons(o, o.offerType)
              return (
                <div
                  key={o.id}
                  className={`flex items-start sm:items-center gap-3 p-3 pl-4 rounded-xl border border-l-[3px] bg-white dark:bg-card transition-all hover:shadow-sm ${isSel ? 'border-cyan-300 dark:border-cyan-700 bg-cyan-50/40 dark:bg-cyan-950/20 border-l-cyan-400' : `border-border/60 ${temp.ring}`}`}
                >
                  <input
                    type="checkbox" checked={isSel}
                    onChange={() => setSelected(prev => {
                      const n = new Set(prev)
                      if (n.has(o.id)) n.delete(o.id)
                      else n.add(o.id)
                      return n
                    })}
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
                      <button
                        type="button"
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border cursor-help ${o.score >= 70 ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : o.score >= 40 ? 'bg-violet-50 text-violet-600 border-violet-200' : 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}
                        title={`Oportunidade: ${o.score}/100 — ${scoreReasons.join('; ')}`}
                        aria-label={`Oportunidade ${o.score} de 100 — ${scoreReasons.join('; ')}`}
                      >
                        🎯 {o.score}
                      </button>
                      {o.rating != null && (
                        <span className="text-[11px] text-amber-600 flex items-center gap-0.5 flex-shrink-0 font-medium">
                          <Star size={11} weight="fill" />{o.rating}{o.review_count != null && <span className="text-amber-600/70">({o.review_count})</span>}
                        </span>
                      )}
                      {isClosed(o.business_status) && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-500 border border-zinc-200">Fechado</span>
                      )}
                    </div>
                    {/* Sinais compartilhados (Fase 2.0 do plano de melhorias) —
                        CNPJ, e-mail estimado, WhatsApp válido/inválido, opt-out.
                        radar_status é sempre 'pendente' aqui, então o badge
                        "Radar" (só aparece pra 'aceito') nunca renderiza nesta
                        tela — correto, não é um bug. */}
                    {/* rating/review_count/category/website/business_status são anulados aqui
                        porque o card do Radar já os renderiza com sua própria lógica (inclusive
                        prettyCategory(), que suprime categorias genéricas do Google Maps como
                        "establishment"/"point of interest"/"food" — LeadQualitySignals não tem
                        essa supressão e mostraria a categoria crua, desfazendo o filtro). Só os
                        sinais NOVOS deste plano (CNPJ, e-mail, WhatsApp, notas, opt-out) chegam
                        ao componente compartilhado. */}
                    <LeadQualitySignals lead={{
                      ...o,
                      radar_status: 'pendente',
                      rating: null,
                      review_count: null,
                      category: null,
                      website: null,
                      business_status: null,
                    }} />
                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground mt-1 flex-wrap">
                      {cat && <span className="truncate max-w-[120px]" title={cat}>{cat}</span>}
                      {(o.city || o.state) && <span className="flex items-center gap-0.5 truncate max-w-[160px]" title={[o.city, o.state].filter(Boolean).join(' - ')}><MapPin size={10} className="flex-shrink-0" />{[o.city, o.state].filter(Boolean).join(' - ')}</span>}
                      {o.phone && <span className="flex items-center gap-0.5" title={o.phone}><Phone size={10} className="flex-shrink-0" />{o.phone}</span>}
                      {o.email && <a href={`mailto:${o.email}`} onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 truncate max-w-[160px] hover:text-foreground" title={o.email}><EnvelopeSimple size={10} className="flex-shrink-0" />{o.email}</a>}
                      {o.website && normalizeWebsiteInput(o.website) && <a href={normalizeWebsiteInput(o.website) ?? undefined} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="flex items-center gap-0.5 text-brand-blue hover:underline"><Globe size={10} />site</a>}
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
      <AmbiguousEmailPickerDialog
        queue={ambiguousEmailQueue}
        onChange={setAmbiguousEmailQueue}
        onApply={applyAmbiguousEmailPicks}
        onClose={() => setAmbiguousEmailQueue([])}
      />
    </div>
  )
}
