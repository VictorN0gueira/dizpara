import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { resolvePhotoUrl } from '../_shared/place-photo.ts'
import { logError } from '../_shared/log-error.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
import { leadWebsiteOrNull } from '../_shared/lead-website.ts'
import { embedTexts } from '../_shared/embeddings.ts'
import { enqueueAndWait } from '../_shared/google-api-queue-client.ts'
import { parseCommaList, sanitizeCodigoIbgeList, isValidCityWeights, allocateCityTargets, buildEntryWeights, computeExcludedCityTexts, suffixSums, computeWeightedSlot } from './query-expansion.ts'
import {
  CACHE_TTL_DAYS,
  TRIGRAM_QUERY_THRESHOLD,
  TRIGRAM_LOCATION_THRESHOLD,
  EMBEDDING_SIMILARITY_THRESHOLD,
  PLACES_TEXT_SEARCH_COST_USD,
  isEmbeddingMatchAcceptable,
  type MatchType,
} from '../_shared/places-cache-matching.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') ?? ''

const MAX_BODY_BYTES = 10_240

class PayloadTooLargeError extends Error {}

// Achado da revisão de segurança (2026-09-04): o guard antigo confiava no
// header Content-Length, que fica ausente/zerado com Transfer-Encoding:
// chunked — bypassável por qualquer chamador. Lê o corpo em stream,
// contando bytes de verdade e abortando assim que ultrapassa o teto, sem
// nunca materializar mais que MAX_BODY_BYTES na memória.
async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new PayloadTooLargeError('payload excede o limite')
    }
    chunks.push(value)
  }
  const buf = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    buf.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(buf)
}

interface PlaceBasic {
  place_id: string
  name: string
  formatted_address?: string
  rating?: number
  user_ratings_total?: number
  business_status?: string
  types?: string[]
  photo_reference?: string
  searchQuery?: string  // termo da busca que encontrou este lead (ex: "Agência de Marketing")
}
interface PlaceFull extends PlaceBasic {
  formatted_phone_number?: string
  international_phone_number?: string
  website?: string
  photo_url?: string | null
  city?: string | null
  state?: string | null
}
interface AddressComponent {
  long_name: string
  short_name: string
  types: string[]
}
interface CollectRequest {
  query: string
  location?: string
  // Raio em km escolhido no mapa visual da Fase 4 (src/shared/ui/radius-map.tsx)
  // — informativo/reservado pra uso futuro (analytics, logs). O frontend já
  // resolve a lista de cidades dentro do raio via Haversine e manda cada uma
  // como entrada separada em `location`; isso já cai no modo multi-cidade
  // abaixo (cities.length > 1), que não roda buildExpansionPool — nenhuma
  // lógica de busca aqui precisa LER este campo pra o raio funcionar.
  radius?: number
  // Códigos IBGE das cidades realmente escolhidas na autocomplete (não do
  // texto livre) -- alimenta o contador anônimo de popularidade (migration
  // 609). Nunca usado pra lógica de busca, só analytics agregado.
  codigoIbge?: string[]
  // Pesos (%) de distribuicao por cidade -- mesma ordem das primeiras N
  // posicoes de `cities` (N = cityWeights.length), definidos pelos sliders
  // do LeadSearchModal. Ausente/invalido = divisao igual (comportamento
  // atual). Ver docs/superpowers/specs/2026-10-16-distribuicao-leads-por-cidade-design.md.
  cityWeights?: number[]
  maxResults?: number
  // Quando presente (chamada interna do Radar de Oportunidades): os leads
  // inseridos entram em triagem (radar_status='pendente') e NÃO disparam
  // lead_created — as automações só rodam quando o cliente aceitar na Caixa.
  // Ausente (busca manual / scheduled-searches): comportamento idêntico ao de sempre.
  radar_monitor_id?: string
}
interface QueryEntry {
  searchQ: string
  queryText: string
  locText: string | undefined
}

// ── Utilities ─────────────────────────────────────────────────────────────────

async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

// resolvePhotoUrl extraída pra _shared/place-photo.ts na Fase 14 da auditoria
// (achado 14.3) — resolve-lead-photos precisa da mesma lógica pra baixar a
// foto sob demanda, no accept, não na varredura.

// Extrai cidade/estado dos address_components do Place Details.
// Fallback: faz parse do formatted_address (ex: "...Recife - PE, 52050-500, Brasil").
function extractCityState(
  components: AddressComponent[] | undefined,
  formattedAddress: string | undefined,
): { city: string | null; state: string | null } {
  let city: string | null = null
  let state: string | null = null

  if (components?.length) {
    const stateComp = components.find(c => c.types.includes('administrative_area_level_1'))
    const cityComp = components.find(c => c.types.includes('administrative_area_level_2'))
      ?? components.find(c => c.types.includes('locality'))
    state = stateComp?.short_name ?? null
    city = cityComp?.long_name ?? null
  }

  // Fallback por regex no endereço formatado — UF é 2 letras maiúsculas antes do CEP
  if ((!state || !city) && formattedAddress) {
    const ufMatch = formattedAddress.match(/[\s,-]([A-Z]{2})[\s,]+\d{5}-?\d{3}/)
    if (ufMatch) {
      if (!state) state = ufMatch[1]
      if (!city) {
        const beforeUf = formattedAddress.slice(0, ufMatch.index)
        const parts = beforeUf.split(/\s*[,-]\s*/).map(s => s.trim()).filter(Boolean)
        city = parts[parts.length - 1] ?? null
      }
    }
  }

  return { city, state }
}

// ── Google Maps API helpers ───────────────────────────────────────────────────

// Fase 14 da auditoria (achado 14.A): migração da Text Search + Place
// Details LEGADAS pra Places API (New) — o fieldMask abaixo traz telefone,
// site, nota/avaliações e endereço detalhado JUNTO com a busca, eliminando
// a chamada de Details por lead que era o maior driver de custo (crescia
// ~10x mais rápido que o nº de buscas, por ser "por lead" e não "por
// busca"). Confirmado por chamada de teste real em 2026-08-01 (ver
// docs/runbooks/google-places-api.md): o SKU cobrado é Text Search Enterprise
// + Atmosphere (rating/userRatingCount entram nesse tier), mas substitui
// integralmente a Details API separada — menos chamadas totais no fim.
//
// Nova API do Places devolve addressComponents com longText/shortText (New)
// em vez de long_name/short_name (legado) — mapAddressComponentsNew() faz a
// ponte pra extractCityState() continuar funcionando sem mudança.
interface AddressComponentNew {
  longText?: string
  shortText?: string
  types?: string[]
}
function mapAddressComponentsNew(components: AddressComponentNew[] | undefined): AddressComponent[] {
  return (components ?? []).map(c => ({
    long_name: c.longText ?? '',
    short_name: c.shortText ?? '',
    types: c.types ?? [],
  }))
}

interface PlaceNew {
  id: string
  displayName?: { text?: string }
  formattedAddress?: string
  addressComponents?: AddressComponentNew[]
  nationalPhoneNumber?: string
  internationalPhoneNumber?: string
  websiteUri?: string
  rating?: number
  userRatingCount?: number
  types?: string[]
  businessStatus?: string
  photos?: { name: string }[]
}

