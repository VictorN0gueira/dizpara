import { randomUUID } from 'node:crypto'

// Lógica PURA do nó DizPara para N8N (sem dependência do n8n-workflow, para ser testada sozinha): transforma os parâmetros do nó numa
// requisição à API pública (docs/api/), valida a entrada ANTES de qualquer chamada de rede e traduz o envelope { data, error, meta }.
// Contrato de referência: docs/api/README.md e docs/api/openapi.json (a skill `dizpara-leads` gera a tabela de rotas dele).

export const DEFAULT_BASE_URL = 'https://api.dizpara.com/v1'
export const MAX_PAGE_SIZE = 200 // GET /leads e /campaigns: limit de 1 a 200
const MAX_PAGES_DEFAULT = 1000

/** Erro de entrada do usuário no nó (campo faltando/inválido): nenhuma chamada foi feita. */
export class DizParaInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DizParaInputError'
  }
}

/** Erro devolvido pela API (ou resposta fora do envelope). */
export class DizParaApiError extends Error {
  readonly code: string
  readonly status?: number
  readonly requestId?: string
  readonly details?: unknown
  constructor(args: { code: string; message: string; status?: number; requestId?: string; details?: unknown }) {
    super(args.requestId ? `${args.message} (request_id: ${args.requestId})` : args.message)
    this.name = 'DizParaApiError'
    this.code = args.code
    this.status = args.status
    this.requestId = args.requestId
    this.details = args.details
  }
}

export interface RequestSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  qs?: Record<string, string | number | boolean>
  body?: Record<string, unknown>
  /** A rota gasta cota: exige o header Idempotency-Key (README da API, seção Idempotência). */
  idempotent?: boolean
  /** Listagem por cursor (limit/cursor + meta.has_more/next_cursor). */
  paginated?: boolean
}

type Params = Record<string, unknown>

// ── base URL e caminhos ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Só https (o token viaja no header Authorization), sem credenciais, query nem fragmento; sem barra no fim. */
export function normalizeBaseUrl(raw: string): string {
  const text = (raw ?? '').trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new DizParaInputError('A URL base precisa começar com https:// (ex.: https://api.dizpara.com/v1).')
  }
  if (url.protocol !== 'https:') throw new DizParaInputError('A URL base precisa usar https:// — o token viaja no cabeçalho Authorization.')
  if (url.username || url.password) throw new DizParaInputError('A URL base não pode conter usuário e senha. Use o token da credencial.')
  if (url.search || url.hash) throw new DizParaInputError('A URL base não pode ter parâmetros (?…) nem fragmento (#…).')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Id que vai NO CAMINHO da URL: só letras, números, hífen e sublinhado — `../me`, barra, `?` e `#` mudariam a rota chamada. */
export function safeId(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!SAFE_ID.test(text)) throw new DizParaInputError(`${label} inválido: use apenas letras, números, hífen e sublinhado (até 64 caracteres).`)
  return text
}

// ── pequenos utilitários de corpo/consulta ───────────────────────────────────────────────────────────────────────────────────

export function splitList(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const out: string[] = []
  for (const part of parts) {
    const text = typeof part === 'string' ? part.trim() : ''
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

/** Tira undefined, null, '' e array vazio (mantém 0 e false): campo em branco no nó significa "não enviar". */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && value.trim() === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    out[key] = value
  }
  return out as Partial<T>
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const LEAD_TEXT_FIELDS = ['email', 'phone', 'category', 'address', 'city', 'state', 'website', 'cnpj', 'status', 'notes', 'assigned_to'] as const

/** Corpo de POST/PATCH /leads a partir dos "campos adicionais" do nó. Só entra o que foi preenchido. */
function buildLeadFields(fields: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const key of LEAD_TEXT_FIELDS) body[key] = text(fields[key])
  body.tags = splitList(fields.tags)

  const rating = fields.rating
  if (rating !== undefined && rating !== null && String(rating).trim() !== '') {
    const n = Number(rating)
    if (!Number.isFinite(n)) throw new DizParaInputError('A nota (avaliação) precisa ser um número.')
    body.rating = n
  }
  if (typeof fields.is_favorite === 'boolean') body.is_favorite = fields.is_favorite

  const custom = fields.custom_fields
  if (typeof custom === 'string' && custom.trim() !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(custom)
    } catch {
      throw new DizParaInputError('Os campos personalizados precisam ser um JSON válido (ex.: {"origem":"n8n"}).')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new DizParaInputError('Os campos personalizados precisam ser um objeto JSON ({…}), não uma lista.')
    body.custom_fields = parsed
  } else if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
    body.custom_fields = custom
  }
  return compact(body)
}

const LEAD_FILTERS = ['status', 'tag', 'source', 'q', 'assigned_to', 'is_favorite', 'whatsapp_valid', 'created_after', 'created_before'] as const
const CAMPAIGN_FILTERS = ['status', 'channel', 'campaign_type'] as const

