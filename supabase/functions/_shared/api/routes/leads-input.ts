// Entrada de dados das rotas de leads: schemas de validação, normalização e
// helpers PUROS (sem tocar no banco) -- tudo que dá pra testar sem cliente
// supabase fica aqui; o acesso a dados mora em leads-db.ts.
//
// Os limites de tamanho/formato espelham o que a UI (LeadFormModal.tsx) aplica
// e, onde a UI não aplica nada (ex.: tamanho de nome), um teto defensivo --
// a API é alcançável por script e não tem o freio do <input maxLength>.

import { s } from '../validate.ts'
import { ApiError } from '../types.ts'

// ─── formatos ────────────────────────────────────────────────────────────────

/** Casa com leads_status_check (migration do pipeline dinâmico): ^[a-z0-9_]{1,40}$. */
export const STATUS_PATTERN = /^[a-z0-9_]{1,40}$/

/** De 8 a 15 dígitos (E.164 tem no máximo 15) e só caracteres de máscara comuns. */
const PHONE_PATTERN = /^(?=(?:\D*\d){8,15}\D*$)[+0-9()\s.\-]+$/

const CNPJ_PATTERN = /^(\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/

const SOURCE_PATTERN = /^[a-z0-9_]{1,40}$/

export const MAX_TAGS_PER_LEAD = 50
export const MAX_TAGS_PER_REQUEST = 20 // mesmo teto de bulk_add_tags (UI)
export const MAX_TAG_LENGTH = 50

export const MAX_NOTE_LENGTH = 2000 // maxLength do textarea de notas da UI
/** Teto SOFT do texto acumulado de notas (a UI limita a 2000 por edição, mas automações anexam sem teto). */
export const MAX_NOTES_TOTAL = 20_000

// ─── schemas ─────────────────────────────────────────────────────────────────

/**
 * Tag nova (entrada). Sem vírgula DE PROPÓSITO: o LeadFormModal da UI guarda as
 * tags como "a, b, c" e re-divide por vírgula ao editar -- uma tag com vírgula
 * viraria duas em silêncio na próxima edição pela tela.
 */
export const tagSchema = s.string({
  min: 1,
  max: MAX_TAG_LENGTH,
  pattern: /^[^,]+$/,
  patternMessage: 'não pode conter vírgula.',
})

/** Tag como filtro/remoção: tolera dado legado (tag antiga com vírgula) que ainda existe no banco. */
export const tagLookupSchema = s.string({ min: 1, max: MAX_TAG_LENGTH })

const nullableText = (max: number) => s.string({ max }).nullable().optional()

// Campos graváveis por POST e PATCH. NUNCA entram aqui: org_id, created_by,
// source, source_id, lead_score, e as colunas unsubscribed_*/consent_*/lgpd_*
// (opt-out e evidência LGPD não são editáveis por integração).
const writableShape = {
  email: s.email().nullable().optional(),
  phone: s.string({
    max: 30,
    pattern: PHONE_PATTERN,
    patternMessage: 'telefone inválido: use de 8 a 15 dígitos (pode ter +, espaços, parênteses e hífen).',
  }).nullable().optional(),
  category: nullableText(100),
  address: nullableText(300),
  city: nullableText(100),
  state: s.string({
    pattern: /^[A-Za-z]{2}$/,
    patternMessage: 'use a sigla do estado com 2 letras (ex.: SP).',
  }).nullable().optional(),
  website: s.url({ max: 500 }).nullable().optional(),
  rating: s.number({ min: 0, max: 5, maxDecimals: 1 }).nullable().optional(),
  cnpj: s.string({
    pattern: CNPJ_PATTERN,
    patternMessage: 'CNPJ inválido: informe 14 dígitos, com ou sem máscara.',
  }).nullable().optional(),
  status: s.string({ max: 40, pattern: STATUS_PATTERN, patternMessage: 'status inválido.' }).optional(),
  tags: s.array(tagSchema, { max: MAX_TAGS_PER_LEAD }).optional(),
  notes: nullableText(MAX_NOTE_LENGTH),
  custom_fields: s.json({ maxBytes: 8192 }).optional(),
  assigned_to: s.uuid().nullable().optional(),
}

export const createLeadSchema = s.object({
  name: s.string({ min: 1, max: 200 }),
  ...writableShape,
})

export const updateLeadSchema = s.object({
  name: s.string({ min: 1, max: 200 }).optional(),
  ...writableShape,
  // Favorito é POR USUÁRIO (tabela lead_favorites, migration 152) -- aqui vale
  // pro dono do token. A coluna leads.is_favorite é morta desde a 152.
  is_favorite: s.boolean().optional(),
})

export const listQuerySchema = s.object({
  limit: s.string().optional(), // validado por parsePage
  cursor: s.string().optional(), // validado por parsePage
  status: s.string({ max: 40, pattern: STATUS_PATTERN, patternMessage: 'status inválido.' }).optional(),
  tag: tagLookupSchema.optional(),
  source: s.string({ max: 40, pattern: SOURCE_PATTERN, patternMessage: 'source inválido.' }).optional(),
  q: s.string({ min: 1, max: 100 }).optional(),
  assigned_to: s.uuid().optional(),
  is_favorite: s.boolean({ coerce: true }).optional(),
  whatsapp_valid: s.boolean({ coerce: true }).optional(),
  created_after: s.datetime().optional(),
  created_before: s.datetime().optional(),
})

export const noteSchema = s.object({ text: s.string({ min: 1, max: MAX_NOTE_LENGTH }) })

export const SCORE_OPERATIONS = ['set', 'increment', 'decrement'] as const
export const scoreSchema = s.object({
  operation: s.enum(SCORE_OPERATIONS),
  // Em 'set' é o NOVO score; em increment/decrement é a quantidade. Sempre 0..100
  // (a RPC aplica ABS() e clampa 0..100; aceitar negativo só confundiria).
  delta: s.integer({ min: 0, max: 100 }),
})

export const addTagsSchema = s.object({
  tag: tagSchema.optional(),
  tags: s.array(tagSchema, { min: 1, max: MAX_TAGS_PER_REQUEST }).optional(),
})

export const replaceTagsSchema = s.object({ tags: s.array(tagSchema, { max: MAX_TAGS_PER_LEAD }) })

export const stageSchema = s.object({
  status: s.string({ max: 40, pattern: STATUS_PATTERN, patternMessage: 'status inválido.' }),
})

// ─── erros de validação manuais (regras que o validador genérico não cobre) ──

export function invalidField(field: string, message: string): ApiError {
  return new ApiError(400, 'invalid_request', 'Um ou mais campos são inválidos.', {
    details: [{ field, message }],
  })
}

// ─── normalização do corpo ───────────────────────────────────────────────────

/** Campos de texto onde "" significa "sem valor" (a UI grava `data.x || null`). */
const BLANK_TO_NULL_KEYS = [
  'email', 'phone', 'category', 'address', 'city', 'state', 'website', 'cnpj', 'notes',
] as const

/**
 * Integrações no-code (Zapier/Make) mandam "" pra campo em branco. A UI trata ""
 * como null; fazemos igual ANTES de validar (a whitelist continua valendo --
 * só os campos de texto acima são convertidos, e só strings vazias/brancas).
 */
export function blankStringsToNull(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body }
  for (const key of BLANK_TO_NULL_KEYS) {
    const value = out[key]
    if (typeof value === 'string' && value.trim() === '') out[key] = null
  }
  return out
}