// Fase 1 da fila de resiliência multi-tenant (2026-09-02): textSearch() não
// fala mais com o Google direto — enfileira o pedido e espera o trabalhador
// (process-google-api-queue) processar, que já ritma e retenta. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.
async function textSearch(
  searchQuery: string,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<{ places: PlaceFull[]; hadPersistentError: boolean }> {
  const places: PlaceFull[] = []
  let pageToken: string | undefined
  let hadPersistentError = false

  for (let page = 0; page < 3; page++) {
    const { ok, result, error } = await enqueueAndWait<{ places?: PlaceNew[]; nextPageToken?: string }>(
      'search_text',
      { searchQuery, pageToken },
      orgId,
      svcClient,
    )

    if (!ok || !result) {
      console.warn('[collect-leads] search_text falhou na fila:', error)
      hadPersistentError = true
      break
    }

    for (const p of result.places ?? []) {
      const { city, state } = extractCityState(mapAddressComponentsNew(p.addressComponents), p.formattedAddress)
      // "BUSINESS_STATUS_UNSPECIFIED" é o default do Google quando não sabe — trata
      // como ausente (undefined), não como um status confirmado, mesma semântica que
      // o resto do código já espera de "business_status" opcional.
      const businessStatus = p.businessStatus && p.businessStatus !== 'BUSINESS_STATUS_UNSPECIFIED'
        ? p.businessStatus
        : undefined
      places.push({
        place_id: p.id,
        name: p.displayName?.text ?? '',
        formatted_address: p.formattedAddress,
        rating: p.rating,
        user_ratings_total: p.userRatingCount,
        business_status: businessStatus,
        types: p.types,
        photo_reference: p.photos?.[0]?.name,
        formatted_phone_number: p.nationalPhoneNumber,
        international_phone_number: p.internationalPhoneNumber,
        website: p.websiteUri,
        city, state,
      })
    }

    pageToken = result.nextPageToken
    if (!pageToken) break
  }
  return { places, hadPersistentError }
}

const RESOLVE_PHOTO_BATCH = 25

// Fase 14 da auditoria (achado 14.A): a antiga fetchDetails() fazia 1
// chamada de Place Details POR LEAD só pra pegar telefone/site/foto — a
// Places API (New) já devolve tudo isso dentro da própria Text Search
// (textSearch() acima). Só resta resolver a URL da FOTO de verdade (baixar
// bytes + subir pro Storage), e isso continua condicional a deferPhoto
// (achado 14.3: sob demanda, só no accept em modo Radar).
async function resolvePhotosForPlaces(
  places: PlaceFull[],
  mapsKey: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  deferPhoto: boolean,
): Promise<PlaceFull[]> {
  if (deferPhoto) return places // photo_reference já está setado por textSearch(); nada a baixar agora

  const all: PlaceFull[] = []
  for (let i = 0; i < places.length; i += RESOLVE_PHOTO_BATCH) {
    const chunk = places.slice(i, i + RESOLVE_PHOTO_BATCH)
    const results = await Promise.allSettled(
      chunk.map(async (p) => {
        const resolvedPhoto = p.photo_reference
          ? await resolvePhotoUrl(p.photo_reference, mapsKey, svcClient, orgId, Deno.env.get('SUPABASE_PUBLIC_URL') ?? SUPABASE_URL_ENV)
          : null
        return { ...p, photo_url: resolvedPhoto } as PlaceFull
      }),
    )
    all.push(...results
      .filter((r): r is PromiseFulfilledResult<PlaceFull> => r.status === 'fulfilled')
      .map(r => r.value))
  }
  return all
}

// Geocoding: resolve city → state name (used for smart expansion)
interface GeoInfo {
  city: string
  state: string        // e.g. "Pernambuco"
  stateShort: string   // e.g. "PE"
  isLargeCity: boolean // São Paulo, Rio, etc. → enable zone expansion
}

const LARGE_CITIES = new Set([
  'são paulo', 'rio de janeiro', 'belo horizonte', 'brasília', 'brasilia',
  'salvador', 'fortaleza', 'manaus', 'curitiba', 'recife', 'porto alegre',
  'belém', 'belem', 'goiânia', 'goiania', 'guarulhos', 'campinas',
  'são luís', 'sao luis', 'maceió', 'maceio', 'natal', 'teresina',
])

// Fase 14 da auditoria (achado 14.4): geocoding é cacheado GLOBALMENTE e sem
// TTL — o mapeamento cidade↔estado do Brasil não muda, então não há motivo
// pra pagar a mesma chamada de Geocoding de novo pra "Recife PE" só porque
// já pagamos essa exata string há 6 meses.
async function geocodeLocation(
  location: string,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<GeoInfo | null> {
  const locationKey = location.toLowerCase().trim()

  const { data: cached } = await svcClient
    .from('geocode_cache')
    .select('city, state, state_short, is_large_city')
    .eq('location_key', locationKey)
    .maybeSingle()

  if (cached) {
    return { city: cached.city, state: cached.state, stateShort: cached.state_short, isLargeCity: cached.is_large_city }
  }

  const { ok, result } = await enqueueAndWait<{
    status: string
    results?: Array<{ address_components: Array<{ long_name: string; short_name: string; types: string[] }> }>
  }>('geocode', { location }, orgId, svcClient)

  if (!ok || !result || result.status !== 'OK' || !result.results?.length) return null

  try {
    const comps = result.results[0].address_components
    const cityComp = comps.find(c => c.types.includes('locality') || c.types.includes('administrative_area_level_2'))
    const stateComp = comps.find(c => c.types.includes('administrative_area_level_1'))

    const city = cityComp?.long_name ?? location
    const state = stateComp?.long_name ?? ''
    const stateShort = stateComp?.short_name ?? ''
    // Detecta capital pela cidade GEOCODIFICADA (city), não pela string crua: o usuário
    // digita "Recife PE", "Recife - PE" etc., que não casariam com "recife" no set.
    // O geocode normaliza para a locality ("Recife"), garantindo a expansão por zonas.
    const isLargeCity = LARGE_CITIES.has(city.toLowerCase().trim()) ||
                        LARGE_CITIES.has(location.toLowerCase().trim())

    const geo: GeoInfo = { city, state, stateShort, isLargeCity }
    const { error: cacheWriteErr } = await svcClient.from('geocode_cache').upsert(
      { location_key: locationKey, city, state, state_short: stateShort, is_large_city: isLargeCity },
      { onConflict: 'location_key' },
    )
    if (cacheWriteErr) console.warn('[collect-leads] geocode cache write error:', cacheWriteErr.message)

    return geo
  } catch {
    return null
  }
}

// ── Cache layer ───────────────────────────────────────────────────────────────

type PlaceLookupResult =
  | { places: PlaceFull[]; fromCache: true; apiCalled: false; apiError: false }
  | { places: PlaceFull[]; fromCache: false; apiCalled: true; apiError: boolean }

// Grava 1 linha por busca (hit ou miss, em qualquer camada) em
// places_api_usage_log, pra alimentar admin_places_api_usage() no painel
// /admin/sistema. NUNCA deve impedir a busca de completar — qualquer falha
// aqui é só um warning no console, a resposta ao usuário segue normal.
async function logPlacesApiUsage(
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  queryText: string,
  locationText: string | undefined,
  matchType: MatchType,
  similarityScore: number | null,
  radarMonitorId: string | null,
): Promise<void> {
  try {
    const { error } = await svcClient.from('places_api_usage_log').insert({
      org_id: orgId,
      query_text: queryText,
      location_text: locationText ?? null,
      match_type: matchType,
      similarity_score: similarityScore,
      cost_usd: PLACES_TEXT_SEARCH_COST_USD,
      radar_monitor_id: radarMonitorId,
    })
    if (error) console.warn('[collect-leads] usage log write error:', error.message)
  } catch (e) {
    console.warn('[collect-leads] usage log write exception:', e instanceof Error ? e.message : String(e))
  }
}

async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  radarMonitorId: string | null,
): Promise<PlaceLookupResult> {
  const hash = await sha256hex(`${queryText.toLowerCase().trim()}|${(locationText ?? '').toLowerCase().trim()}`)
  // Capturado no estágio 3 (se calculado com sucesso) e reaproveitado no
  // estágio 4 pra NUNCA chamar a OpenAI duas vezes pro mesmo queryText —
  // ver achado de code review do Plano 3 (custo duplicado de embedding).
  let queryEmbedding: number[] | null = null

  // Fase 14 da auditoria (achado 14.2, decisão do usuário): cache GLOBAL
  // entre orgs — o resultado da Text Search é dado público do Google, então
  // duas orgs buscando a mesma query+localização compartilham o cache em vez
  // de cada uma pagar a própria chamada. Migration 398 trocou o UNIQUE de
  // (org_id, query_hash) pra (query_hash) e travou a tabela pra
  // service_role-only — sem filtro de org_id aqui de propósito.
  //
  // 1/4 — Match exato.
  const { data: cached, error: cacheReadErr } = await svcClient
    .from('lead_search_cache')
    .select('place_data, searched_at')
    .eq('query_hash', hash)
    .maybeSingle()

  if (cacheReadErr) console.warn('[collect-leads] cache read error:', cacheReadErr.message)

  if (cached?.place_data?.length > 0) {
    const ageDays = (Date.now() - new Date(cached.searched_at).getTime()) / 86_400_000
    if (ageDays < CACHE_TTL_DAYS) {
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'exact', null, radarMonitorId)
      return { places: cached.place_data as PlaceFull[], fromCache: true, apiCalled: false, apiError: false }
    }
  }

  // 2/4 — Match por trigram (texto parecido: erro de digitação, plural,
  // "Recife" vs "Recife, PE"). Roda inteiramente no banco, grátis. Qualquer
  // falha aqui é tratada como miss — nunca impede a busca de completar.
  try {
    const { data: trgmMatch, error: trgmErr } = await svcClient.rpc('find_similar_search_cache', {
      p_query_text: queryText,
      p_location_text: locationText ?? '',
      p_query_threshold: TRIGRAM_QUERY_THRESHOLD,
      p_location_threshold: TRIGRAM_LOCATION_THRESHOLD,
      p_ttl_days: CACHE_TTL_DAYS,
    })
    if (trgmErr) throw trgmErr
    const trgmRow = Array.isArray(trgmMatch) ? trgmMatch[0] : trgmMatch
    if (trgmRow?.place_data?.length > 0) {
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'trigram', trgmRow.similarity_score, radarMonitorId)
      return { places: trgmRow.place_data as PlaceFull[], fromCache: true, apiCalled: false, apiError: false }
    }
  } catch (e) {
    await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'trigram-match' } })
  }

  // 3/4 — Match semântico (sinônimo de nicho, ex: "dentista" ~ "clínica
  // odontológica") via embedding OpenAI + pgvector. Só aceita acima de um
  // limiar alto (EMBEDDING_SIMILARITY_THRESHOLD) — nunca arrisca entregar
  // nicho errado silenciosamente. Qualquer falha (chave ausente, rede,
  // rate limit do provider) é tratada como miss.
  if (OPENAI_API_KEY) {
    try {
      const { embeddings: [embedding], promptTokens } = await embedTexts('openai', OPENAI_API_KEY, [queryText])
      await logAiUsage(svcClient, {
        orgId,
        usageSite: 'places_cache_embedding',
        provider: 'openai',
        model: 'text-embedding-3-small',
        inputTokens: promptTokens,
      })
      queryEmbedding = embedding
      const { data: semMatch, error: semErr } = await svcClient.rpc('find_semantic_search_cache', {
        p_embedding: embedding,
        p_location_text: locationText ?? '',
        p_similarity_threshold: EMBEDDING_SIMILARITY_THRESHOLD,
        p_location_threshold: TRIGRAM_LOCATION_THRESHOLD,
        p_ttl_days: CACHE_TTL_DAYS,
      })
      if (semErr) throw semErr
      const semRow = Array.isArray(semMatch) ? semMatch[0] : semMatch
      if (semRow?.place_data?.length > 0 && isEmbeddingMatchAcceptable(semRow.similarity_score)) {
        await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'embedding', semRow.similarity_score, radarMonitorId)
        return { places: semRow.place_data as PlaceFull[], fromCache: true, apiCalled: false, apiError: false }
      }
    } catch (e) {
      await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'embedding-match' } })
    }
  }

  // 4/4 — Chamada real. A fila (process-google-api-queue) já tenta de novo
  // internamente antes de desistir — hadPersistentError só é true se ela
  // esgotar as tentativas.
  const { places, hadPersistentError } = await textSearch(searchQuery, orgId, svcClient)

  if (places.length > 0) {
    // Fase 14 da auditoria (achado 14.A): guarda o objeto JÁ COMPLETO (a
    // Places API New devolve telefone/site/foto/endereço numa chamada só —
    // ver textSearch()). Antes só guardava um subconjunto (nome/endereço/
    // rating/tipos) porque telefone/site vinham de uma chamada de Details
    // SEPARADA, feita depois, por lead — cachear tudo aqui garante que um
    // HIT de cache também tenha telefone/site/foto, sem precisar de nenhuma
    // segunda chamada.
    const placeData: PlaceFull[] = places.map(p => ({
      place_id: p.place_id, name: p.name,
      formatted_address: p.formatted_address, rating: p.rating, types: p.types,
      user_ratings_total: p.user_ratings_total, business_status: p.business_status,
      formatted_phone_number: p.formatted_phone_number,
      international_phone_number: p.international_phone_number,
      website: p.website, photo_reference: p.photo_reference,
      city: p.city, state: p.state,
    }))

    // Calcula o embedding do nicho pra alimentar matches semânticos
    // futuros (inclusive de outras orgs). Falha aqui não impede o cache
    // exato de ser salvo — só fica sem embedding (próxima busca com texto
    // diferente não vai achar via camada 3, mas o hash exato continua
    // funcionando normalmente).
    let embeddingVector: number[] | null = queryEmbedding
    if (embeddingVector === null && OPENAI_API_KEY) {
      // Só recalcula se o estágio 3 não chegou a rodar (OPENAI_API_KEY ausente
      // naquele momento — impossível já que é a mesma constante — ou a própria
      // chamada de embedding lá falhou/lançou antes de atribuir). Evita pagar
      // a mesma chamada de embedding duas vezes por busca.
      try {
        const { embeddings: [emb], promptTokens } = await embedTexts('openai', OPENAI_API_KEY, [queryText])
        await logAiUsage(svcClient, {
          orgId,
          usageSite: 'places_cache_embedding',
          provider: 'openai',
          model: 'text-embedding-3-small',
          inputTokens: promptTokens,
        })
        embeddingVector = emb
      } catch (e) {
        await logError(svcClient, { functionName: 'collect-leads', error: e, orgId, context: { stage: 'embedding-store' } })
      }
    }

    const { error: cacheWriteErr } = await svcClient.from('lead_search_cache').upsert(
      {
        org_id: orgId, query_hash: hash, query_text: queryText, location_text: locationText ?? null,
        place_data: placeData, searched_at: new Date().toISOString(), niche_embedding: embeddingVector,
      },
      { onConflict: 'query_hash' },
    )
    if (cacheWriteErr) console.warn('[collect-leads] cache write error:', cacheWriteErr.message)
  }

  await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'miss', null, radarMonitorId)
  return { places, fromCache: false, apiCalled: true, apiError: hadPersistentError }
}

