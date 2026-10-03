// Envelope de resposta, leitura segura de corpo e paginação por cursor do
// gateway da API pública.
//
// Formato de TODA resposta (sucesso ou erro) -- previsível pra N8N/Make/Postman:
//   sucesso: { "data": <qualquer>, "error": null,  "meta": { "request_id": "...", ... } }
//   erro:    { "data": null, "error": { "code": "...", "message": "...", "details"?: ... }, "meta": { "request_id": "..." } }

import { isRealIsoTimestamp } from './timestamps.ts'
import { ApiError, type ApiResult } from './types.ts'

/** Teto do corpo de qualquer request (1 MB). Lido em stream: não confia em Content-Length. */
export const MAX_BODY_BYTES = 1_048_576

// ─── helpers de resultado (o que os handlers devolvem) ───────────────────────

export function ok(data: unknown, meta?: Record<string, unknown>): ApiResult {
  return { status: 200, data, meta }
}

export function created(data: unknown, meta?: Record<string, unknown>): ApiResult {
  return { status: 201, data, meta }
}

/** 202: aceito e processado em segundo plano (ex.: disparo de campanha). */
export function accepted(data: unknown, meta?: Record<string, unknown>): ApiResult {
  return { status: 202, data, meta }
}

/**
 * DELETE devolve 200 com corpo (não 204): ferramentas no-code (N8N/Make) tratam
 * melhor uma resposta com corpo, e o cliente confirma QUAL id foi removido.
 */
export function deleted(id: string, extra?: Record<string, unknown>): ApiResult {
  return { status: 200, data: { id, deleted: true, ...extra } }
}

export function list(items: unknown[], page: { nextCursor: string | null }, meta?: Record<string, unknown>): ApiResult {
  return {
    status: 200,
    data: items,
    meta: { has_more: page.nextCursor !== null, next_cursor: page.nextCursor, ...meta },
  }
}

// ─── resposta HTTP ────────────────────────────────────────────────────────────

const BASE_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

export function newRequestId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return 'req_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function buildResponse(
  result: ApiResult,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const body = JSON.stringify({
    data: result.data ?? null,
    error: null,
    meta: { request_id: requestId, ...(result.meta ?? {}) },
  })
  return new Response(body, {
    status: result.status,
    headers: { ...BASE_HEADERS, 'X-Request-Id': requestId, ...extraHeaders, ...(result.headers ?? {}) },
  })
}

export function buildErrorResponse(
  err: ApiError,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const body = JSON.stringify({
    data: null,
    error: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
    meta: { request_id: requestId },
  })
  return new Response(body, {
    status: err.status,
    headers: { ...BASE_HEADERS, 'X-Request-Id': requestId, ...extraHeaders, ...(err.headers ?? {}) },
  })
}

// ─── corpo ────────────────────────────────────────────────────────────────────

/**
 * Lê o corpo contando bytes REAIS, abortando ao ultrapassar o teto (um request
 * com Transfer-Encoding: chunked, ou sem Content-Length, não consegue driblar --
 * mesma lição do readBodyLimited de submit-capture-form, Fase 8 da mega-auditoria).
 */
export async function readBodyText(req: Request, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, 'payload_too_large', `Corpo maior que o limite de ${Math.round(maxBytes / 1024)} KB.`)
  }
  const reader = req.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new ApiError(413, 'payload_too_large', `Corpo maior que o limite de ${Math.round(maxBytes / 1024)} KB.`)
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** Corpo vazio -> {}. JSON inválido ou não-objeto (array, string, null...) -> 400. */
// Teto de aninhamento do corpo. Nenhum campo da API passa de ~4 níveis; ~6000 níveis (36 KB) derrubavam
// o handler com RangeError (recursão do validador/serializador) e voltavam como 500 (QA ao vivo, 2026-10-03).
export const MAX_JSON_DEPTH = 32