/** 14 dígitos -> "00.000.000/0001-00" (formato em que a UI e o enriquecimento gravam). */
export function formatCnpj(cnpj: string): string {
  const d = cnpj.replace(/\D/g, '')
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`
}

interface ParsedWritable {
  name?: string
  email?: string | null
  phone?: string | null
  category?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  website?: string | null
  rating?: number | null
  cnpj?: string | null
  status?: string
  tags?: string[]
  notes?: string | null
  assigned_to?: string | null
}

const PLAIN_COLUMNS = [
  'name', 'email', 'phone', 'category', 'address', 'city', 'website', 'rating', 'notes', 'assigned_to',
] as const

/**
 * Colunas de `leads` a gravar, SÓ as que vieram no corpo (PATCH parcial).
 * `custom_fields`, `status`, `tags` e `assigned_to` são tratados pelo handler
 * (precisam de validação contra o banco antes).
 */
export function toLeadColumns(input: ParsedWritable): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of PLAIN_COLUMNS) {
    if (input[key] !== undefined) out[key] = input[key]
  }
  if (input.state !== undefined) out.state = input.state === null ? null : input.state.toUpperCase()
  if (input.cnpj !== undefined) out.cnpj = input.cnpj === null ? null : formatCnpj(input.cnpj)
  return out
}

// ─── tags ────────────────────────────────────────────────────────────────────

/** Remove duplicatas ignorando maiúsculas/minúsculas (como o TagPicker da UI); mantém a 1ª grafia. */
export function uniqueTagsCI(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const tag of tags) {
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
  }
  return out
}

/** Tags de `wanted` que o lead ainda NÃO tem (comparação case-insensitive, como o TagPicker). */
export function tagsMissingFrom(existing: readonly string[], wanted: readonly string[]): string[] {
  const have = new Set(existing.map((t) => t.toLowerCase()))
  return uniqueTagsCI(wanted).filter((t) => !have.has(t.toLowerCase()))
}

/** Tags presentes em `after` e ausentes em `before` (comparação EXATA -- é o que o banco enxerga). */
export function tagsAdded(before: readonly string[], after: readonly string[]): string[] {
  const had = new Set(before)
  return after.filter((t) => !had.has(t))
}

/** Tags presentes em `before` e ausentes em `after`. */
export function tagsRemoved(before: readonly string[], after: readonly string[]): string[] {
  return tagsAdded(after, before)
}

/**
 * Literal de array do Postgres pra `tags=cs.{"..."}` com aspas e escape de
 * `\` e `"`. O `.contains(col, [array])` do supabase-js NÃO aspeia os
 * elementos (`{a,b}`), e uma tag com espaço, aspas ou chave quebraria o filtro.
 */
export function tagContainsLiteral(tag: string): string {
  return `{"${tag.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"}`
}

// ─── busca textual (q) ───────────────────────────────────────────────────────

/**
 * Defesa em profundidade (regra R6 do brief): ANTES de o termo chegar perto de
 * um `.or(...)` do PostgREST, remove os caracteres da gramática de filtro
 * (`,` `(` `)` `*` `"` `\`), colapsa espaços e limita o tamanho. Consequência
 * assumida: buscar "Silva, Souza" procura "Silva Souza" (a vírgula é ignorada).
 * Devolve '' se não sobrou nada.
 */
export function sanitizeSearchTerm(raw: string): string {
  return raw.replace(/[,()*"\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
}

/**
 * Padrão ILIKE `%termo%` JÁ entre aspas duplas (o jeito documentado do PostgREST
 * de neutralizar `.`, `:` e espaço dentro de `.or()`), com `%`, `_` e `\`
 * escapados pra serem literais (buscar "50%" não vira curinga). Mesma técnica
 * de buildOrIlikeTerm da UI (src/shared/lib/postgrestEscape.ts, Fase 27.1).
 * Recebe um termo que JÁ passou por sanitizeSearchTerm.
 */
function quotedIlikePattern(term: string): string {
  const likeEscaped = term.replace(/[\\%_]/g, (c) => `\\${c}`)
  const grammarEscaped = `%${likeEscaped}%`.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `"${grammarEscaped}"`
}

/** Condições do `.or()` da busca `q`: nome, e-mail, telefone (como digitado e só dígitos). */
export function buildSearchOrFilter(term: string): string {
  const pattern = quotedIlikePattern(term)
  const conditions = [`name.ilike.${pattern}`, `email.ilike.${pattern}`, `phone.ilike.${pattern}`]
  const digits = term.replace(/\D/g, '')
  // Só dígitos a partir de 4: "11" casaria com quase todo telefone.
  if (digits.length >= 4) conditions.push(`phone_digits.ilike.${quotedIlikePattern(digits)}`)
  return conditions.join(',')
}

// ─── duplicata (mesma regra do importador de CSV) ────────────────────────────

/** Mesma lista de find_existing_duplicate_keys: perfis sociais não identificam a empresa. */
export const GENERIC_DOMAINS: ReadonlySet<string> = new Set([
  'instagram.com', 'facebook.com', 'fb.com', 'wa.me', 'api.whatsapp.com', 'whatsapp.com',
  'linktr.ee', 'tiktok.com', 'youtube.com', 'twitter.com', 'x.com', 'linkedin.com',
])

export function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '')
}

/** Idêntica ao regexp_replace de find_existing_duplicate_keys / importLeadsBatch.ts. */
export function normalizeDomain(website: string): string {
  return website.toLowerCase().replace(/^https?:\/\/(www\.)?|\/.*$/g, '')
}

/**
 * O domínio vira parte de um padrão ILIKE: só deixa passar o alfabeto de um
 * hostname (sem `_`, que é curinga, nem `%`, aspas, vírgula ou parêntese).
 * Hostname fora disso (raríssimo) simplesmente não participa da checagem de duplicata.
 */
export function isQueryableDomain(domain: string): boolean {
  return /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain) && domain.includes('.')
}