// UF → nome do estado, para o fallback estadual funcionar mesmo sem geocode.
const UF_TO_STATE: Record<string, string> = {
  ac: 'Acre', al: 'Alagoas', ap: 'Amapá', am: 'Amazonas', ba: 'Bahia', ce: 'Ceará',
  df: 'Distrito Federal', es: 'Espírito Santo', go: 'Goiás', ma: 'Maranhão', mt: 'Mato Grosso',
  ms: 'Mato Grosso do Sul', mg: 'Minas Gerais', pa: 'Pará', pb: 'Paraíba', pr: 'Paraná',
  pe: 'Pernambuco', pi: 'Piauí', rj: 'Rio de Janeiro', rn: 'Rio Grande do Norte',
  rs: 'Rio Grande do Sul', ro: 'Rondônia', rr: 'Roraima', sc: 'Santa Catarina',
  sp: 'São Paulo', se: 'Sergipe', to: 'Tocantins',
}
const UF_SUFFIX_RE = /\s*[-/,]?\s*\b(ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)\b\.?\s*$/i

// Remove o sufixo de UF do nome da cidade: "Recife PE" → "Recife", "Vitória - PE" → "Vitória".
// Crucial: a detecção de capital e as zonas NÃO podem depender do geocode (que pode falhar/
// não estar habilitado). Derivamos a cidade-base e a UF direto da string digitada.
function stripUF(location: string): string {
  return location.replace(UF_SUFFIX_RE, '').trim() || location
}
function ufOf(location: string): string | null {
  const m = location.match(UF_SUFFIX_RE)
  return m ? UF_TO_STATE[m[1].toLowerCase()] ?? null : null
}

// Variações/sinônimos do nicho. Uma mesma busca ("agências de marketing") satura em
// ~50-60 no Google; termos relacionados revelam negócios DIFERENTES e quebram esse teto.
// Cobre os nichos mais comuns; nichos fora da lista usam só a expansão geográfica.
// Sempre remove o próprio termo digitado (não re-buscar o mesmo).
function getNicheVariations(query: string): string[] {
  const q = query.toLowerCase()
  const has = (...ks: string[]) => ks.some(k => q.includes(k))
  let v: string[] = []
  if (has('marketing', 'publicidade', 'propaganda', 'comunicação', 'comunicacao'))
    v = ['agência de publicidade', 'marketing digital', 'agência de comunicação', 'assessoria de marketing']
  else if (has('academia', 'gym', 'fitness', 'musculação', 'musculacao'))
    v = ['academia', 'crossfit', 'estúdio de pilates', 'personal trainer']
  else if (has('restaurante', 'lanchonete', 'comida'))
    v = ['restaurante', 'lanchonete', 'pizzaria', 'hamburgueria', 'churrascaria']
  else if (has('dentista', 'odonto'))
    v = ['clínica odontológica', 'consultório odontológico', 'ortodontia']
  else if (has('médico', 'medico', 'clínica', 'clinica', 'consultório', 'consultorio'))
    v = ['clínica médica', 'consultório médico', 'laboratório de análises', 'pronto atendimento']
  else if (has('advogad', 'advocacia', 'jurídic', 'juridic'))
    v = ['escritório de advocacia', 'consultoria jurídica']
  else if (has('imobiliária', 'imobiliaria', 'imóvel', 'imovel', 'corretor'))
    v = ['imobiliária', 'corretor de imóveis', 'administradora de imóveis']
  else if (has('salão', 'salao', 'cabeleire', 'barbear', 'beleza', 'estética', 'estetica'))
    v = ['salão de beleza', 'barbearia', 'studio de beleza', 'clínica de estética']
  else if (has('contábil', 'contabil', 'contador', 'contabilidade'))
    v = ['escritório de contabilidade', 'contador', 'assessoria contábil']
  else if (has('pet', 'veterin'))
    v = ['pet shop', 'clínica veterinária', 'banho e tosa']
  else if (has('construtora', 'construção', 'construcao', 'engenharia', 'reforma'))
    v = ['construtora', 'empresa de engenharia', 'empreiteira', 'incorporadora']
  else if (has('loja de roupa', 'moda', 'boutique', 'confecção', 'confeccao'))
    v = ['loja de roupas', 'boutique', 'confecção', 'loja de calçados']
  const qn = q.trim()
  return v.filter(s => s.toLowerCase().trim() !== qn)
}

// ── Smart expansion builder ───────────────────────────────────────────────────
//
// Strategy (in order of priority):
//  1. Main query                       → "Academia em Vitória de Santo Antão"
//  2. "e região"                       → works for ANY city — Google usa a micro-região
//  3. For LARGE cities only: zones     → "Zona Norte/Sul/Leste/Oeste"
//  4. State-level fallback             → "Academia em Pernambuco" (broad but capped at 20)
//
// The caller decides how many entries to actually consume based on dup rate.