// Surrogate UTF-16 SOLTO (\ud800 sem par): JSON.parse aceita, o Postgres recusa em text/jsonb (22P05) e
// o erro voltava como 500. Par válido (emoji) passa.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** Percorre o JSON já parseado SEM recursão (pilha explícita) e recusa aninhamento demais e Unicode inválido. */
function assertSafeJson(root: unknown): void {
  const stack: Array<[unknown, number]> = [[root, 1]]
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number]
    if (typeof node === 'string') {
      if (LONE_SURROGATE.test(node)) {
        throw new ApiError(400, 'invalid_request', 'O corpo contém texto Unicode inválido (surrogate UTF-16 solto).')
      }
      continue
    }
    if (node === null || typeof node !== 'object') continue
    if (depth > MAX_JSON_DEPTH) {
      throw new ApiError(400, 'invalid_request', `O corpo está aninhado demais (máximo ${MAX_JSON_DEPTH} níveis).`)
    }
    if (Array.isArray(node)) {
      for (const item of node) stack.push([item, depth + 1])
      continue
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (LONE_SURROGATE.test(key)) {
        throw new ApiError(400, 'invalid_request', 'O corpo contém texto Unicode inválido (surrogate UTF-16 solto).')
      }
      stack.push([value, depth + 1])
    }
  }
}

export function parseJsonObject(raw: string): Record<string, unknown> {
  if (raw.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'invalid_request', 'O corpo da requisição não é um JSON válido.')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(400, 'invalid_request', 'O corpo da requisição deve ser um objeto JSON.')
  }
  assertSafeJson(parsed)
  return parsed as Record<string, unknown>
}

// ─── paginação por cursor (keyset em created_at desc, id desc) ───────────────

export const DEFAULT_PAGE_LIMIT = 50
export const MAX_PAGE_LIMIT = 200

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Estritos DE PROPÓSITO: o cursor é interpolado numa string de filtro `.or()` do
// PostgREST (vírgulas e parênteses têm significado ali). Só passa o que bate
// com o formato exato de timestamptz/uuid -- nada de caractere livre do cliente.
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/

export interface PageCursor {
  createdAt: string
  id: string
}

export interface PageParams {
  limit: number
  cursor: PageCursor | null
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

function b64urlEncode(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlDecode(text: string): string {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  return atob(padded)
}

export function encodeCursor(createdAt: string, id: string): string {
  return b64urlEncode(JSON.stringify({ c: createdAt, i: id }))
}

export function decodeCursor(raw: string): PageCursor {
  try {
    const parsed = JSON.parse(b64urlDecode(raw)) as { c?: unknown; i?: unknown }
    if (
      typeof parsed.c === 'string' && typeof parsed.i === 'string' && TS_RE.test(parsed.c) &&
      isRealIsoTimestamp(parsed.c) && UUID_RE.test(parsed.i)
    ) {
      return { createdAt: parsed.c, id: parsed.i }
    }
  } catch {
    // cai no erro abaixo
  }
  throw new ApiError(400, 'invalid_request', 'Cursor de paginação inválido.')
}

export function parsePage(
  query: URLSearchParams,
  opts: { defaultLimit?: number; maxLimit?: number } = {},
): PageParams {
  const maxLimit = opts.maxLimit ?? MAX_PAGE_LIMIT
  const defaultLimit = opts.defaultLimit ?? DEFAULT_PAGE_LIMIT
  const rawLimit = query.get('limit')
  let limit = defaultLimit
  if (rawLimit !== null) {
    if (!/^\d{1,4}$/.test(rawLimit)) {
      throw new ApiError(400, 'invalid_request', `limit deve ser um inteiro entre 1 e ${maxLimit}.`)
    }
    limit = Number(rawLimit)
    if (limit < 1 || limit > maxLimit) {
      throw new ApiError(400, 'invalid_request', `limit deve ser um inteiro entre 1 e ${maxLimit}.`)
    }
  }
  const rawCursor = query.get('cursor')
  return { limit, cursor: rawCursor ? decodeCursor(rawCursor) : null }
}

/**
 * Filtro keyset pra `.or()` (ordenação created_at desc, id desc): linhas
 * ESTRITAMENTE depois do cursor. Só use com um PageCursor vindo de decodeCursor.
 */
export function keysetOrFilter(cursor: PageCursor): string {
  return `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`
}

/**
 * Recebe as linhas buscadas com `limit + 1`: devolve só `limit` e o cursor da
 * próxima página (ou null se acabou).
 */
export function pageResult<T extends { id: string; created_at: string }>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null }
  const items = rows.slice(0, limit)
  const last = items[items.length - 1]
  return { items, nextCursor: encodeCursor(last.created_at, last.id) }
}
