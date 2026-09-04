// supabase/functions/process-google-api-queue/index.ts
//
// Trabalhador único da fila de chamadas ao Google (Places Text Search +
// Geocoding) — captura lotes pendentes atomicamente, fala com o Google
// respeitando um ritmo global, grava o resultado de volta, e se reagenda
// sozinho enquanto houver fila. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { backoffMs } from '../_shared/google-api-queue-client.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const GOOGLE_MAPS_API_KEY = Deno.env.get('GOOGLE_MAPS_API_KEY') ?? ''

const BATCH_SIZE = 10
const FETCH_TIMEOUT_MS = 10_000

// Ritmo global entre chamadas reais ao Google — o mecanismo central que
// resolve o 403 intermitente achado em produção (2026-09-02). Reaproveita
// check_rate_limit() (migration 116, já em produção pro formulário público e
// pro Radar) em vez de um contador em memória: múltiplas invocações
// concorrentes deste worker (isolates Deno não compartilham memória) só têm
// ritmo correto de verdade com um contador atômico no Postgres. ~5 chamadas
// por segundo (≈300/min) fica bem abaixo do teto visível de 600/min no
// Console do Google Cloud, com folga pra suavizar rajadas sub-segundo.
const RATE_LIMIT_KEY = 'google-api-queue-worker'
const RATE_LIMIT_MAX_PER_WINDOW = 5
const RATE_LIMIT_WINDOW_SECONDS = 1
const RATE_LIMIT_POLL_MS = 100
const RATE_LIMIT_MAX_WAIT_MS = 5_000

const PLACES_NEW_FIELD_MASK = [
  'nextPageToken',
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents',
  'places.nationalPhoneNumber', 'places.internationalPhoneNumber', 'places.websiteUri',
  'places.rating', 'places.userRatingCount', 'places.types', 'places.businessStatus', 'places.photos',
].join(',')

interface QueueRow {
  id: string
  request_type: 'search_text' | 'geocode'
  payload: Record<string, unknown>
  attempts: number
  max_attempts: number
}

// deno-lint-ignore no-explicit-any
async function waitForSlot(svcClient: any): Promise<void> {
  const deadline = Date.now() + RATE_LIMIT_MAX_WAIT_MS
  while (Date.now() < deadline) {
    const { data: withinLimit, error } = await svcClient.rpc('check_rate_limit', {
      p_key: RATE_LIMIT_KEY, p_max: RATE_LIMIT_MAX_PER_WINDOW, p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
    })
    if (error) {
      // Se o rate limiter em si estiver indisponível, não trava a fila
      // inteira esperando pra sempre — segue sem o ritmo global só desta
      // vez (achado da revisão de qualidade da Task 3).
      console.error('[process-google-api-queue] check_rate_limit falhou, seguindo sem ritmo:', error.message)
      return
    }
    if (withinLimit) return
    await new Promise(r => setTimeout(r, RATE_LIMIT_POLL_MS))
  }
  console.warn('[process-google-api-queue] tempo máximo de espera do rate limit esgotado, seguindo mesmo assim')
}

// Achado real na verificação ao vivo do deploy (2026-09-02): a Geocoding API
// nunca foi habilitada neste projeto do Google Cloud (erro "This API is not
// activated on your API project") — um bug pré-existente que o código antigo
// escondia silenciosamente (`if (data.status !== 'OK') return null`). Agora
// que a fila detecta e reporta o erro corretamente (achado da revisão da
// Task 3), REQUEST_DENIED/INVALID_REQUEST são condições PERMANENTES — a
// mesma chamada nunca vai ter sucesso só de tentar de novo, então retentar
// só desperdiça ~7-10s de backoff por chamada até esgotar as tentativas.
// OVER_QUERY_LIMIT/UNKNOWN_ERROR continuam retentáveis (podem mudar sozinhos).
const NON_RETRYABLE_GEOCODE_STATUSES = ['REQUEST_DENIED', 'INVALID_REQUEST']