function buildQuery(filters: unknown, allowed: readonly string[]): Record<string, string | number | boolean> {
  const source = asRecord(filters)
  const qs: Record<string, string | number | boolean> = {}
  for (const key of allowed) {
    const value = source[key]
    if (typeof value === 'boolean') qs[key] = value
    else if (typeof value === 'number' && Number.isFinite(value)) qs[key] = value
    else if (typeof value === 'string' && value.trim() !== '') qs[key] = value.trim()
  }
  return qs
}

// ── operação → requisição ────────────────────────────────────────────────────────────────────────────────────────────────────

export function buildRequest(resource: string, operation: string, p: Params): RequestSpec {
  switch (`${resource}.${operation}`) {
    case 'account.get':
      return { method: 'GET', path: '/me' }

    case 'lead.getAll':
      return { method: 'GET', path: '/leads', qs: buildQuery(p.filters, LEAD_FILTERS), paginated: true }
    case 'lead.get':
      return { method: 'GET', path: `/leads/${safeId(p.leadId, 'ID do lead')}` }
    case 'lead.delete':
      return { method: 'DELETE', path: `/leads/${safeId(p.leadId, 'ID do lead')}` }
    case 'lead.create': {
      const name = text(p.name)
      if (!name) throw new DizParaInputError('Informe o nome do lead.')
      return { method: 'POST', path: '/leads', body: { name, ...buildLeadFields(asRecord(p.fields)) }, idempotent: true }
    }
    case 'lead.update': {
      const path = `/leads/${safeId(p.leadId, 'ID do lead')}`
      const body = buildLeadFields(asRecord(p.fields))
      const name = text(asRecord(p.fields).name)
      if (name) body.name = name
      if (Object.keys(body).length === 0) throw new DizParaInputError('Informe pelo menos um campo para atualizar.')
      return { method: 'PATCH', path, body }
    }
    case 'lead.moveStage': {
      const path = `/leads/${safeId(p.leadId, 'ID do lead')}/stage`
      const status = text(p.status)
      if (!status) throw new DizParaInputError('Informe a etapa do funil (ex.: qualificado).')
      return { method: 'PUT', path, body: { status } }
    }
    case 'lead.addTags': {
      const path = `/leads/${safeId(p.leadId, 'ID do lead')}/tags`
      const tags = splitList(p.tags)
      if (tags.length === 0) throw new DizParaInputError('Informe pelo menos uma tag (separe por vírgula).')
      return { method: 'POST', path, body: { tags } }
    }

    case 'leadSearch.search': {
      const query = text(p.query)
      const location = text(p.location)
      if (!query) throw new DizParaInputError('Informe o que buscar (ex.: Dentista).')
      if (!location) throw new DizParaInputError('Informe onde buscar (ex.: Recife - PE).')
      const body: Record<string, unknown> = { query, location }
      if (p.maxResults !== undefined && p.maxResults !== null && p.maxResults !== '') {
        const n = Number(p.maxResults)
        if (!Number.isInteger(n) || n < 1 || n > 500) throw new DizParaInputError('O máximo de resultados precisa ser um inteiro entre 1 e 500.')
        body.max_results = n
      }
      return { method: 'POST', path: '/leads/search', body, idempotent: true }
    }

    case 'campaign.getAll':
      return { method: 'GET', path: '/campaigns', qs: buildQuery(p.filters, CAMPAIGN_FILTERS), paginated: true }
    case 'campaign.dispatch':
      return { method: 'POST', path: `/campaigns/${safeId(p.campaignId, 'ID da campanha')}/dispatch`, idempotent: true }
    case 'campaign.pause':
      return { method: 'POST', path: `/campaigns/${safeId(p.campaignId, 'ID da campanha')}/pause` }
    case 'campaign.resume':
      return { method: 'POST', path: `/campaigns/${safeId(p.campaignId, 'ID da campanha')}/resume` }

    default:
      throw new DizParaInputError(`Operação não suportada: ${resource}.${operation}`)
  }
}

// ── resposta ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Envelope {
  data: unknown
  meta: Record<string, unknown>
}

/** Desembrulha { data, error, meta }. Erro da API vira DizParaApiError; qualquer outra coisa (HTML do Cloudflare num 502…) também vira erro. */
export function unwrapEnvelope(body: unknown, status?: number): Envelope {
  const envelope = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  const hasShape = envelope !== null && 'data' in envelope && 'error' in envelope
  if (!hasShape) {
    const retry = status !== undefined && status >= 500 ? ' Tente novamente em instantes.' : ''
    throw new DizParaApiError({ code: 'unexpected_response', status, message: `Resposta inesperada da API${status ? ` (HTTP ${status})` : ''}.${retry}` })
  }
  const meta = asRecord(envelope.meta)
  const error = envelope.error
  if (error) {
    const e = asRecord(error)
    throw new DizParaApiError({
      code: typeof e.code === 'string' ? e.code : 'api_error',
      message: typeof e.message === 'string' ? e.message : 'A API recusou a requisição.',
      status,
      requestId: typeof meta.request_id === 'string' ? meta.request_id : undefined,
      details: e.details,
    })
  }
  return { data: envelope.data, meta }
}