function buildExpansionPool(
  query: string,
  location: string,
  geo: GeoInfo | null,
): QueryEntry[] {
  const pool: QueryEntry[] = []
  const cityBase = (geo?.city || stripUF(location)).trim() // cidade sem sufixo de UF
  // Detecta capital por geocode OU pela string normalizada (resiliente a geocode nulo)
  const isLargeCity = geo?.isLargeCity || LARGE_CITIES.has(stripUF(location).toLowerCase())

  // Step 2 — "e região": micro-região around the city (works for ALL cities)
  pool.push({
    searchQ: `${query} em ${location} e região`,
    queryText: query,
    locText: `${location} e região`,
  })

  // Step 2.5 — Variações de NICHO (sinônimos) na cidade-base. Vêm antes das zonas
  // porque revelam negócios diferentes (alta taxa de novos), enquanto as zonas tendem
  // a repetir os centrais. É o que efetivamente passa do teto de ~50-60.
  for (const variation of getNicheVariations(query)) {
    pool.push({
      searchQ: `${variation} em ${cityBase}`,
      queryText: variation,
      locText: cityBase,
    })
  }

  // Step 3 — Zone variants ONLY for large cities (usa a cidade-base, sem o sufixo de UF)
  if (isLargeCity) {
    for (const zone of ['Zona Norte', 'Zona Sul', 'Zona Leste', 'Zona Oeste', 'Centro']) {
      pool.push({
        searchQ: `${query} em ${cityBase} ${zone}`,
        queryText: query,
        locText: `${cityBase} ${zone}`,
      })
    }
  }

  // Step 4 — State fallback: usa o estado do geocode OU deriva da UF na string digitada
  const stateName = geo?.state || ufOf(location)
  if (stateName) {
    pool.push({
      searchQ: `${query} em ${stateName}`,
      queryText: query,
      locText: stateName,
    })
  }

  return pool
}