// deno-lint-ignore no-explicit-any
async function callGoogle(svcClient: any, row: QueueRow): Promise<{ ok: boolean; result?: unknown; error?: string; retryable?: boolean }> {
  await waitForSlot(svcClient)
  try {
    if (row.request_type === 'search_text') {
      const { searchQuery, pageToken } = row.payload as { searchQuery: string; pageToken?: string }
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': GOOGLE_MAPS_API_KEY,
          'X-Goog-FieldMask': PLACES_NEW_FIELD_MASK,
        },
        body: JSON.stringify({
          textQuery: searchQuery,
          languageCode: 'pt-BR',
          ...(pageToken ? { pageToken } : {}),
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        return { ok: false, error: JSON.stringify(json.error ?? { status: res.status }) }
      }
      return { ok: true, result: json }
    }

    const { location } = row.payload as { location: string }
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.searchParams.set('address', `${location}, Brasil`)
    url.searchParams.set('key', GOOGLE_MAPS_API_KEY)
    url.searchParams.set('language', 'pt-BR')
    url.searchParams.set('region', 'BR')
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    const json = await res.json()
    // A Geocoding API (legada) quase sempre devolve HTTP 200 mesmo em erro —
    // o resultado real vem no campo "status" do corpo. "OK" e "ZERO_RESULTS"
    // são respostas válidas (o chamador decide o que fazer com resultado
    // vazio); qualquer outro status (OVER_QUERY_LIMIT, REQUEST_DENIED,
    // INVALID_REQUEST, UNKNOWN_ERROR) é uma falha real que merece retry —
    // sem essa checagem, esses erros eram gravados como sucesso (achado da
    // revisão de qualidade da Task 3).
    const okStatuses = ['OK', 'ZERO_RESULTS']
    const status = typeof json.status === 'string' ? json.status : null
    if (!res.ok || !status || !okStatuses.includes(status)) {
      const retryable = !!status && !NON_RETRYABLE_GEOCODE_STATUSES.includes(status)
      return { ok: false, retryable, error: status ? `Geocoding status: ${status}` : `HTTP ${res.status}` }
    }
    return { ok: true, result: json }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// deno-lint-ignore no-explicit-any
async function processRow(svcClient: any, row: QueueRow): Promise<void> {
  const outcome = await callGoogle(svcClient, row)
  const attempts = row.attempts + 1

  if (outcome.ok) {
    const { error } = await svcClient.from('google_api_request_queue').update({
      status: 'done', result: outcome.result, attempts, completed_at: new Date().toISOString(),
    }).eq('id', row.id)
    if (error) console.error(`[process-google-api-queue] falha ao gravar sucesso da linha ${row.id}:`, error.message)
    return
  }

  // outcome.retryable === false marca uma falha PERMANENTE (ex: Geocoding API
  // não habilitada no projeto) — tentar de novo nunca muda o resultado, então
  // falha direto em vez de gastar as tentativas restantes com backoff inútil.
  if (attempts >= row.max_attempts || outcome.retryable === false) {
    const { error } = await svcClient.from('google_api_request_queue').update({
      status: 'failed', error: outcome.error, attempts, completed_at: new Date().toISOString(),
    }).eq('id', row.id)
    if (error) console.error(`[process-google-api-queue] falha ao gravar falha da linha ${row.id}:`, error.message)
    return
  }

  // Ainda sobra tentativa — volta pra 'pending' com um atraso crescente
  // (backoff de verdade) antes de poder ser capturada de novo, em vez de
  // reentrar na fila e ser pega imediatamente no mesmo lote.
  const { error } = await svcClient.from('google_api_request_queue').update({
    status: 'pending', attempts, next_attempt_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
  }).eq('id', row.id)
  if (error) console.error(`[process-google-api-queue] falha ao reagendar retry da linha ${row.id}:`, error.message)
}

// Auto-encadeamento — mesmo padrão de scheduleNextBatch em send-whatsapp:
// PRECISA ser aguardado antes do handler retornar, porque o Supabase destrói
// o isolate logo após a resposta ser enviada.
async function scheduleNextRun(): Promise<void> {
  try {
    const res = await fetch(`${SUPABASE_URL_ENV}/functions/v1/process-google-api-queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': INTERNAL_FUNCTION_TOKEN },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    })
    res.body?.cancel().catch(() => {})
  } catch (err) {
    console.error('[process-google-api-queue] scheduleNextRun falhou — heartbeat do cron cobre no próximo minuto:', err)
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  const internalToken = req.headers.get('x-internal-token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const svcClient = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)

  const { data: batch, error: claimErr } = await svcClient.rpc('claim_google_api_requests', { p_batch_size: BATCH_SIZE })
  if (claimErr) {
    console.error('[process-google-api-queue] falha ao capturar lote:', claimErr.message)
    return new Response(JSON.stringify({ error: claimErr.message }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const rows = (batch ?? []) as QueueRow[]
  for (const row of rows) {
    try {
      await processRow(svcClient, row)
    } catch (e) {
      // Achado da revisão de segurança (2026-09-04): sem este try/catch, uma
      // exceção síncrona/rejeição inesperada nas 3 escritas de processRow
      // (ex.: falha de serialização de um `result` grande em jsonb) abortava
      // o loop inteiro — as linhas restantes do lote (já capturadas como
      // 'processing' por claim_google_api_requests) ficavam órfãs até o
      // reclaim de 2min da migration 461, mesmo não tendo nada a ver com a
      // linha que falhou.
      console.error(`[process-google-api-queue] processRow lançou pra linha ${row.id}:`, e instanceof Error ? e.message : String(e))
    }
  }

  // Só conta como "pendente de verdade" o que claim_google_api_requests
  // realmente conseguiria capturar agora — uma linha em backoff
  // (next_attempt_at no futuro) não deveria disparar um reagendamento
  // imediato inútil (achado da revisão de qualidade da Task 3).
  const { count } = await svcClient
    .from('google_api_request_queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`)

  if ((count ?? 0) > 0) {
    await scheduleNextRun()
  }

  return new Response(JSON.stringify({ processed: rows.length, remaining_pending: count ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