// ── limite de uso (429) ──────────────────────────────────────────────────────────────────────────────────────────────────────

const RETRY_MAX_ATTEMPTS = 3
const RETRY_CAP_MS = 60_000
const RETRY_MIN_MS = 1_000
const RETRY_BASE_MS = 5_000

function headerValue(headers: Record<string, unknown> | undefined, name: string): unknown {
  if (!headers) return undefined
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
  const value = key ? headers[key] : undefined
  return Array.isArray(value) ? value[0] : value
}

/**
 * Quanto esperar antes de repetir uma requisição, ou null para desistir. SÓ o 429 se repete aqui: a API não processou a requisição, então
 * repetir é seguro. Um 5xx pode ter processado (campanha disparada, cota gasta) — quem decide é o "Retry on Fail" do N8N, que reenvia a
 * MESMA Idempotency-Key. Respeita Retry-After (em segundos); sem ele, recuo exponencial 5 s, 10 s, 20 s; acima de 60 s desiste.
 */
export function retryDelayMs(status: number, headers: Record<string, unknown> | undefined, attempt: number): number | null {
  if (status !== 429 || attempt >= RETRY_MAX_ATTEMPTS) return null
  const raw = headerValue(headers, 'retry-after')
  const seconds = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN
  const wait = Number.isFinite(seconds) && seconds >= 0 ? Math.max(RETRY_MIN_MS, Math.round(seconds * 1000)) : RETRY_BASE_MS * 2 ** attempt
  return wait > RETRY_CAP_MS ? null : wait
}

// ── idempotência ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const KEY_RE = /^[A-Za-z0-9_\-:.]{1,255}$/

const sanitize = (value: string) => value.replace(/[^A-Za-z0-9_\-:.]/g, '_')

/**
 * Chave do header Idempotency-Key. ESTÁVEL para o mesmo item da mesma execução: o retry automático do N8N reenvia a MESMA chave e a API
 * devolve a resposta original sem cobrar a cota de novo (uma chave aleatória por tentativa anularia a proteção). Aceita 1–255 de [A-Za-z0-9_-:.].
 */
export function idempotencyKey(args: { executionId?: string; nodeId: string; itemIndex: number; runIndex?: number; operation: string; override?: string }): string {
  if (args.override !== undefined && args.override.trim() !== '') {
    const custom = args.override.trim()
    if (!KEY_RE.test(custom)) throw new DizParaInputError('Idempotency-Key inválida: use de 1 a 255 caracteres entre letras, números, "_", "-", ":" e ".".')
    return custom
  }
  // execução manual de teste não tem id: aí a chave é aleatória (não há retry a proteger)
  const execution = args.executionId ? sanitize(args.executionId).slice(0, 64) : `manual-${randomUUID()}`
  // runIndex: num Loop Over Items o MESMO nó roda várias vezes na mesma execução, todas com itemIndex 0 — sem ele a 2ª passada reusaria a
  // chave com outro corpo (422 idempotency_key_reused) ou, com corpo igual, receberia a resposta antiga em vez de executar.
  return `n8n:${execution}:${sanitize(args.nodeId).slice(0, 36)}:${args.runIndex ?? 0}:${args.itemIndex}:${sanitize(args.operation).slice(0, 40)}`
}

// ── paginação por cursor ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Page {
  items: unknown[]
  hasMore: boolean
  nextCursor: string | null
}

/** Percorre uma listagem por cursor. `limit` só vale com returnAll = false. Para em cursor repetido/ausente e num teto de páginas. */
export async function collectPages(
  fetchPage: (cursor: string | undefined, pageSize: number) => Promise<Page>,
  opts: { returnAll: boolean; limit: number },
  safety: { maxPages?: number } = {},
): Promise<unknown[]> {
  if (!opts.returnAll && (!Number.isInteger(opts.limit) || opts.limit < 1)) throw new DizParaInputError('O limite precisa ser um inteiro maior que zero.')
  const maxPages = safety.maxPages ?? MAX_PAGES_DEFAULT
  const out: unknown[] = []
  const seen = new Set<string>()
  let cursor: string | undefined

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    const remaining = opts.returnAll ? Number.POSITIVE_INFINITY : opts.limit - out.length
    const page = await fetchPage(cursor, Math.min(MAX_PAGE_SIZE, remaining))
    out.push(...page.items)
    if (!opts.returnAll && out.length >= opts.limit) return out.slice(0, opts.limit)
    if (!page.hasMore) return out
    if (!page.nextCursor || seen.has(page.nextCursor)) {
      throw new DizParaApiError({ code: 'bad_cursor', message: 'A API indicou mais páginas, mas não devolveu um cursor novo. Parei para não repetir a mesma página.' })
    }
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
  throw new DizParaApiError({ code: 'too_many_pages', message: `A listagem passou de ${maxPages} páginas. Use filtros ou um limite menor.` })
}