// ── Main handler ──────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Guard de cota: se a varredura falhar DEPOIS de reservar a cota mas antes de
  // liberar o saldo não usado, devolvemos no catch o que foi reservado e ainda não
  // consumido — evita "cota presa para sempre". A regra do dono é preservada:
  // o que foi de fato consumido (inseridos + duplicados, pois a API foi chamada)
  // NÃO é devolvido; só o saldo nunca usado volta.
  // any: mesmo motivo do svcClient em getPlacesWithCache/fetchDetails acima —
  // ReturnType<typeof createClient> resolve pra um generic incompatível com o
  // client de fato criado (esm.sh não fixa a versão exata do supabase-js).
  // deno-lint-ignore no-explicit-any
  let refundClient: any = null
  let refundOrgId: string | null = null
  let refundFromPlan = 0
  let refundFromExtras = 0
  let refundConsumed = 0
  let refundSettled = false
  // Migration 469: ledger de reservas (lead_reservations) — rede de segurança
  // pra quando o processo morre entre a reserva e o fim da execução (nem o
  // caminho feliz nem este catch chegam a rodar). Um cron reclama sozinho
  // qualquer reserva ainda aberta 15min depois. settleReservationId() é
  // chamado nos mesmos pontos onde o refund em memória se resolve.
  let reservationId: string | null = null
  // deno-lint-ignore no-explicit-any
  async function settleReservation(client: any) {
    if (!reservationId) return
    const { error } = await client.rpc('settle_lead_reservation', { p_reservation_id: reservationId })
    if (error) console.error('[collect-leads] settle_lead_reservation falhou:', error.message)
  }
  // Retry curto (blip de rede/DB é tipicamente transiente neste projeto —
  // FD leak do dockerd, zumbi do postgres-meta) antes de desistir e logar.
  // deno-lint-ignore no-explicit-any
  async function releaseLeadsWithRetry(client: any, orgId: string, fromPlan: number, fromExtras: number): Promise<boolean> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { error } = await client.rpc('release_leads', { p_org_id: orgId, p_from_plan: fromPlan, p_from_extras: fromExtras })
      if (!error) return true
      console.error(`[collect-leads] release_leads falhou (tentativa ${attempt}/3):`, error.message)
      if (attempt < 3) await new Promise(r => setTimeout(r, 300 * attempt))
    }
    return false
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Limite de payload real: NÃO confia só no header Content-Length — achado
    // da revisão de segurança (2026-09-04): um request com Transfer-Encoding
    // chunked (ou sem o header) faz `Number(null ?? '0')` virar 0, pulando a
    // checagem inteira, e req.json() desserializava o corpo por completo
    // independente do tamanho real. Lê o corpo byte a byte com teto de
    // verdade, abortando a leitura assim que ultrapassa — nunca materializa
    // mais que MAX_BODY_BYTES na memória.
    let bodyText: string
    try {
      bodyText = await readBodyWithLimit(req, MAX_BODY_BYTES)
    } catch (e) {
      if (e instanceof PayloadTooLargeError) {
        return new Response(JSON.stringify({ error: 'Payload muito grande (máx 10KB)' }), {
          status: 413, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      throw e
    }

    // ── Auth: usuário (JWT) ou chamada interna (INTERNAL_FUNCTION_TOKEN + org_id no body) ──
    const internalToken = req.headers.get('X-Internal-Token')
    const expectedInternalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
    // Fail-closed explicito: sem essa checagem de truthiness, um operador que
    // configure INTERNAL_FUNCTION_TOKEN="" por engano faria qualquer chamador
    // sem header (internalToken=null) casar com '' via coerção de tipos.
    const isInternalCall = !!expectedInternalToken && internalToken === expectedInternalToken

    // Corpo já lido (com teto real) acima — parseia aqui em vez de req.json()
    const body: CollectRequest & { org_id?: string } = JSON.parse(bodyText || '{}')

    // Fase 27.7: `query` nunca era validada — string vazia ou ausente virava
    // "undefined em Recife"/" em Recife" na busca (ver niches/nicheList abaixo),
    // e isso só era descoberto DEPOIS de reservar cota e pagar a Text Search.
    // Falha aqui, antes de qualquer reserva de cota ou chamada ao Google Maps.
    if (typeof body.query !== 'string' || body.query.trim().length === 0) {
      return new Response(JSON.stringify({ error: 'query é obrigatória' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    if (body.query.length > 500) {
      return new Response(JSON.stringify({ error: 'query muito longa (máx 500 caracteres)' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    // Achado da revisão de segurança (2026-09-04): só `query` era validada —
    // um `location` de tipo errado (number/object/array) só quebraria lá na
    // frente (ex.: `.split(',')` em location não-string), depois de já ter
    // reservado cota, virando um 500 em vez de um 400 limpo.
    if (body.location !== undefined && (typeof body.location !== 'string' || body.location.length > 500)) {
      return new Response(JSON.stringify({ error: 'location inválida (deve ser texto, máx 500 caracteres)' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Cliente para queries — service role em chamada interna, contexto do user no JWT mode
    const supabase = isInternalCall
      ? createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)
      : createClient(
          Deno.env.get('SUPABASE_URL')!,
          Deno.env.get('SUPABASE_ANON_KEY')!,
          { global: { headers: { Authorization: authHeader } } },
        )

    // Resolve a org_id da requisição
    let orgId: string
    let callerUserId: string | null = null
    if (isInternalCall) {
      if (!body.org_id) {
        return new Response(JSON.stringify({ error: 'org_id required for internal call' }), {
          status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      orgId = body.org_id
    } else {
      const _jwt = authHeader.replace(/^Bearer\s+/i, '')
      const { data: { user }, error: authError } = await supabase.auth.getUser(_jwt)
      if (authError || !user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      const { data: profileRow } = await supabase
        .from('profiles').select('org_id').eq('id', user.id).single()
      if (!profileRow) {
        return new Response(JSON.stringify({ error: 'Profile not found' }), {
          status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      orgId = profileRow.org_id
      callerUserId = user.id
    }
    // Shim: o código abaixo usa profile.org_id em vários lugares — manter compat
    const profile = { org_id: orgId }

    // Defesa em profundidade: se vier radar_monitor_id, ele DEVE pertencer à mesma org
    // (evita gravar leads de uma org apontando para monitor de outra por bug/chamada futura).
    if (body.radar_monitor_id) {
      const svc = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)
      const { data: mon } = await svc.from('radar_monitors')
        .select('id').eq('id', body.radar_monitor_id).eq('org_id', orgId).maybeSingle()
      if (!mon) {
        return new Response(JSON.stringify({ error: 'radar_monitor_id não pertence à organização' }), {
          status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
    }

    // Gate: verificar assinatura ativa antes de qualquer busca. Vale TAMBÉM para chamada interna
    // (2026-10-04): antes só valia para usuário, e uma busca agendada (run-scheduled-searches chama
    // esta função como interna) rodava na Google Places paga para org cancelada/inadimplente.
    {
      const subGuard = await requireActiveSubscription(supabase, orgId)
      if (subGuard) return subGuard
    }

    const { data: org } = await supabase
      .from('organizations')
      .select('leads_used, leads_limit, plan, leads_cycle_start, extra_leads, leads_storage_cap, leads_stored, storage_exhausted_notified_at')
      .eq('id', orgId).single()
    if (!org) throw new Error('Org not found')

    // ── Capacidade da BASE — checada ANTES da cota mensal (precedência do
    // plano, Fase 5.5): evita reservar cota de captura E chamar a API paga
    // do Google Maps por leads que o banco (enforcement da migration 296)
    // já vai recusar por falta de espaço. Se sobrar ALGUM espaço mas menos
    // do que o pedido, clampa maxResults abaixo — nunca bloqueia o pedido
    // inteiro por causa disso, só reduz o quanto será tentado.
    const storageCap = (org as { leads_storage_cap?: number | null }).leads_storage_cap ?? null
    const storageStored = (org as { leads_stored?: number }).leads_stored ?? 0
    const storageRemaining = storageCap == null ? Infinity : Math.max(0, storageCap - storageStored)
    if (storageRemaining <= 0) {
      // Notificação + e-mail com throttle de 24h — sem isso, uma org bloqueada
      // por semanas (ex.: Radar rodando toda semana contra base cheia)
      // receberia um aviso a cada tentativa. Zerado por purge_leads_bucket
      // quando a org volta a caber no teto (migration 299).
      const notifiedAt = (org as { storage_exhausted_notified_at?: string | null }).storage_exhausted_notified_at
      const shouldNotify = !notifiedAt || (Date.now() - new Date(notifiedAt).getTime()) > 24 * 60 * 60 * 1000
      if (shouldNotify) {
        // Fase 27.12: as 3 escritas abaixo eram fire-and-forget (sem await)
        // imediatamente antes do `return` — no runtime edge, o isolate pode
        // ser encerrado assim que a resposta HTTP é enviada, perdendo o
        // throttle/notificação/e-mail (mesmo raciocínio documentado ~350
        // linhas abaixo, no dispatch de lead_created).
        const svc = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)
        const { error: throttleErr } = await svc.from('organizations')
          .update({ storage_exhausted_notified_at: new Date().toISOString() }).eq('id', orgId)
        if (throttleErr) console.error('[collect-leads] falha ao marcar throttle storage_exhausted:', throttleErr.message)
        const { error: notifErr } = await svc.from('notifications').insert({
          org_id: orgId,
          title: '🚫 Base de leads no limite',
          body: `A base de leads atingiu ${storageStored.toLocaleString('pt-BR')}/${(storageCap ?? 0).toLocaleString('pt-BR')} — novas capturas (incluindo o Radar) ficam pausadas até você liberar espaço ou fazer upgrade.`,
          type: 'error',
          link: '/leads',
        })
        if (notifErr) console.error('[collect-leads] falha ao notificar org sobre base esgotada:', notifErr.message)
        try {
          await fetch(`${SUPABASE_URL_ENV}/functions/v1/send-transactional-email`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
              'X-Internal-Token': INTERNAL_FUNCTION_TOKEN,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              type: 'lead_storage_exhausted',
              org_id: orgId,
              leads_stored: storageStored,
              storage_cap: storageCap,
              plan: org.plan,
            }),
            signal: AbortSignal.timeout(10_000),
          })
        } catch (e: unknown) {
          await logError(svc, { functionName: 'collect-leads', error: e, orgId })
          console.error('[collect-leads] email lead_storage_exhausted erro:', e)
        }
      }
      return new Response(JSON.stringify({
        error: 'Base de leads no limite do plano. Libere espaço ou faça upgrade antes de buscar novos leads.',
        storage_exhausted: true,
      }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // ── Quota / cycle ──────────────────────────────────────────────────────────
    // Modelo (migration 034):
    // - leads_used (do plano) reseta no fim do ciclo
    // - extra_leads NAO reseta (acumula entre ciclos)
    // - Consumo: plano primeiro, extras depois
    const now = new Date()
    const planRemaining = Math.max(0, org.leads_limit - org.leads_used)
    const extraRemaining = org.extra_leads ?? 0
    const totalRemaining = planRemaining + extraRemaining

    if (totalRemaining <= 0) {
      const resetDate = new Date(new Date(org.leads_cycle_start ?? now).getTime() + 30 * 86_400_000)
      const daysLeft = Math.max(0, Math.ceil((resetDate.getTime() - now.getTime()) / 86_400_000))
      return new Response(JSON.stringify({
        error: `Cota esgotada. Compre um pacote extra ou aguarde a renovacao em ${daysLeft} dia${daysLeft !== 1 ? 's' : ''} (${resetDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}).`,
        quota_remaining: 0, reset_in_days: daysLeft,
      }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Cap em 500 (limite do RPC reserve_leads — defesa contra abuso) + clamp
    // pela capacidade da base (storageRemaining) — nunca reserva cota pra
    // mais leads do que cabem, mesmo que a cota mensal permita.
    const maxResults = Math.min(body.maxResults ?? 20, totalRemaining, 500, storageRemaining)

    // ── Reserva atomica via RPC (plano primeiro, extras depois) ───────────────
    // A RPC reserve_leads usa FOR UPDATE + reseta ciclo se >= 30d.
    // Substitui o antigo UPDATE manual com .lte race-check.
    const serviceClient = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)
    const { data: reserveResult, error: reserveErr } = await serviceClient
      .rpc('reserve_leads', { p_org_id: profile.org_id, p_amount: maxResults })

    type ReserveResult = {
      ok: boolean
      error?: string
      from_plan?: number
      from_extras?: number
      leads_used?: number
      extra_leads?: number
      available?: number
      plan_remaining?: number
      extras_remaining?: number
      reservation_id?: string
    }
    const reserved = reserveResult as ReserveResult | null

    if (reserveErr || !reserved?.ok) {
      const resetDate = new Date(new Date(org.leads_cycle_start ?? now).getTime() + 30 * 86_400_000)
      const daysLeft = Math.max(0, Math.ceil((resetDate.getTime() - now.getTime()) / 86_400_000))
      return new Response(JSON.stringify({
        error: reserved?.error ?? `Cota insuficiente. Aguarde a renovacao em ${daysLeft} dia${daysLeft !== 1 ? 's' : ''}.`,
        quota_remaining: reserved?.available ?? totalRemaining,
        plan_remaining: reserved?.plan_remaining ?? planRemaining,
        extras_remaining: reserved?.extras_remaining ?? extraRemaining,
        reset_in_days: daysLeft,
      }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Guarda quanto reservamos de cada bucket pra release simetrico depois
    const reservedFromPlan = reserved.from_plan ?? 0
    const reservedFromExtras = reserved.from_extras ?? 0
    // Arma o guard de refund (devolução de emergência no catch se algo lançar)
    refundClient = serviceClient
    refundOrgId = profile.org_id
    refundFromPlan = reservedFromPlan
    refundFromExtras = reservedFromExtras
    reservationId = reserved.reservation_id ?? null
    const mapsKey = Deno.env.get('GOOGLE_MAPS_API_KEY')
    if (!mapsKey) {
      // throw, não return — a cota já foi reservada (reserve_leads, acima) e o
      // guard de refund já está armado. Um `return` direto pula o catch abaixo
      // e vaza leads_used/extra_leads pra sempre (Fase 2.6 da auditoria: era o
      // único caminho que fazia isso).
      throw new Error('GOOGLE_MAPS_API_KEY não configurada')
    }

    // ── Nichos e Cidades ────────────────────────────────────────────────────────
    // Tanto query (nichos) quanto location (cidades) podem trazer vários valores
    // separados por vírgula. Cada combinação nicho × cidade vira uma busca
    // separada (o Google Maps não entende uma query com vários nichos/cidades
    // juntos numa só consulta). Cap em 10 cada lado para evitar explosão.
    const niches = parseCommaList(body.query, 10)
    const cities = parseCommaList(body.location, 10)
    const multiNiche = niches.length > 1
    const multiCity = cities.length > 1
    const isMulti = multiNiche || multiCity

    // Geocode só vale para busca single (alimenta a expansão por zona)
    const geoPromise = (!isMulti && body.location)
      ? geocodeLocation(body.location, profile.org_id, serviceClient)
      : Promise.resolve(null)

    // Entradas iniciais — produto cartesiano nichos × cidades, niche-major
    // (todas as cidades de um nicho antes de passar pro próximo). `rawNicheIdxs`
    // guarda, pra cada entrada, o índice do nicho dentro dessa construção --
    // usado por buildEntryWeights (achado 1 da revisão final) pra dividir o
    // alvo de uma cidade como INTEIROS entre seus nichos. Precisa ser
    // capturado AQUI, durante a construção, pra continuar alinhado 1:1 com
    // cada entrada depois do filtro de cidades excluídas logo abaixo.
    const nicheList = niches.length > 0 ? niches : [body.query!]
    const cityList = cities.length > 0 ? cities : [body.location]
    const rawEntries: QueryEntry[] = []
    const rawNicheIdxs: number[] = []
    for (let nicheIdx = 0; nicheIdx < nicheList.length; nicheIdx++) {
      const niche = nicheList[nicheIdx]
      for (const city of cityList) {
        rawEntries.push({
          searchQ: city ? `${niche} em ${city}` : niche,
          queryText: niche,
          locText: city ?? undefined,
        })
        rawNicheIdxs.push(nicheIdx)
      }
    }

    // Pesos de distribuicao por cidade -- nunca confia cegamente no cliente
    // (mesma disciplina de sanitizeCodigoIbgeList acima): invalido (ver
    // isValidCityWeights, testado na Task 1) cai no comportamento atual
    // (divisao igual via buildEntryWeights com map=null).
    const validCityWeights = multiCity && isValidCityWeights(body.cityWeights, cities.length)
      ? body.cityWeights
      : null

    // Cidade com peso BRUTO do usuário exatamente 0% é excluída de verdade da
    // busca -- achado 2 da revisão final do branch (2026-10-17): sem isso,
    // uma entrada de peso 0 (quando ela e tudo que vem depois dela também tem
    // peso 0) herdava TODO o overflow restante (computeWeightedSlot cai no
    // fallback remainingWeightSum<=0 → devolve o remaining inteiro),
    // dependendo só da posição da cidade entre as entradas, não da escolha do
    // usuário -- grave porque no modo "Escolher raio" zerar o peso é a ÚNICA
    // forma de excluir uma cidade vizinha auto-adicionada. Filtra ANTES de
    // montar cityTargetsMap/entryWeights/remainingWeightSums e antes de
    // allEntries, pra essas cidades nunca consumirem chamada de API nem terem
    // chance de absorver overflow. Usa o peso BRUTO (validCityWeights), nunca
    // o alvo já calculado por allocateCityTargets -- ver computeExcludedCityTexts
    // pra distinção de "excluída de propósito" vs. "alvo 0 só por escassez"
    // (peso positivo, mas maxResults menor que o nº de cidades ponderadas).
    const excludedCityTexts = computeExcludedCityTexts(cities, validCityWeights)
    const keepIdxs = rawEntries
      .map((_, i) => i)
      .filter(i => rawEntries[i].locText === undefined || !excludedCityTexts.has(rawEntries[i].locText!))
    const initialEntries: QueryEntry[] = keepIdxs.map(i => rawEntries[i])
    const nicheIdxs: number[] = keepIdxs.map(i => rawNicheIdxs[i])

    const cityTargets = validCityWeights ? allocateCityTargets(validCityWeights, maxResults) : null
    const cityTargetsMap = validCityWeights && cityTargets
      ? new Map(cities.slice(0, validCityWeights.length).map((c, idx) => [c, cityTargets[idx]]))
      : null

    const entryWeights = buildEntryWeights(initialEntries.map(e => e.locText), nicheIdxs, cityTargetsMap, nicheList.length)
    const remainingWeightSums = suffixSums(entryWeights)

    // ── Collect loop ───────────────────────────────────────────────────────────
    const seenPlaceIds = new Set<string>()
    const newPlacesToInsert: PlaceFull[] = []
    let totalSkipped = 0
    let apiCallsUsed = 0
    let cacheHitsUsed = 0
    let anyApiError = false
    let expansionPool: QueryEntry[] = []
    let poolBuilt = false

    const allEntries: QueryEntry[] = [...initialEntries] // estendido com expansão em modo single
    // Cap de chamadas: respeita single/multi e cresce com maxResults, mas com TETO
    // absoluto de 30 pra evitar custo descontrolado (10 nichos x 10 cidades = 100
    // combinações geraria 100 chamadas no Google Maps Places sem este teto).
    //
    // Medido em produção: o Google Places Text Search devolve ~20 por consulta (a
    // paginação raramente entrega páginas 2-3 para essas queries). Logo, para entregar
    // muitos leads em modo single (1 nicho + 1 cidade) é preciso LARGURA: rodar o pool
    // de expansão (capital → principal + região + variações de nicho + 5 zonas + estado
    // ≈ 12 consultas). O /25 assumia 25/consulta e estrangulava pedidos grandes. Usa /8
    // em single para alvos altos esgotarem o pool inteiro (incl. as variações de nicho,
    // que são o que passa do teto de ~50). Sem custo descontrolado: o pool já limita o
    // nº de entradas (~12), o loop para ao atingir o alvo, e o TETO absoluto de 30 fica.
    const apiCap = Math.min(
      Math.max(isMulti ? initialEntries.length + 2 : 4, Math.ceil(maxResults / (isMulti ? 25 : 8))),
      30,
    )

    for (let i = 0; i < allEntries.length; i++) {
      // Em modo multi: só para por cota após processar TODAS as entradas iniciais,
      // garantindo que cada nicho/cidade tenha chance de contribuir com resultados.
      if (newPlacesToInsert.length >= maxResults && (!isMulti || i >= initialEntries.length)) break
      if (apiCallsUsed >= apiCap) break

      const entry = allEntries[i]
      const lookup = await getPlacesWithCache(
        entry.searchQ, entry.queryText, entry.locText,
        profile.org_id, serviceClient,
        body.radar_monitor_id ?? null,
      )

      lookup.fromCache ? cacheHitsUsed++ : apiCallsUsed++
      if (lookup.apiError) anyApiError = true

      // Circuit breaker (achado da revisão de qualidade da Task 4 da fila de
      // resiliência multi-tenant): enqueueAndWait espera até 45s antes de
      // desistir de uma linha — se a fila já falhou uma vez nesta mesma
      // requisição, é bem provável que seja uma degradação sistêmica
      // (worker parado, cron do heartbeat quebrado — já aconteceu de verdade
      // neste projeto com Vault de outro cron), não um Google flakiness
      // pontual. Sem isso, o pior caso de uma busca com apiCap=30 passaria
      // de ~90s pra até ~22 minutos, arriscando estourar timeout de proxy
      // (Cloudflare/nginx) antes do JSON de resposta sair. Para aqui e
      // devolve o que já foi encontrado, com google_api_degraded=true
      // avisando o usuário em vez de travar a requisição inteira.
      if (anyApiError) break

      // Cross-query dedup
      const unseen = lookup.places.filter(p => !seenPlaceIds.has(p.place_id))
      unseen.forEach(p => seenPlaceIds.add(p.place_id))
      if (unseen.length === 0) {
        // Entrada totalmente vista — em modo single, tenta expansão por zona.
        // Pula quando o usuário escolheu um raio explícito (achado real de 3
        // revisores, 2026-10-16): com raio=0 ou sem vizinhas encontradas, a
        // busca cai em modo single mesmo assim, e sem este guard expandia
        // pro ESTADO INTEIRO ("em X e região" → zonas → UF), ignorando o
        // controle que o usuário pediu explicitamente no mapa.
        if (!isMulti && !poolBuilt && body.location && !body.radius) {
          const geo = await geoPromise
          expansionPool = buildExpansionPool(body.query, body.location, geo)
          allEntries.push(...expansionPool)
          poolBuilt = true
        }
        continue
      }

      // DB dedup: find which are truly new for this org
      const { data: existing } = await supabase
        .from('leads')
        .select('source_id')
        .eq('org_id', profile.org_id)
        .eq('source', 'google_maps')
        .in('source_id', unseen.map(p => p.place_id))

      const existingIds = new Set((existing ?? []).map((r: { source_id: string }) => r.source_id).filter(Boolean))
      const trueNew = unseen.filter(p => !existingIds.has(p.place_id))
      totalSkipped += unseen.length - trueNew.length

      // Fase 14 da auditoria (achado 14.5): a Text Search já devolve
      // business_status de graça — negócio permanentemente/temporariamente
      // fechado nunca vira lead viável, então filtra ANTES de pagar a
      // Details API + a Photo API por ele. Ainda conta como "skipped" (a
      // busca já custou), só não gasta MAIS dinheiro enriquecendo um
      // estabelecimento morto.
      const trueNewOpen = trueNew.filter(p => p.business_status !== 'CLOSED_PERMANENTLY' && p.business_status !== 'CLOSED_TEMPORARILY')
      totalSkipped += trueNew.length - trueNewOpen.length

      // Em modo multi: distribui a cota proporcionalmente pelas entradas restantes
      // para que o primeiro nicho não monopolize todos os slots.
      // Ex: 50 resultados, 2 nichos → cada um tem direito a ~25 slots.
      // Se o primeiro nicho produzir menos, o segundo herda o saldo.
      const remaining = maxResults - newPlacesToInsert.length
      // Generaliza a formula antiga (remaining / entriesLeft) com peso por
      // entrada. O caminho que reduz EXATAMENTE à formula antiga (byte-a-byte
      // idêntico, provado pelo teste de equivalência da Task 1 em
      // query-expansion.test.ts) é especificamente "sem cityWeights no
      // payload, ou um inválido" (isValidCityWeights reprova → cai em
      // buildEntryWeights com cityTargets=null, peso uniforme 1 pra tudo) --
      // achado da revisão final (2026-10-17): NÃO é "sempre que o usuário não
      // arrastou nenhum slider". O modal sempre manda cityWeights numa busca
      // multi-cidade (o padrão já é peso igual, não ausência de peso); o caso
      // real que hoje omite o campo é busca AGENDADA (ver handleSchedule no
      // LeadSearchModal) e qualquer chamador que não manda cityWeights.
      const withinInitial = isMulti && i < initialEntries.length
      const slotForEntry = withinInitial
        ? computeWeightedSlot(remaining, entryWeights[i], remainingWeightSums[i])
        : remaining
      const searchQuery = entry.queryText.charAt(0).toUpperCase() + entry.queryText.slice(1)
      newPlacesToInsert.push(...trueNewOpen.slice(0, slotForEntry).map(p => ({ ...p, searchQuery })))

      // Modo multi (nicho ou cidade): segue para a próxima entrada — sem expansão, sem break
      if (isMulti) continue

      // Modo single: decide se expande para zonas/região
      const dupRate = unseen.length > 0 ? (unseen.length - trueNewOpen.length) / unseen.length : 0
      const shouldExpand = dupRate >= 0.7 || (trueNewOpen.length === 0)
      const needsMore = newPlacesToInsert.length < maxResults

      if ((shouldExpand || needsMore) && !poolBuilt && body.location && !body.radius) {
        // Expande quando: alta taxa de dup OU ainda precisa de mais resultados
        const geo = await geoPromise
        expansionPool = buildExpansionPool(body.query, body.location, geo)
        allEntries.push(...expansionPool)
        poolBuilt = true
      } else if (!shouldExpand && !needsMore) {
        // Bom rendimento E já coletou o suficiente — economiza chamadas à API
        break
      }
    }

    // ── Resolve fotos ONLY para as novas que vão ser inseridas ─────────────────
    // (telefone/site/endereço já vieram completos de textSearch/getPlacesWithCache
    // — Places API New, achado 14.A. Só falta decidir a foto: sob demanda no
    // Radar, imediata na busca manual — achado 14.3.)
    const detailedPlaces = newPlacesToInsert.length > 0
      ? await resolvePhotosForPlaces(newPlacesToInsert, mapsKey, serviceClient, orgId, !!body.radar_monitor_id)
      : []

    // Resolve geocoding result (Promise already resolved — no extra HTTP call)
    const geoResult = await geoPromise

    // ── Insert ────────────────────────────────────────────────────────────────
    const toInsert = detailedPlaces
      .filter(p => p.name && p.name.trim().length >= 2)
      // Prevent cross-state contamination: "Vitória de Santo Antão - PE" vs "Vitória - ES".
      // When geocoding resolved a definitive state, drop results from other states.
      // Only applies to single-city searches (geoResult is null for multi-city).
      .filter(p => !geoResult?.stateShort || !p.state || p.state === geoResult.stateShort)
      .map(p => ({
      org_id: profile.org_id,
      name: p.name.trim(),
      address: p.formatted_address ?? null,
      phone: p.international_phone_number ?? p.formatted_phone_number ?? null,
      // Só http(s): o CHECK de `leads.website` (migration 633) recusaria o resto e este insert é em lote (uma linha ruim derrubaria todas).
      website: leadWebsiteOrNull(p.website),
      rating: p.rating ?? null,
      review_count: p.user_ratings_total ?? null,
      business_status: p.business_status ?? null,
      category: p.searchQuery ?? p.types?.[0]?.replace(/_/g, ' ') ?? null,
      // source permanece 'google_maps' mesmo no modo Radar — assim o índice de
      // dedup (org_id, source, source_id) impede recapturar um negócio já trazido
      // manualmente ou por outro monitor. O que distingue o Radar é radar_status.
      source: 'google_maps',
      source_id: p.place_id,
      status: 'novo' as const,
      photo_url: p.photo_url ?? null,
      // Fase 14 da auditoria (achado 14.3): no modo Radar, photo_url fica
      // null (foto sob demanda) e a referência crua é guardada aqui —
      // resolve-lead-photos usa ela pra baixar a foto só quando o cliente
      // aceitar a oportunidade.
      photo_reference: p.photo_reference ?? null,
      city: p.city ?? null,
      state: p.state ?? null,
      created_by: callerUserId,
      // Modo Radar: entra em triagem (Caixa de Oportunidades). Busca manual: null.
      radar_status: body.radar_monitor_id ? 'pendente' as const : null,
      radar_monitor_id: body.radar_monitor_id ?? null,
    }))

    let insertedCount = 0
    let insertedIds: string[] = []
    if (toInsert.length > 0) {
      // Usa serviceClient para bypassar RLS — qualquer membro autenticado pode capturar leads.
      // O dedup-check acima já removeu os place_ids existentes. Como segunda camada
      // (cobre RACE entre o check e o insert — ex.: varredura do Radar + busca manual
      // simultâneas no mesmo place_id), se o INSERT bater no índice único
      // leads_org_source_dedup, re-filtramos contra a base e reinserimos só os que
      // faltam — em vez de duplicar OU derrubar a varredura inteira.
      // NÃO usamos upsert/onConflict porque o índice é PARCIAL (WHERE source_id IS NOT
      // NULL) e o ON CONFLICT do PostgREST não consegue inferir índice parcial.
      const isUniqueViolation = (e: { code?: string; message?: string } | null) =>
        !!e && (e.code === '23505' || /duplicate key|unique constraint/i.test(e.message ?? ''))

      let { data: inserted, error: insertError } = await serviceClient
        .from('leads').insert(toInsert).select('id')

      if (insertError && isUniqueViolation(insertError)) {
        // Race: algum place_id passou a existir entre o check e o insert.
        // Descobre quais já existem agora e reinsere apenas os restantes.
        const placeIds = toInsert.map(r => r.source_id).filter(Boolean) as string[]
        const { data: nowExisting } = await serviceClient
          .from('leads').select('source_id')
          .eq('org_id', profile.org_id).eq('source', 'google_maps')
          .in('source_id', placeIds)
        const existsNow = new Set((nowExisting ?? []).map((r: { source_id: string }) => r.source_id))
        const retryRows = toInsert.filter(r => !existsNow.has(r.source_id as string))
        if (retryRows.length > 0) {
          const retry = await serviceClient.from('leads').insert(retryRows).select('id')
          inserted = retry.data
          insertError = retry.error
        } else {
          inserted = []
          insertError = null
        }
      }

      if (insertError) throw new Error(insertError.message ?? JSON.stringify(insertError))
      insertedCount = inserted?.length ?? 0
      insertedIds = (inserted ?? []).map((r: { id: string }) => r.id)
    }

    // Modo Radar NÃO loga 'leads_imported' — o run-radar-scans registra
    // 'radar_scan_completed', evitando dois eventos para a mesma varredura.
    if (insertedCount > 0 && !body.radar_monitor_id) {
      const { error: logErr } = await serviceClient.rpc('log_org_event', {
        p_org_id:      orgId,
        p_actor_id:    callerUserId ?? null,
        p_event_type:  'leads_imported',
        p_entity_name: `${insertedCount} lead${insertedCount !== 1 ? 's' : ''} importado${insertedCount !== 1 ? 's' : ''}`,
        p_metadata:    { count: insertedCount, source: 'google_maps' },
      })
      if (logErr) console.warn('[collect-leads] log_org_event falhou:', logErr.message)
    }

    // Cota é consumida por insertedCount + totalSkipped — duplicatas também contam
    // porque a chamada ao Google Maps já foi feita (custo). Só libera slot quando o
    // Google retornou MENOS lugares do que o pedido (ex: cidade pequena com poucos
    // resultados). Cap em maxResults para não consumir mais do que foi reservado.
    //
    // Fase 14 da auditoria (achado 14.1, ALTO): em modo Radar (radar_monitor_id
    // presente), "totalSkipped" na prática são quase sempre as MESMAS
    // oportunidades já vistas — inclusive as que o cliente RECUSOU (radar_status=
    // 'arquivado' mantém a linha em `leads`, então `existingIds` acima continua
    // batendo com o mesmo place_id pra sempre). Cobrar cota por isso a cada
    // varredura semanal queima cota indefinidamente por leads que o cliente já
    // disse "não" uma vez, sem nenhum lead novo em troca. Em modo Radar, só
    // insertedCount (leads GENUINAMENTE novos) consome cota — busca manual
    // (sem radar_monitor_id) mantém o comportamento original, já que ali não
    // existe o padrão de rescanear a mesma área/nicho toda semana.
    const consumedSlots = body.radar_monitor_id
      ? Math.min(insertedCount, maxResults)
      : Math.min(insertedCount + totalSkipped, maxResults)
    refundConsumed = consumedSlots // o catch usa isto se algo lançar daqui pra frente
    const unusedSlots = maxResults - consumedSlots
    if (unusedSlots > 0) {
      // Devolve em ORDEM INVERSA: primeiro extras (foram consumidos por ultimo),
      // depois plano. Mantem invariante: total devolvido = unusedSlots.
      let releaseFromExtras = Math.min(unusedSlots, reservedFromExtras)
      let releaseFromPlan = unusedSlots - releaseFromExtras
      // Sanity: nunca devolver mais do que reservamos do plano
      releaseFromPlan = Math.min(releaseFromPlan, reservedFromPlan)
      if (releaseFromExtras > 0 || releaseFromPlan > 0) {
        // Achado da revisão de segurança (2026-09-04): supabase-js resolve com
        // `error` preenchido em falha de RPC — NÃO lança. Sem checar isso, um
        // blip de rede/DB (já recorrente neste projeto: FD leak do dockerd,
        // zumbi do postgres-meta) fazia o release "silenciosamente" não
        // aplicar o UPDATE, e o código seguia como se tivesse settado —
        // cota debitada e perdida pra sempre, sem nenhum rastro no admin.
        const released = await releaseLeadsWithRetry(serviceClient, profile.org_id, releaseFromPlan, releaseFromExtras)
        if (!released) {
          await logError(serviceClient, {
            functionName: 'collect-leads',
            error: new Error(`release_leads falhou apos 3 tentativas (org=${profile.org_id}, unusedSlots=${unusedSlots})`),
            orgId: profile.org_id,
          })
        }
      }
    }
    // consumedSlots já é a contabilidade FINAL e conhecida (soubemos exatamente
    // quanto foi consumido, independente do release acima ter tido sucesso) —
    // assenta a reserva no ledger (migration 469) pra tirá-la do alcance do
    // reclaim automático, que devolveria a reserva INTEIRA (não só o não usado)
    // se ela ficasse aberta. Se o release acima falhou mesmo após retry, o
    // log acima é o único rastro — cenário raro o bastante (DB indisponível
    // por 3 tentativas seguidas) pra não justificar mais complexidade aqui.
    refundConsumed = maxResults
    refundSettled = true
    await settleReservation(serviceClient)

    // Contador anônimo de "cidades mais buscadas" (migration 609) -- só as
    // cidades REALMENTE escolhidas na autocomplete (nunca texto livre, nunca
    // vizinhas auto-expandidas pelo raio), só quando a busca trouxe lead novo
    // de verdade. Roda DEPOIS de settleReservation (achado real de 3
    // revisores independentes, 2026-10-16): antes, uma exceção aqui dentro
    // caía no catch externo que ESTORNA A RESERVA INTEIRA mesmo com os leads
    // já inseridos -- fraude de cota repetível. refundSettled=true (acima)
    // faz o catch não mexer em nada, e sanitizeCodigoIbgeList nunca lança
    // (filtra em vez de lançar) -- try/catch aqui é só defesa extra.
    try {
      const codigosIbge = sanitizeCodigoIbgeList(body.codigoIbge, 10)
      if (insertedCount > 0 && !body.radar_monitor_id && codigosIbge.length > 0) {
        for (const codigo of codigosIbge) {
          const { error: popErr } = await serviceClient.rpc('increment_city_search_popularity', {
            p_codigo_ibge: codigo,
          })
          if (popErr) console.warn('[collect-leads] increment_city_search_popularity falhou:', popErr.message)
        }
      }
    } catch (popException) {
      console.warn('[collect-leads] contador de popularidade falhou (ignorado):', popException)
    }

    // Dispara lead_created para cada lead novo — await garantido para não perder triggers
    // quando o isolate Supabase encerrar após a resposta HTTP.
    // Modo Radar: NÃO dispara aqui — leads ficam 'pendente' na Caixa e o evento
    // lead_created é disparado pela RPC radar_accept_opportunity quando o cliente aceita.
    if (insertedIds.length > 0 && !body.radar_monitor_id) {
      await Promise.allSettled(
        insertedIds.map(leadId =>
          fetch(`${SUPABASE_URL_ENV}/functions/v1/trigger-processor`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-internal-token': INTERNAL_FUNCTION_TOKEN,
            },
            body: JSON.stringify({ event: 'lead_created', lead_id: leadId, org_id: profile.org_id, source: 'google_maps' }),
            signal: AbortSignal.timeout(30_000),
          })
        )
      ).catch(e => console.error('trigger-processor lead_created batch failed:', e))
      // Nota: enrichment de email via RDAP NÃO é feito aqui porque o IP
      // compartilhado das Edge Functions é bloqueado pelo registro.br (403).
      // O frontend (useAutoEnrichLeadEmails) faz do navegador do admin
      // usando o IP residencial dele, que passa.

      // Enriquecimento pelo site do próprio lead (e-mail + redes sociais, migration 605): enfileira os leads novos e o worker
      // `enrich-lead-website` (cron de 1 min) faz a leitura. Melhor esforço: a captura já terminou e cobrou a cota — falha aqui só
      // vira aviso, nunca derruba a resposta. Quem decide se está ligado é o BANCO (interruptor `site_enrich_config`, migration 607):
      // o RPC devolve `not_enabled` sem enfileirar nem cobrar, e isto aqui para de chamar. Ele também valida pagamento e cota mensal
      // por conta própria. Não confere `can_enrich_leads` (roda como service_role): a permissão só vale para o botão. Vale para toda captura que
      // passa por aqui (manual, agendada e POST /leads/search da API). Modo Radar fica de fora e continua de fora depois de aceito: nada
      // enfileira em `radar_accept_opportunity` — só esta captura e o botão chamam o enqueue.
      for (let i = 0; i < insertedIds.length; i += 500) {
        const { data: enrichRes, error: enrichErr } = await serviceClient.rpc('enqueue_lead_enrichment', {
          p_org_id: profile.org_id, p_lead_ids: insertedIds.slice(i, i + 500),
        })
        if (enrichErr) { console.warn('[collect-leads] enqueue_lead_enrichment falhou:', enrichErr.message); continue }
        if ((enrichRes as { error?: string } | null)?.error === 'not_enabled') break
      }
    }

    // Notificação de conclusão — Header (via Realtime) avisa o usuário mesmo que ele
    // tenha fechado o modal de busca e esteja em outra tela ("segundo plano")
    const locLabel = body.location ? ` em ${body.location}` : ''
    const skippedSuffix = totalSkipped > 0
      ? ` ${totalSkipped} duplicado${totalSkipped > 1 ? 's' : ''} também consumi${totalSkipped > 1 ? 'ram' : 'u'} cota (a consulta foi feita).`
      : ''

    // Busca nome do usuário que disparou a captura (para atribuição na notificação)
    let callerName: string | null = null
    if (callerUserId) {
      const { data: callerProf } = await serviceClient
        .from('profiles').select('name').eq('id', callerUserId).single()
      callerName = callerProf?.name ?? null
    }
    const byWho = callerName ? ` por ${callerName}` : ''

    // Modo Radar: NÃO emite a notificação padrão de "leads capturados" — o
    // run-radar-scans envia a sua própria ("N novos negócios no monitor") e
    // aponta para a Caixa de Oportunidades, não para /leads.
    if (!body.radar_monitor_id) {
      await serviceClient.from('notifications').insert({
        org_id: profile.org_id,
        title: insertedCount > 0
          ? `${insertedCount} lead${insertedCount > 1 ? 's' : ''} capturado${insertedCount > 1 ? 's' : ''}`
          : 'Busca finalizada — nenhum lead novo',
        body: insertedCount > 0
          ? `Captura de "${body.query}"${locLabel}${byWho} concluída.${skippedSuffix}`
          : `Nenhum lead novo encontrado para "${body.query}"${locLabel}.${skippedSuffix}`,
        type: insertedCount > 0 ? 'success' : 'info',
        link: '/leads',
      })
    }

    return new Response(JSON.stringify({
      inserted: insertedCount,
      inserted_ids: insertedIds,
      skipped: totalSkipped,
      consumed_slots: consumedSlots,
      quota_remaining: totalRemaining - consumedSlots,
      api_calls_used: apiCallsUsed,
      cache_hits: cacheHitsUsed,
      auto_expanded: apiCallsUsed + cacheHitsUsed > 1,
      queries_tried: apiCallsUsed + cacheHitsUsed,
      google_api_degraded: anyApiError,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })

  } catch (err) {
    await logError(refundClient, { functionName: 'collect-leads', error: err, orgId: refundOrgId })
    console.error(err)
    // Refund de emergência: a varredura reservou cota mas falhou antes de liberar o
    // saldo não usado. Devolve (reservado − consumido) para não prender cota do cliente.
    if (!refundSettled && refundClient && refundOrgId) {
      const refundTotal = Math.max(0, (refundFromPlan + refundFromExtras) - refundConsumed)
      if (refundTotal > 0) {
        const backExtras = Math.min(refundTotal, refundFromExtras)
        const backPlan = Math.min(refundTotal - backExtras, refundFromPlan)
        if (backExtras > 0 || backPlan > 0) {
          // Fase 11.1 (ALTO): `.catch()` direto no builder de `.rpc()` não
          // existe no SDK v2 e lança TypeError síncrono (confirmado ao vivo)
          // — dentro do catch mais externo da função, isso quebrava a
          // resposta de erro inteira, e o refund de emergência nunca rodava.
          const released = await releaseLeadsWithRetry(refundClient, refundOrgId, backPlan, backExtras)
          if (!released) {
            await logError(refundClient, {
              functionName: 'collect-leads',
              error: new Error(`refund de emergencia falhou apos 3 tentativas (org=${refundOrgId}, refundTotal=${refundTotal})`),
              orgId: refundOrgId,
            })
          }
        }
      }
    }
    // Assenta a reserva no ledger (migration 469): sabemos o refundTotal
    // correto mesmo se o release acima falhou (ficou logado acima) — deixar
    // a reserva aberta faria o reclaim automático devolver o valor ERRADO
    // (a reserva inteira, não só o refundTotal calculado aqui).
    if (refundClient) await settleReservation(refundClient)
    // Achado da revisão de segurança (2026-09-04): o erro bruto (ex.: texto
    // de constraint do Postgres, nome de tabela interna, ou uma exceção de
    // tipo por um campo inesperado no body) ia direto pro cliente — o
    // detalhe completo já foi pro platform_error_log (logError, acima),
    // então o response só precisa de uma mensagem genérica e segura.
    return new Response(JSON.stringify({ error: 'Erro ao processar a busca de leads. Tente novamente em alguns instantes.' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
