import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import {
  MagnifyingGlass,
  X,
  Buildings,
  MapPin,
  Users,
  CheckCircle,
  Warning,
  MapTrifold,
  Database,
  Lightning,
  ShieldCheck,
  ArrowCounterClockwise,
  Copy,
  ArrowRight,
  ClockCounterClockwise,
  Info,
  TrendUp,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { normalizeForComparison } from '@/shared/lib/string-normalize'
import { buildMunicipiosIndex, findMunicipioByCode, type Municipio, type MunicipiosIndex } from '@/shared/lib/municipiosIndex'
import { buildLocationFieldValue } from '@/shared/lib/locationFieldValue'
import { capEffectiveCities } from '@/shared/lib/capEffectiveCities'
import type { NearbyCity } from '@/shared/lib/nearbyCities'
import { equalWeights, isAtEqualDistribution } from '@/shared/lib/cityWeights'

const MAX_EFFECTIVE_CITIES = 10
import { useOrg } from '@/app/providers/OrgContext'
import { useAuth } from '@/app/providers/AuthContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { CustomCalendar } from '@/shared/ui/custom-calendar'
import { CityAutocomplete } from '@/shared/ui/city-autocomplete'
import { CityWeightSliders } from '@/shared/ui/city-weight-sliders'
import { NicheSuggestions } from '@/features/leads/components/NicheSuggestions'
import { MapTrifold as RadiusIcon } from '@phosphor-icons/react'

const EMPTY_MUNICIPIOS_INDEX = buildMunicipiosIndex([])
// Leaflet + tiles do OSM só entram no bundle quando o modo "Escolher raio" é
// ligado — não encarece o carregamento normal do modal.
const RadiusMap = lazy(() => import('@/shared/ui/radius-map').then(m => ({ default: m.RadiusMap })))

const BUSINESS_CONTACT_WHATSAPP = '5581984451243' // comercial DizPara

const schema = z.object({
  query: z.string().trim().min(2, 'Mínimo 2 caracteres'),
  location: z.string().trim().min(2, 'Informe a cidade ou região para buscar'),
  maxResults: z.coerce.number().int().min(1).max(500),
})

type FormData = z.infer<typeof schema>

interface Result {
  inserted: number
  skipped: number
  quota_remaining: number
  queries_tried?: number
  auto_expanded?: boolean
  google_api_degraded?: boolean
}

const STAGES = [
  { icon: MapTrifold, label: 'Consultando Google Maps', short: 'Google Maps' },
  { icon: Users, label: 'Processando resultados', short: 'Processando' },
  { icon: Database, label: 'Salvando leads', short: 'Salvando' },
]

const TIPS = [
  { icon: Buildings, text: 'Use o nome do segmento: "Dentista", "Academia", "Imobiliária"' },
  { icon: MapPin, text: 'Informe a cidade para resultados mais precisos' },
  { icon: Lightning, text: 'Leads já coletados são ignorados automaticamente' },
  { icon: ShieldCheck, text: 'Dados direto do Google Maps — pode haver cache de buscas recentes' },
]

const QUANTITY_PRESETS = [5, 15, 50, 100, 250, 500]

// ── Histórico de buscas (Supabase — tabela lead_search_history) ───────────────
interface HistoryEntry {
  query: string
  location: string
  maxResults: number
  searchedAt: string
}

function historyTimeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diff < 60) return 'agora'
  if (diff < 3600) return `${Math.floor(diff / 60)}min`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d`
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

// ── Sugestões de regiões por cidade ──────────────────────────────────────────
const ZONE_KEYWORDS = ['centro', 'zona sul', 'zona norte', 'zona leste', 'zona oeste']

function getRegionSuggestions(location = ''): string[] {
  const loc = location.toLowerCase().trim()
  if (!loc || loc === 'brasil') return ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Curitiba']

  let raw: string[]
  if (loc.includes('são paulo') || loc === 'sp' || loc === 'sao paulo')
    raw = ['São Paulo - Zona Sul', 'São Paulo - Zona Norte', 'São Paulo - Zona Leste', 'Pinheiros', 'Moema', 'Tatuapé', 'Santo André', 'Guarulhos', 'Campinas', 'Osasco']
  else if (loc.includes('rio de janeiro') || loc === 'rj' || loc === 'rio')
    raw = ['Barra da Tijuca', 'Ipanema', 'Botafogo', 'Tijuca', 'Niterói', 'Nova Iguaçu', 'São Gonçalo', 'Duque de Caxias']
  else if (loc.includes('belo horizonte') || loc === 'bh')
    raw = ['Savassi', 'Lourdes', 'Buritis', 'Pampulha', 'Contagem', 'Betim', 'Venda Nova']
  else if (loc.includes('curitiba') || loc === 'cwb')
    raw = ['Batel', 'Água Verde', 'Portão', 'Maringá', 'Londrina', 'São José dos Pinhais', 'Colombo']
  else if (loc.includes('salvador') || loc === 'ssa')
    raw = ['Barra', 'Pituba', 'Itapuã', 'Lauro de Freitas', 'Camaçari', 'Feira de Santana']
  else if (loc.includes('fortaleza') || loc === 'for')
    raw = ['Meireles', 'Aldeota', 'Messejana', 'Maracanaú', 'Caucaia', 'Sobral']
  else if (loc.includes('recife') || loc === 'rec')
    raw = ['Boa Viagem', 'Casa Forte', 'Olinda', 'Caruaru', 'Jaboatão dos Guararapes']
  else if (loc.includes('porto alegre') || loc === 'poa')
    raw = ['Moinhos de Vento', 'Bom Fim', 'Canoas', 'São Leopoldo', 'Gravataí', 'Caxias do Sul']
  else {
    // Cidade genérica — remove zona/"e região" já presente para não duplicar (ex: "X - Centro - Centro")
    let base = location.trim().replace(/\s+e\s+regi[ãa]o\s*$/i, '').trim()
    const parts = base.split(/\s*-\s*/)
    let usedZone = ''
    if (parts.length > 1 && ZONE_KEYWORDS.includes(parts[parts.length - 1].toLowerCase())) {
      usedZone = parts.pop()!.toLowerCase()
      base = parts.join(' - ').trim()
    }
    const zones = ['Centro', 'Zona Sul', 'Zona Norte', 'Zona Leste', 'Zona Oeste']
    raw = zones.filter(z => z.toLowerCase() !== usedZone).map(z => `${base} - ${z}`)
  }

  // Nunca sugerir a localização exata que o usuário acabou de buscar
  return raw.filter(s => s.toLowerCase().trim() !== loc)
}

function getQueryVariations(query: string): string[] {
  const q = query.toLowerCase()
  if (q.includes('academia') || q.includes('gym') || q.includes('fitness'))
    return ['Gym', 'Crossfit', 'Pilates', 'Musculação', 'Personal trainer']
  if (q.includes('restaurante'))
    return ['Lanchonete', 'Pizzaria', 'Hamburgueria', 'Self service', 'Churrascaria']
  if (q.includes('dentista') || q.includes('odonto'))
    return ['Clínica odontológica', 'Ortodontia', 'Implante dentário']
  if (q.includes('médico') || q.includes('clínica'))
    return ['Consultório médico', 'Clínica geral', 'Pronto atendimento', 'Laboratório']
  if (q.includes('advogado') || q.includes('advocacia'))
    return ['Escritório de advocacia', 'Consultoria jurídica', 'Defensoria']
  if (q.includes('imobiliária') || q.includes('imóvel'))
    return ['Imobiliária', 'Corretor de imóveis', 'Administradora de condomínios']
  if (q.includes('salão') || q.includes('cabeleir'))
    return ['Barbearia', 'Studio de beleza', 'Nail design', 'Spa']
  return []
}

export function LeadSearchModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const {
    org, plan, leadsUsed, extraLeads, effectiveLeadsLimit,
    leadsRemaining, isOverLeadsLimit, isNearLeadsLimit,
    daysUntilReset, cycleResetDate,
  } = useOrg()
  const isBusinessPlan = plan === 'business'
  const { user } = useAuth()
  const remaining = leadsRemaining
  const usedPercent = effectiveLeadsLimit > 0 ? Math.min(100, Math.round((leadsUsed / effectiveLeadsLimit) * 100)) : 0

  const [loading, setLoading] = useState(false)
  const [stage, setStage] = useState(0)
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [lastSearch, setLastSearch] = useState<{ query: string; location?: string } | null>(null)
  const [customMode, setCustomMode] = useState(false)
  const [scheduleMode, setScheduleMode] = useState(false)
  const [scheduledAt, setScheduledAt] = useState('')
  const [scheduling, setScheduling] = useState(false)
  const [searchHistory, setSearchHistory] = useState<HistoryEntry[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [selectedCities, setSelectedCities] = useState<Municipio[]>([])
  const [cityFreeText, setCityFreeText] = useState('')
  const [municipiosIndex, setMunicipiosIndex] = useState<MunicipiosIndex | null>(null)
  const [radiusMode, setRadiusMode] = useState(false)
  const [radiusKm, setRadiusKm] = useState(25)
  const [nearbyCities, setNearbyCities] = useState<NearbyCity[]>([])
  const [topCities, setTopCities] = useState<{ codigoIbge: string }[]>([])
  const [cityWeights, setCityWeights] = useState<Record<string, number>>({})
  const stageTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const backgroundedRef = useRef(false)

  const { register, handleSubmit, setValue, formState: { errors }, watch } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { maxResults: Math.min(50, Math.max(1, remaining)) },
  })

  // Carrega o JSON de municípios do IBGE (~480KB) só quando o modal abre,
  // fora do bundle principal — a autocomplete funciona como texto livre
  // (sem sugestões) até terminar de carregar.
  useEffect(() => {
    let cancelled = false
    import('@/shared/data/ibge-municipios.json').then(mod => {
      if (cancelled) return
      setMunicipiosIndex(buildMunicipiosIndex(mod.default.municipios))
    })
    return () => { cancelled = true }
  }, [])

  // Cidades que de fato entram na busca: selecionadas + (no modo raio) as
  // vizinhas mais próximas até o teto. Levantado pra useMemo (antes só
  // existia dentro do useEffect de sincronização abaixo) porque os sliders
  // de distribuição por cidade (CityWeightSliders) também precisam dessa
  // lista pro render, sem recalculá-la duas vezes.
  const effectiveCities = useMemo(
    () => (radiusMode ? capEffectiveCities(selectedCities, nearbyCities, MAX_EFFECTIVE_CITIES) : selectedCities),
    [radiusMode, selectedCities, nearbyCities],
  )

  // Sincroniza a seleção de cidades + texto livre com o campo `location` do
  // formulário — mantém o contrato existente (string "Cidade - UF, ...").
  // No modo raio, inclui as cidades vizinhas calculadas pelo RadiusMap: isso
  // já basta pro backend tratar como busca multi-cidade (collect-leads já
  // pula a expansão por string nesse caso — ver Fase 3) sem precisar de
  // nenhuma lógica nova lá.
  useEffect(() => {
    setValue('location', buildLocationFieldValue(effectiveCities, cityFreeText))
  }, [effectiveCities, cityFreeText, setValue])

  // Reseta os pesos por cidade pra divisão igual sempre que o CONJUNTO de
  // `effectiveCities` muda (cidade adicionada/removida, raio recalculado).
  // Compara por um ID derivado do conjunto (ordenado, pra não disparar por
  // mera reordenação) em vez de pelas próprias referências de objeto —
  // `effectiveCities` é um array novo em toda renderização onde `radiusMode`
  // é true (capEffectiveCities sempre retorna um array novo), então comparar
  // por identidade do array no dep do useEffect gastaria resetar os pesos
  // (e perder o ajuste manual do usuário) em renders onde o conjunto de
  // cidades nem mudou de verdade.
  const effectiveCityIdsRef = useRef('')
  useEffect(() => {
    const ids = effectiveCities.map(c => c.codigoIbge).sort().join(',')
    if (ids !== effectiveCityIdsRef.current) {
      const isFirstSet = effectiveCityIdsRef.current === ''
      effectiveCityIdsRef.current = ids
      setCityWeights(prev => {
        // Só avisa quando o reset de verdade DESCARTA um ajuste manual do
        // usuário -- usa isAtEqualDistribution (compara o MULTISET de
        // valores de `prev`, não um mapeamento chave→valor). Achado 4 da
        // revisão final (2026-10-17): o anti-goal do design pede que este
        // reset nunca seja silencioso. Correção da re-revisão (mesma data):
        // a primeira versão reconstruía "como era o igual antigo" via
        // `equalWeights(Object.keys(prev))`, mas `Object.keys` em chaves
        // numéricas (código IBGE) sempre itera em ordem NUMÉRICA crescente,
        // nunca na ordem de inserção original -- dava falso positivo (toast
        // disparando sem o usuário ter tocado em nenhum slider) sempre que o
        // nº de cidades tinha resto != 0 ao dividir 100. Comparar só a
        // distribuição de valores (sem se importar com qual cidade tem o
        // "+1" do resto) elimina o problema de ordenação por completo.
        const hadCustomWeights = !isFirstSet && Object.keys(prev).length > 0 && !isAtEqualDistribution(prev)
        if (hadCustomWeights) {
          toast.info('Distribuição redefinida para igual porque as cidades mudaram.')
        }
        return equalWeights(effectiveCities.map(c => c.codigoIbge))
      })
    }
  }, [effectiveCities])

  function toggleRadiusMode() {
    const next = !radiusMode
    setRadiusMode(next)
    if (!next) setNearbyCities([]) // desligando: limpa vizinhas calculadas, evita location "preso" na expansão antiga
  }

  function addCityFromTopList(city: Municipio) {
    if (selectedCities.length >= 10 || selectedCities.some(c => c.codigoIbge === city.codigoIbge)) return
    // Desestrutura explicitamente: `city` aqui pode trazer o campo interno
    // `searchCount` (enrichedTopCities) grudado -- mesma classe de bug já
    // corrigida em searchMunicipiosByPrefix (Fase 1).
    const { codigoIbge, nome, uf, lat, lng } = city
    setSelectedCities(prev => [...prev, { codigoIbge, nome, uf, lat, lng }])
  }

  const maxResults = watch('maxResults')
  const queryValue = watch('query') ?? ''
  const locationValue = watch('location') ?? ''
  const selectedNiches = queryValue.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  // Busca "estreita" = 1 nicho + 1 cidade. Nela o Google entrega ~50-60 no máximo
  // (limite de 20/consulta dele). Volume alto (100+) só faz sentido em busca ampla
  // (vários nichos/cidades por vírgula). Usado para avisar o cliente antes da busca.
  const isNarrowSearch = selectedNiches.length <= 1 && !locationValue.includes(',')
  const showVolumeHint = isNarrowSearch && (maxResults ?? 0) >= 100

  // Busca repetida: se o cliente já buscou este mesmo nicho+cidade, o Google tende a
  // devolver os mesmos negócios (que ele já tem). Re-buscar consome cota e quase não
  // traz novos. Avisamos ANTES para ele decidir — evita "queimar" cota à toa.
  // Comparação tolerante: ignora acento, caixa e separadores ("Recife - PE" == "recife pe").
  const repeatSearch = queryValue.trim().length >= 2 && locationValue.trim().length >= 2
    ? searchHistory.find(h =>
        normalizeForComparison(h.query) === normalizeForComparison(queryValue) &&
        normalizeForComparison(h.location ?? '') === normalizeForComparison(locationValue))
    : undefined
  const showRepeatWarning = !!repeatSearch

  // Enriquece o ranking anônimo (só codigo_ibge) com nome/UF do JSON local
  // do IBGE — nada disso vem do banco, não há como vazar quem buscou.
  // Esconde cidades já selecionadas (nada a "adicionar" de novo).
  const selectedCodes = new Set(selectedCities.map(c => c.codigoIbge))
  const effectiveMunicipiosIndex = municipiosIndex ?? EMPTY_MUNICIPIOS_INDEX
  const enrichedTopCities = topCities
    .map(t => findMunicipioByCode(effectiveMunicipiosIndex, t.codigoIbge))
    .filter((c): c is Municipio => c !== undefined && !selectedCodes.has(c.codigoIbge))

  function addNiche(niche: string) {
    if (selectedNiches.includes(niche.toLowerCase())) return
    const current = queryValue.trim().replace(/,\s*$/, '')
    setValue('query', current ? `${current}, ${niche}` : niche, { shouldValidate: true })
  }

  useEffect(() => {
    return () => { if (stageTimerRef.current) clearInterval(stageTimerRef.current) }
  }, [])

  useEffect(() => {
    if (!org?.id || !user?.id) return
    supabase.from('lead_search_history')
      .select('query, location, max_results, searched_at')
      .eq('org_id', org.id)
      .eq('user_id', user.id)
      .order('searched_at', { ascending: false })
      .limit(8)
      .then(({ data }: { data: { query: string; location: string; max_results: number; searched_at: string }[] | null }) => {
        if (data) {
          setSearchHistory(data.map((r: { query: string; location: string; max_results: number; searched_at: string }) => ({
            query: r.query,
            location: r.location,
            maxResults: r.max_results,
            searchedAt: r.searched_at,
          })))
        }
        setHistoryLoaded(true)
      })
  }, [org?.id, user?.id])

  // Top cidades mais buscadas este mês — agregado anônimo (migration 609),
  // sem org_id: todo cliente vê o mesmo ranking, ninguém vê quem buscou o quê.
  useEffect(() => {
    supabase.rpc('get_top_cities_this_month', { p_limit: 10 })
      .then(({ data }: { data: { codigo_ibge: string }[] | null }) => {
        if (data) {
          setTopCities(data.map(r => ({ codigoIbge: r.codigo_ibge })))
        }
      })
  }, [])

  function startProgressAnimation() {
    setStage(0)
    setProgress(5)
    let currentStage = 0
    let currentProgress = 5
    stageTimerRef.current = setInterval(() => {
      currentProgress += Math.random() * 8 + 3
      if (currentProgress >= 90) currentProgress = 90
      setProgress(Math.round(currentProgress))
      if (currentProgress > 30 && currentStage === 0) { currentStage = 1; setStage(1) }
      else if (currentProgress > 65 && currentStage === 1) { currentStage = 2; setStage(2) }
    }, 600)
  }

  function stopProgressAnimation() {
    if (stageTimerRef.current) { clearInterval(stageTimerRef.current); stageTimerRef.current = null }
  }

  // Usuário decidiu não esperar — modal fecha, fetch continua, notificação chega via Header
  function continueInBackground() {
    backgroundedRef.current = true
    toast.info('Busca rodando em segundo plano.', {
      description: 'Você será notificado quando terminar.',
      duration: 5000,
    })
    onClose()
  }

  async function onSubmit(data: FormData) {
    backgroundedRef.current = false
    setLoading(true)
    setError(null)
    setResult(null)
    startProgressAnimation()

    try {
      const sessionResult = await supabase.auth.getSession()
      const session = sessionResult.data?.session
      if (!session) throw new Error('Sessão expirada. Faça login novamente.')

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
      if (!supabaseUrl) throw new Error('URL do Supabase não configurada')

      const res = await fetch(`${supabaseUrl}/functions/v1/collect-leads`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({
          query: data.query,
          location: data.location,
          maxResults: data.maxResults,
          ...(radiusMode ? { radius: radiusKm } : {}),
          ...(selectedCities.length > 0 ? { codigoIbge: selectedCities.map(c => c.codigoIbge) } : {}),
          // Pesos de distribuição por cidade (sliders) — só faz sentido com 2+
          // cidades efetivas; a ordem bate com a de `effectiveCities`, a mesma
          // que `buildLocationFieldValue` usa pra montar `location` (ver
          // useMemo acima), então o backend consegue casar peso↔cidade pela
          // posição (collect-leads/index.ts, isValidCityWeights).
          ...(effectiveCities.length > 1
            ? { cityWeights: effectiveCities.map(c => cityWeights[c.codigoIbge] ?? 0) }
            : {}),
        }),
      })

      let json: Record<string, unknown>
      const text = await res.text()
      try { json = JSON.parse(text) } catch {
        throw new Error(`Resposta inválida do servidor (${res.status}): ${text.slice(0, 200)}`)
      }

      if (!res.ok) throw new Error(String(json.error ?? json.message ?? `Erro ${res.status}`))

      // Invalida lista de leads sempre — funciona em foreground e background
      // (parent LeadsPage continua montado mesmo quando o modal fecha)
      onSuccess()

      if (backgroundedRef.current) {
        // Modal já fechado — notificação de conclusão chega via Header (Realtime)
        return
      }

      stopProgressAnimation()
      setProgress(100)
      setResult(json as unknown as Result)
      setLastSearch({ query: data.query, location: data.location })

      if (org?.id && user?.id) {
        const { error: upsertErr } = await supabase.from('lead_search_history').upsert(
          {
            org_id: org.id,
            user_id: user.id,
            query: data.query,
            location: data.location,
            max_results: data.maxResults,
            searched_at: new Date().toISOString(),
          },
          { onConflict: 'org_id,user_id,query,location' }
        )
        if (upsertErr) {
          // silently ignore history upsert failure — non-critical
        } else {
          const { data: hist } = await supabase.from('lead_search_history')
            .select('query, location, max_results, searched_at')
            .eq('org_id', org.id)
            .eq('user_id', user.id)
            .order('searched_at', { ascending: false })
            .limit(8)
          if (hist) {
            setSearchHistory(hist.map((r: { query: string; location: string; max_results: number; searched_at: string }) => ({
              query: r.query,
              location: r.location,
              maxResults: r.max_results,
              searchedAt: r.searched_at,
            })))
          }
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : JSON.stringify(err)
      if (backgroundedRef.current) {
        toast.error('Falha na busca de leads', { description: msg })
        return
      }
      stopProgressAnimation()
      setProgress(0)
      setError(msg)
    } finally {
      // Em background, o modal já desmontou — não chame setState
      if (!backgroundedRef.current) setLoading(false)
    }
  }

  function startNewSearch(query: string, location?: string) {
    setValue('query', query)
    // `location` é derivado de selectedCities+cityFreeText (ver useEffect de
    // sincronização) — não dá pra escrever direto nele sem ser sobrescrito.
    if (location !== undefined) {
      setSelectedCities([])
      setCityFreeText(location)
    }
    setResult(null)
    setError(null)
  }

  function applyHistoryEntry(entry: HistoryEntry) {
    setValue('query', entry.query, { shouldValidate: true })
    setSelectedCities([])
    setCityFreeText(entry.location)
    setValue('maxResults', remaining > 0 ? Math.min(entry.maxResults, remaining) : entry.maxResults)
    setCustomMode(!QUANTITY_PRESETS.includes(Math.min(entry.maxResults, remaining > 0 ? remaining : entry.maxResults)))
  }

  async function handleSchedule(data: FormData) {
    if (!scheduledAt) {
      toast.error('Selecione data e horário para o agendamento')
      return
    }
    if (new Date(scheduledAt).getTime() <= Date.now()) {
      toast.error('A data e horário precisam estar no futuro')
      return
    }
    setScheduling(true)
    try {
      const { error } = await supabase.from('scheduled_searches').insert({
        org_id: org!.id,
        query: data.query,
        location: data.location,
        max_results: data.maxResults,
        scheduled_at: new Date(scheduledAt).toISOString(),
      })
      if (error) throw error
      toast.success('Busca agendada!', {
        description: `Será executada em ${new Date(scheduledAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
      })
      onClose()
    } catch (err) {
      toast.error('Erro ao agendar', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setScheduling(false)
    }
  }

  function onFormSubmit(data: FormData) {
    return scheduleMode ? handleSchedule(data) : onSubmit(data)
  }

  const StageIcon = STAGES[stage].icon

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={loading ? undefined : onClose}
      />

      <div
        data-testid="lead-search-modal"
        className="relative flex w-[calc(100%-2rem)] max-w-[760px] max-h-[90dvh] rounded-3xl shadow-2xl overflow-hidden animate-scale-in"
      >

        {/* ── Left Panel ── */}
        <div
          className="hidden sm:flex w-56 flex-shrink-0 flex-col p-6"
          style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}
        >
          {/* Icon + title */}
          <div className="flex flex-col items-center gap-2 mb-8 pt-2">
            <div className="w-16 h-16 rounded-2xl bg-brand-cyan/15 flex items-center justify-center">
              <MagnifyingGlass size={30} className="text-brand-cyan" weight="bold" />
            </div>
            <p className="text-white font-bold text-sm text-center mt-1 leading-snug">
              Buscar leads
            </p>
            <p className="text-white/40 text-[11px] text-center">Google Maps Places API</p>
          </div>

          {/* Quota donut-style card */}
          <div className="rounded-2xl bg-white/5 border border-white/10 p-4 mb-6">
            <p className="text-[9px] font-black text-white/60 uppercase tracking-widest mb-3">
              Cota do plano
            </p>
            {/* Progress ring simulation via bar */}
            <div className="flex items-center gap-3 mb-2">
              <div className="flex-1">
                <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${usedPercent}%`,
                      background: usedPercent > 90
                        ? 'linear-gradient(90deg, #ef4444, #dc2626)'
                        : usedPercent > 70
                        ? 'linear-gradient(90deg, #f59e0b, #d97706)'
                        : 'linear-gradient(90deg, #008BFE, #09C0E0)',
                    }}
                  />
                </div>
              </div>
              <span className="text-[10px] font-bold text-white tabular-nums">{usedPercent}%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[10px] text-white/70">{leadsUsed.toLocaleString('pt-BR')} usados</span>
              <span className="text-[10px] text-white font-semibold">
                {remaining.toLocaleString('pt-BR')} livres
                {extraLeads > 0 && (
                  <span className="ml-1 text-brand-cyan">
                    ({extraLeads.toLocaleString('pt-BR')} extras)
                  </span>
                )}
              </span>
            </div>
            {/* Reset info */}
            <div className="mt-2 pt-2 border-t border-white/10">
              <div className="flex items-center gap-1.5">
                <ArrowCounterClockwise size={10} className="text-white/60" />
                <span className="text-[9px] text-white/70">
                  {daysUntilReset === null
                    ? 'Inicia na 1ª captura'
                    : daysUntilReset === 0
                    ? 'Renova no próximo uso'
                    : `Renova em ${daysUntilReset}d · ${cycleResetDate?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
                  }
                </span>
              </div>
            </div>
          </div>

          {/* Tips */}
          <div className="flex flex-col gap-3 flex-1">
            <p className="text-[9px] font-black text-white/60 uppercase tracking-widest">Dicas</p>
            {TIPS.map(({ icon: Icon, text }, i) => (
              <div key={i} className="flex items-start gap-2.5">
                <div className="w-5 h-5 rounded-lg bg-white/15 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <Icon size={11} className="text-white" />
                </div>
                <p className="text-[10px] text-white/85 leading-snug">{text}</p>
              </div>
            ))}
          </div>
        </div>

        {/* ── Right Panel ── */}
        <div className="flex-1 flex flex-col bg-card min-w-0">

          {/* Header */}
          <div className="flex items-center justify-between px-7 pt-6 pb-5 border-b flex-shrink-0">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div className="w-5 h-5 rounded-md bg-brand-cyan/10 flex items-center justify-center">
                  <MagnifyingGlass size={12} className="text-brand-cyan" weight="bold" />
                </div>
                <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                  Captura de leads
                </span>
              </div>
              <h3 className="text-lg font-bold">
                {loading ? 'Buscando...' : result ? 'Concluído!' : 'Buscar leads'}
              </h3>
            </div>
            {!loading && (
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X size={17} />
              </button>
            )}
          </div>

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto px-7 py-5">
            <form id="lead-search-form" onSubmit={handleSubmit(onFormSubmit)}>

              {/* ── Quota exceeded (bloqueia captura) ── */}
              {isOverLeadsLimit && !loading && !result && (
                <div className="p-5 bg-destructive/5 border-2 border-destructive/40 rounded-xl mb-4">
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-10 h-10 rounded-xl bg-destructive/10 flex items-center justify-center flex-shrink-0">
                      <Warning size={20} weight="fill" className="text-destructive" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-destructive text-sm">Limite de leads atingido</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Voce usou {leadsUsed.toLocaleString('pt-BR')} de {effectiveLeadsLimit.toLocaleString('pt-BR')} leads neste ciclo
                        {extraLeads > 0 && ` (incluindo ${extraLeads.toLocaleString('pt-BR')} extras)`}.
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-foreground mb-3">
                    Pra continuar capturando agora, voce pode <strong>comprar um pacote extra</strong> (resposta imediata)
                    {isBusinessPlan && <> ou <strong>falar com nosso time comercial</strong> pra um acordo de volume maior</>}
                    {' '}ou{' '}
                    {daysUntilReset !== null && daysUntilReset > 0
                      ? <>aguardar o reset do ciclo em <strong>{daysUntilReset} {daysUntilReset === 1 ? 'dia' : 'dias'}</strong>.</>
                      : <>aguardar a renovacao do seu ciclo.</>
                    }
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    <Link
                      to="/billing#topup"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold text-white transition-all hover:opacity-90 active:scale-[0.98]"
                      style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                    >
                      Comprar pacote extra →
                    </Link>
                    {isBusinessPlan && (
                      <a
                        href={`https://wa.me/${BUSINESS_CONTACT_WHATSAPP}?text=${encodeURIComponent('Olá! Meu limite de leads do plano Business foi atingido e preciso de um acordo de volume maior.')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border border-border bg-card hover:bg-muted/40 transition-colors"
                      >
                        Falar com especialista
                      </a>
                    )}
                    <Link
                      to="/billing"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border border-border bg-card hover:bg-muted/40 transition-colors"
                    >
                      Ver planos
                    </Link>
                  </div>
                </div>
              )}

              {/* ── Quota near (>=80% usado, mas ainda ha leads) ── */}
              {isNearLeadsLimit && !loading && !result && (
                <div className="flex items-center gap-3 p-3.5 bg-amber-500/8 border border-amber-500/30 rounded-xl text-sm mb-4">
                  <Warning size={16} weight="fill" className="text-amber-600 dark:text-amber-400 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-amber-700 dark:text-amber-400">
                      Você está em {usedPercent}% dos leads do ciclo
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Restam <strong>{remaining.toLocaleString('pt-BR')}</strong> leads.
                      {' '}
                      <Link to="/billing#topup" className="underline hover:text-brand-blue">Comprar pacote extra</Link>
                      {' '}antes de estourar.
                    </p>
                  </div>
                </div>
              )}

              {/* ── Loading ── */}
              {loading && (
                <div className="py-6 space-y-6">
                  <div className="flex flex-col items-center gap-5">
                    <div className="relative w-32 h-32 flex items-center justify-center">
                      <div className="absolute inset-0 rounded-full bg-brand-cyan/5 animate-glow-pulse" />
                      <div className="absolute inset-0 rounded-full border border-brand-cyan/20 animate-spin-slow" style={{ animationDuration: '8s' }} />
                      <div className="absolute inset-5 rounded-full border border-dashed border-brand-blue/25 animate-spin-reverse" style={{ animationDuration: '5s' }} />
                      <div className="absolute inset-0 flex items-center justify-center" style={{ animation: 'orbit-1 3s linear infinite' }}>
                        <div className="w-3 h-3 rounded-full bg-brand-cyan" style={{ boxShadow: '0 0 10px 3px rgba(9,192,224,0.8)' }} />
                      </div>
                      <div className="absolute inset-0 flex items-center justify-center" style={{ animation: 'orbit-2 3s linear infinite' }}>
                        <div className="w-2.5 h-2.5 rounded-full bg-brand-blue" style={{ boxShadow: '0 0 8px 2px rgba(0,139,254,0.7)' }} />
                      </div>
                      <div className="absolute inset-0 flex items-center justify-center" style={{ animation: 'orbit-3 3s linear infinite' }}>
                        <div className="w-2 h-2 rounded-full bg-brand-lime" style={{ boxShadow: '0 0 6px 2px rgba(188,227,79,0.7)' }} />
                      </div>
                      <div className="relative w-16 h-16 rounded-2xl bg-gradient-to-br from-brand-cyan/10 to-brand-blue/10 border border-brand-cyan/20 flex items-center justify-center">
                        <StageIcon size={28} className="text-brand-cyan" weight="fill" />
                      </div>
                    </div>
                    <div className="text-center space-y-1">
                      <p className="font-semibold text-sm">{STAGES[stage].label}...</p>
                      <p className="text-xs text-muted-foreground">Isso pode levar alguns segundos</p>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="relative h-2.5 bg-muted rounded-full overflow-hidden">
                      <div
                        className="absolute inset-y-0 left-0 rounded-full transition-all duration-700 ease-out"
                        style={{
                          width: `${progress}%`,
                          background: 'linear-gradient(90deg, #0A0A93, #008BFE, #09C0E0)',
                          boxShadow: '0 0 12px rgba(9, 192, 224, 0.6)',
                        }}
                      >
                        <div className="absolute inset-0 animate-shimmer" style={{ background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.4) 50%, transparent 100%)' }} />
                      </div>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-[10px] text-muted-foreground">Processando...</span>
                      <span className="text-xs font-mono font-semibold text-brand-cyan">{progress}%</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {STAGES.map((s, i) => {
                      const Icon = s.icon
                      const done = i < stage
                      const active = i === stage
                      return (
                        <div key={i} className={`relative flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border text-center transition-all duration-500 ${
                          done ? 'border-brand-cyan/30 bg-brand-cyan/5' :
                          active ? 'border-brand-blue/40 bg-brand-blue/5 shadow-sm' :
                          'border-border bg-muted/20 opacity-40'
                        }`}>
                          {done ? (
                            <CheckCircle size={16} weight="fill" className="text-brand-cyan" />
                          ) : active ? (
                            <div className="relative">
                              <Icon size={16} className="text-brand-blue" weight="fill" />
                              <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-blue opacity-75" />
                                <span className="relative inline-flex rounded-full h-2 w-2 bg-brand-blue" />
                              </span>
                            </div>
                          ) : (
                            <Icon size={16} className="text-muted-foreground" />
                          )}
                          <span className={`text-[10px] font-medium leading-tight ${
                            done ? 'text-brand-cyan' : active ? 'text-brand-blue' : 'text-muted-foreground'
                          }`}>{s.short}</span>
                        </div>
                      )
                    })}
                  </div>

                  {/* Continuar em segundo plano — libera o usuário pra fazer outras coisas */}
                  <button
                    type="button"
                    onClick={continueInBackground}
                    className="w-full mt-2 py-2.5 rounded-xl text-xs font-semibold border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                  >
                    Continuar em segundo plano
                  </button>
                  <p className="text-[10px] text-center text-muted-foreground/70">
                    A busca continua rodando e você será avisado quando terminar.
                  </p>
                </div>
              )}

              {/* ── Success / Duplicate Result ── */}
              {result && !loading && (() => {
                const total = result.inserted + result.skipped
                const dupRate = total > 0 ? result.skipped / total : 0
                const allDup = result.inserted === 0 && result.skipped > 0
                const highDup = !allDup && dupRate > 0.5
                const regionSuggestions = getRegionSuggestions(lastSearch?.location)
                const querySuggestions = lastSearch ? getQueryVariations(lastSearch.query) : []

                return (
                  <div className="py-4 space-y-5">
                    {/* Ícone + contadores */}
                    <div className="flex flex-col items-center gap-3 text-center">
                      <div className="relative">
                        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${
                          allDup ? 'bg-amber-100 dark:bg-amber-950/40' : 'bg-green-100 dark:bg-green-950/40'
                        }`}>
                          {allDup
                            ? <Copy size={32} className="text-amber-600" weight="fill" />
                            : <CheckCircle size={32} className="text-green-600" weight="fill" />
                          }
                        </div>
                        {!allDup && <div className="absolute inset-0 rounded-2xl animate-ping bg-green-500/10 [animation-duration:1s]" />}
                      </div>

                      {allDup ? (
                        <div>
                          <p className="text-lg font-bold">Todos já cadastrados</p>
                          <p className="text-sm text-muted-foreground mt-1 max-w-xs leading-relaxed">
                            Os <strong>{result.skipped}</strong> leads encontrados para <strong>"{lastSearch?.query}"</strong>
                            {lastSearch?.location ? ` em ${lastSearch.location}` : ''} já estão na sua base.
                          </p>
                        </div>
                      ) : (
                        <div>
                          <p className="text-3xl font-bold">{result.inserted}</p>
                          <p className="text-base font-semibold text-muted-foreground">leads adicionados</p>
                          {result.skipped > 0 && (
                            <p className="text-xs text-muted-foreground mt-1">
                              + {result.skipped} já existiam (também contam na cota)
                            </p>
                          )}
                        </div>
                      )}

                      <div className="flex flex-col items-center gap-2">
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-brand-cyan/8 border border-brand-cyan/20 rounded-full">
                          <Database size={12} className="text-brand-cyan" />
                          <span className="text-xs text-brand-cyan font-semibold">
                            {result.quota_remaining.toLocaleString('pt-BR')} leads restantes na cota
                          </span>
                        </div>
                        {result.auto_expanded && (
                          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-brand-blue/8 border border-brand-blue/20 rounded-full">
                            <ArrowRight size={11} className="text-brand-blue" />
                            <span className="text-xs text-brand-blue font-semibold">
                              Expandiu para {result.queries_tried} regiões automaticamente
                            </span>
                          </div>
                        )}
                      </div>

                      {result.google_api_degraded && (
                        <div className="flex items-start gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg max-w-xs text-left">
                          <Warning size={14} className="text-amber-600 shrink-0 mt-0.5" weight="fill" />
                          <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                            O Google Maps teve uma instabilidade durante esta busca — pode haver menos
                            resultados do que o esperado nesta região. Buscar de novo costuma resolver.
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Barra de dedup visual */}
                    {total > 0 && (
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] text-muted-foreground">
                          <span className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-green-500 inline-block" />
                            {result.inserted} novos
                          </span>
                          {result.skipped > 0 && (
                            <span className="flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />
                              {result.skipped} duplicados (contam na cota)
                            </span>
                          )}
                        </div>
                        <div className="h-2 bg-muted rounded-full overflow-hidden flex">
                          <div
                            className="h-full bg-green-500 rounded-l-full transition-all duration-700"
                            style={{ width: `${total > 0 ? (result.inserted / total) * 100 : 0}%` }}
                          />
                          {result.skipped > 0 && (
                            <div
                              className="h-full bg-amber-400 rounded-r-full"
                              style={{ width: `${(result.skipped / total) * 100}%` }}
                            />
                          )}
                        </div>
                      </div>
                    )}

                    {/* Sugestões de próximas buscas */}
                    {(allDup || highDup) && (
                      <div className="rounded-xl border bg-muted/30 p-4 space-y-3">
                        <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                          <ArrowRight size={12} className="text-brand-blue" />
                          Para encontrar mais leads, tente outras regiões:
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {regionSuggestions.slice(0, 6).map(region => (
                            <button
                              key={region}
                              type="button"
                              onClick={() => startNewSearch(lastSearch?.query ?? '', region)}
                              className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full bg-brand-blue/10 hover:bg-brand-blue/20 text-brand-blue border border-brand-blue/20 transition-all font-medium"
                            >
                              <MapPin size={9} />
                              {region}
                            </button>
                          ))}
                        </div>

                        {querySuggestions.length > 0 && (
                          <>
                            <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                              <ArrowRight size={12} className="text-brand-cyan" />
                              Ou busque termos relacionados:
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {querySuggestions.map(q => (
                                <button
                                  key={q}
                                  type="button"
                                  onClick={() => startNewSearch(q, lastSearch?.location)}
                                  className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full bg-brand-cyan/10 hover:bg-brand-cyan/20 text-brand-cyan border border-brand-cyan/20 transition-all font-medium"
                                >
                                  <Buildings size={9} />
                                  {q}
                                </button>
                              ))}
                            </div>
                          </>
                        )}

                        <p className="text-[10px] text-muted-foreground leading-relaxed">
                          💡 O Google Maps retorna até 60 lugares por busca. Variar a região é a forma mais eficiente de capturar mais leads do mesmo nicho.
                        </p>
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* ── Form ── */}
              {!loading && !result && (
                <div className="space-y-5">

                  {/* ── Histórico de buscas ── */}
                  {historyLoaded && (
                    <div className="rounded-xl border border-border/50 overflow-hidden">
                      {/* Cabeçalho fixo */}
                      <div className="flex items-center gap-1.5 px-3 py-2 bg-muted/40 border-b border-border/40">
                        <ClockCounterClockwise size={11} className="text-muted-foreground" weight="fill" />
                        <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                          Buscas recentes
                        </span>
                        {searchHistory.length > 0 && (
                          <span className="ml-auto text-[9px] text-muted-foreground/60">
                            {searchHistory.length} {searchHistory.length === 1 ? 'busca' : 'buscas'}
                          </span>
                        )}
                      </div>

                      {/* Corpo com scroll — mostra ~3 entradas, rola o restante */}
                      <div className="max-h-[156px] overflow-y-auto">
                        {searchHistory.length === 0 ? (
                          <div className="flex items-center gap-2.5 px-3 py-3.5 text-muted-foreground/60">
                            <ClockCounterClockwise size={14} weight="duotone" className="flex-shrink-0" />
                            <span className="text-[11px] leading-snug">
                              Suas buscas anteriores aparecem aqui — clique para reutilizar sem redigitar.
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col divide-y divide-border/30">
                            {searchHistory.map((h, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => applyHistoryEntry(h)}
                                className="flex items-center justify-between gap-3 w-full text-left px-3 py-2.5 hover:bg-brand-cyan/5 transition-colors group"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <MagnifyingGlass size={11} className="text-muted-foreground/50 group-hover:text-brand-cyan transition-colors flex-shrink-0" />
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-foreground truncate leading-tight group-hover:text-brand-cyan transition-colors">{h.query}</p>
                                    <p className="text-[10px] text-muted-foreground flex items-center gap-1 mt-0.5">
                                      <MapPin size={9} className="flex-shrink-0" />
                                      <span className="truncate">{h.location}</span>
                                      <span className="flex-shrink-0 text-muted-foreground/60">· {h.maxResults} leads</span>
                                    </p>
                                  </div>
                                </div>
                                <span className="text-[10px] text-muted-foreground/50 flex-shrink-0 ml-1 group-hover:text-muted-foreground transition-colors">
                                  {historyTimeAgo(h.searchedAt)}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* ── Top cidades mais buscadas (anônimo, agregado — sem dono/nicho) ── */}
                  {enrichedTopCities.length > 0 && (
                    <div className="rounded-xl border border-border/50 overflow-hidden">
                      <div className="flex items-center gap-1.5 px-3 py-2 bg-muted/40 border-b border-border/40">
                        <TrendUp size={11} className="text-muted-foreground" weight="fill" />
                        <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                          Top cidades mais buscadas este mês
                        </span>
                      </div>
                      <div className="max-h-[120px] overflow-y-auto">
                        <div className="flex flex-col divide-y divide-border/30">
                          {enrichedTopCities.map(city => (
                            <button
                              key={city.codigoIbge}
                              type="button"
                              onClick={() => addCityFromTopList(city)}
                              className="flex items-center justify-between gap-3 w-full text-left px-3 py-2 hover:bg-brand-cyan/5 transition-colors group"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <MapPin size={11} className="text-muted-foreground/50 group-hover:text-brand-cyan transition-colors flex-shrink-0" />
                                <span className="text-xs font-semibold text-foreground truncate group-hover:text-brand-cyan transition-colors">
                                  {city.nome} — {city.uf}
                                </span>
                              </div>
                              <span className="text-[10px] text-muted-foreground/50 flex-shrink-0 ml-1 group-hover:text-muted-foreground transition-colors">
                                adicionar
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Aviso de limites */}
                  <div className="flex items-start gap-2 p-2.5 rounded-xl bg-brand-blue/5 border border-brand-blue/15">
                    <Info size={13} className="text-brand-blue flex-shrink-0 mt-0.5" weight="fill" />
                    <p className="text-[11px] text-foreground/80 leading-snug">
                      <strong>Limite por busca:</strong> até <strong>10 nichos × 10 cidades</strong> e máximo de 30 consultas no Google Maps. Cada combinação vira uma busca separada — mais variações = mais tempo até concluir.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="query">
                      O que buscar <span className="text-destructive">*</span>
                    </Label>
                    <div className="relative">
                      <Buildings size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      <Input
                        id="query"
                        {...register('query')}
                        placeholder="Ex: Restaurante, Academia, Dentista..."
                        className="pl-10 h-11"
                        autoFocus
                        disabled={remaining <= 0}
                      />
                    </div>
                    {errors.query ? (
                      <p className="text-xs text-destructive flex items-center gap-1">
                        <Warning size={12} /> {errors.query.message}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        Separe por vírgula para buscar em vários nichos (até 10).
                      </p>
                    )}
                    <div className="pt-1">
                      <NicheSuggestions selected={selectedNiches} disabled={remaining <= 0} onPick={addNiche} />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="location">
                      Cidade / região <span className="text-destructive">*</span>
                    </Label>
                    <input type="hidden" {...register('location')} />
                    <CityAutocomplete
                      value={selectedCities}
                      onChange={setSelectedCities}
                      inputValue={cityFreeText}
                      onInputValueChange={setCityFreeText}
                      index={municipiosIndex ?? EMPTY_MUNICIPIOS_INDEX}
                      placeholder="Ex: São Paulo, Rio de Janeiro..."
                      disabled={remaining <= 0}
                    />
                    {errors.location ? (
                      <p className="text-xs text-destructive flex items-center gap-1">
                        <Warning size={12} /> {errors.location.message}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        Selecione na lista ou digite — até 10 cidades.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="maxResults">Buscar até</Label>
                      <span className="text-sm font-bold text-brand-cyan tabular-nums">{maxResults || 50} leads</span>
                    </div>

                    {/* Presets rápidos */}
                    <div className="grid grid-cols-6 gap-1.5">
                      {QUANTITY_PRESETS.map(n => {
                        const disabled = remaining <= 0 || n > remaining
                        const active = !customMode && maxResults === n
                        return (
                          <button
                            key={n}
                            type="button"
                            disabled={disabled}
                            onClick={() => { setCustomMode(false); setValue('maxResults', n) }}
                            className={`px-1 py-2 rounded-lg text-sm font-bold border-2 transition-all disabled:opacity-30 disabled:cursor-not-allowed ${
                              active
                                ? 'border-brand-cyan bg-brand-cyan/10 text-brand-cyan'
                                : 'border-border text-muted-foreground hover:border-muted-foreground/30'
                            }`}
                          >
                            {n}
                          </button>
                        )
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={remaining <= 0}
                      onClick={() => setCustomMode(true)}
                      className={`w-full px-3 py-2 rounded-lg text-xs font-bold border-2 transition-all disabled:opacity-30 disabled:cursor-not-allowed ${
                        customMode
                          ? 'border-brand-cyan bg-brand-cyan/10 text-brand-cyan'
                          : 'border-border text-muted-foreground hover:border-muted-foreground/30'
                      }`}
                    >
                      Personalizado
                    </button>

                    {/* Slider personalizado — visível apenas no modo "Personalizado" */}
                    {customMode && (
                      <div className="space-y-1 pt-1.5">
                        <input
                          type="range"
                          min={1}
                          max={Math.min(500, Math.max(1, remaining))}
                          value={maxResults || 50}
                          onChange={e => setValue('maxResults', Number(e.target.value))}
                          className="w-full accent-brand-cyan h-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={remaining <= 0}
                        />
                        <div className="flex justify-between text-[10px] text-muted-foreground">
                          <span>1 lead</span>
                          <span>máx. {Math.min(500, Math.max(1, remaining))} leads</span>
                        </div>
                      </div>
                    )}

                    {/* Aviso de expectativa: numa busca estreita (1 nicho + 1 cidade) o Google
                        entrega ~50-60 no máximo. Para volume, orienta a busca ampla. */}
                    {showVolumeHint && (
                      <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] leading-snug text-amber-800">
                        <Info size={14} weight="fill" className="flex-shrink-0 mt-0.5 text-amber-500" />
                        <span>
                          Numa busca de <strong>1 nicho + 1 cidade</strong>, o Google costuma
                          entregar até <strong>~50-60 leads</strong> — buscamos o máximo disponível.
                          Para chegar a {maxResults}, busque <strong>vários nichos ou cidades</strong> de
                          uma vez (separados por vírgula).
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Agendar para mais tarde */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setScheduleMode(v => !v)}
                      className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue hover:text-brand-navy transition-colors"
                      disabled={remaining <= 0}
                    >
                      <ClockCounterClockwise size={13} weight="fill" />
                      {scheduleMode ? 'Buscar agora em vez disso' : 'Agendar para rodar depois'}
                    </button>
                    {scheduleMode && (
                      <div className="space-y-1.5 p-3 rounded-xl border bg-brand-blue/5">
                        <Label className="text-xs">Data e horário do agendamento *</Label>
                        <CustomCalendar
                          withTime
                          value={scheduledAt}
                          onChange={setScheduledAt}
                          placeholder="Selecionar data e horário"
                          minDate={new Date()}
                        />
                        <p className="text-[10px] text-muted-foreground leading-relaxed">
                          A busca roda automaticamente na data marcada — você é notificado quando termina. Pode fechar a plataforma à vontade.
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Expansão automática × Escolher raio */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={toggleRadiusMode}
                      className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue hover:text-brand-navy transition-colors"
                      disabled={remaining <= 0 || (!radiusMode && selectedCities.length === 0)}
                      title={!radiusMode && selectedCities.length === 0 ? 'Selecione uma cidade na lista pra usar o raio visual' : undefined}
                    >
                      <RadiusIcon size={13} weight="fill" />
                      {radiusMode ? 'Usar expansão automática em vez disso' : 'Escolher raio de expansão no mapa'}
                    </button>
                    {radiusMode && (
                      <div className="p-3 rounded-xl border bg-brand-blue/5">
                        <Suspense fallback={<div className="h-64 rounded-xl border bg-muted/30 animate-pulse" />}>
                          <RadiusMap
                            cities={selectedCities}
                            radiusKm={radiusKm}
                            onRadiusChange={setRadiusKm}
                            index={municipiosIndex ?? EMPTY_MUNICIPIOS_INDEX}
                            onNearbyCitiesChange={setNearbyCities}
                          />
                        </Suspense>
                        <p className="text-[10px] text-muted-foreground leading-relaxed mt-2">
                          Busca nas cidades selecionadas + todas dentro do raio escolhido (até 10 cidades no total).
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Distribuição de leads por cidade — só faz sentido com 2+ cidades
                      efetivas (seleção manual ou expansão por raio). Achado 3 da
                      revisão final (2026-10-17): busca AGENDADA não persiste
                      cityWeights (scheduled_searches não tem essa coluna, sem
                      migration neste fix) e o cron que a executa roda collect-leads
                      sem o campo -- os sliders ficariam enganosos (o usuário ajusta,
                      mas o ajuste é descartado em silêncio), então ficam ocultos e
                      viram um aviso explicando o porquê. */}
                  {effectiveCities.length > 1 && !scheduleMode && (
                    <CityWeightSliders
                      cities={effectiveCities}
                      weights={cityWeights}
                      onWeightsChange={setCityWeights}
                      onReset={() => setCityWeights(equalWeights(effectiveCities.map(c => c.codigoIbge)))}
                      maxResults={maxResults || 50}
                    />
                  )}
                  {effectiveCities.length > 1 && scheduleMode && (
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      Buscas agendadas distribuem os leads igualmente entre as cidades (a distribuição personalizada só vale para buscas imediatas).
                    </p>
                  )}
                </div>
              )}

              {/* Aviso de busca repetida: já buscou este nicho+cidade antes */}
              {!loading && !result && showRepeatWarning && repeatSearch && (
                <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[12px] leading-snug mt-4">
                  <Warning size={16} weight="fill" className="mt-0.5 flex-shrink-0 text-amber-500" />
                  <div>
                    <p className="font-semibold">Você já buscou isso {historyTimeAgo(repeatSearch.searchedAt)} atrás.</p>
                    <p className="mt-0.5 opacity-90">
                      O Google costuma devolver os mesmos negócios — que você provavelmente já tem.
                      Re-buscar <strong>consome cota</strong> e tende a trazer poucos (ou nenhum) leads novos.
                      Para achar diferentes, mude o nicho ou a cidade.
                    </p>
                  </div>
                </div>
              )}

              {/* Error */}
              {error && (
                <div className="flex items-start gap-3 p-4 bg-destructive/10 border border-destructive/20 text-destructive rounded-xl text-sm mt-4">
                  <Warning size={18} weight="fill" className="mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="font-semibold">Erro ao buscar leads</p>
                    <p className="text-xs mt-0.5 opacity-90 font-mono break-all">{error}</p>
                  </div>
                </div>
              )}
            </form>
          </div>

          {/* Footer */}
          <div className="px-7 py-5 border-t flex-shrink-0 flex gap-3">
            {!loading && (
              <Button
                type="button"
                variant="outline"
                onClick={result ? () => { setResult(null); setError(null) } : onClose}
                className="flex-1 h-11 rounded-xl"
              >
                {result ? (
                  <><ArrowCounterClockwise size={16} /> Nova busca</>
                ) : 'Cancelar'}
              </Button>
            )}
            {!loading && !result && remaining > 0 && (
              <Button
                type="submit"
                form="lead-search-form"
                disabled={scheduling}
                className="flex-1 h-11 rounded-xl btn-shimmer"
              >
                {scheduleMode
                  ? <><ClockCounterClockwise size={16} weight="bold" /> {scheduling ? 'Agendando...' : 'Agendar busca'}</>
                  : <><MagnifyingGlass size={16} weight="bold" /> Buscar leads</>
                }
              </Button>
            )}
            {result && (
              <Button
                type="button"
                onClick={() => { onSuccess(); onClose() }}
                className="flex-1 h-11 rounded-xl btn-shimmer"
              >
                <CheckCircle size={16} />
                Concluir
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  , document.body)
}