// ─── campos personalizados ───────────────────────────────────────────────────

export interface CustomFieldDef {
  key: string
  field_type: 'text' | 'number' | 'date' | 'boolean' | 'select'
  options: string[] | null
}

const MAX_CUSTOM_TEXT = 1000

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

/** Mensagem de erro (ou null se ok) pra um valor de campo personalizado já não-vazio. */
function customFieldProblem(def: CustomFieldDef, value: unknown): string | null {
  switch (def.field_type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'deve ser um número.'
    case 'boolean':
      return typeof value === 'boolean' ? null : 'deve ser verdadeiro ou falso.'
    case 'date':
      return typeof value === 'string' && isValidIsoDate(value) ? null : 'deve ser uma data no formato AAAA-MM-DD.'
    case 'select': {
      if (typeof value !== 'string') return 'deve ser um texto.'
      const options = def.options ?? []
      return options.length === 0 || options.includes(value) ? null : `deve ser uma das opções: ${options.join(', ')}.`
    }
    default:
      if (typeof value !== 'string') return 'deve ser um texto.'
      return value.length <= MAX_CUSTOM_TEXT ? null : `deve ter no máximo ${MAX_CUSTOM_TEXT} caracteres.`
  }
}

export interface CustomFieldChanges {
  /** Chaves a gravar (já validadas contra a definição). */
  set: Record<string, unknown>
  /** Chaves a remover ("" ou null, igual a UI que ignora valor vazio). */
  remove: string[]
}

/**
 * Valida `custom_fields` contra as definições da ORG (lead_custom_field_definitions):
 * chave desconhecida é erro (a UI só grava chaves definidas) e cada valor
 * precisa ter o tipo da definição. null/"" = remover o campo.
 */
export function validateCustomFields(
  input: Record<string, unknown>,
  defs: readonly CustomFieldDef[],
): CustomFieldChanges {
  const byKey = new Map(defs.map((d) => [d.key, d]))
  const issues: Array<{ field: string; message: string }> = []
  const set: Record<string, unknown> = {}
  const remove: string[] = []

  for (const [key, value] of Object.entries(input)) {
    const field = `custom_fields.${key}`
    const def = byKey.get(key)
    if (!def) {
      issues.push({ field, message: 'campo personalizado não definido nesta organização.' })
      continue
    }
    if (value === null || value === '') {
      remove.push(key)
      continue
    }
    const problem = customFieldProblem(def, value)
    if (problem) issues.push({ field, message: problem })
    else set[key] = value
  }

  if (issues.length > 0) {
    throw new ApiError(400, 'invalid_request', 'Um ou mais campos são inválidos.', { details: issues })
  }
  return { set, remove }
}

/** Resultado final de custom_fields: o que já existia, mais `set`, menos `remove` (sem mutar os originais). */
export function applyCustomFieldChanges(
  current: Record<string, unknown>,
  changes: CustomFieldChanges,
): Record<string, unknown> {
  const removed = new Set(changes.remove)
  const kept = Object.entries(current).filter(([key]) => !removed.has(key))
  return { ...Object.fromEntries(kept), ...changes.set }
}

// ─── timestamp de nota ───────────────────────────────────────────────────────

/** Mesmo formato do actionAddNote do trigger-processor: "[02/10/2026, 14:30] texto" (America/Sao_Paulo). */
export function formatNoteEntry(text: string, now: Date = new Date()): string {
  const timestamp = now.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return `[${timestamp}] ${text}`
}
