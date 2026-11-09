// Validador mínimo (sem dependência nova) pro corpo/query da API pública.
//
// Princípios:
//   - WHITELIST: `s.object({...}).parse(body)` rejeita campo desconhecido com
//     400 -- evita mass-assignment (cliente mandando org_id, created_by,
//     lead_score, status interno...) e ajuda quem integra a achar o typo.
//   - Erro agregado: devolve TODOS os campos inválidos de uma vez
//     (`error.details = [{field, message}]`), não só o primeiro.
//   - Strings rejeitam caracteres de controle (exceto \n \r \t): o NUL (\u0000)
//     derruba INSERT em coluna text/jsonb do Postgres com erro 500.
//   - Nada é "corrigido" em silêncio além de `trim` de strings (opt-out com
//     `{ trim: false }`).

import { ApiError } from './types.ts'
import { isRealIsoTimestamp } from './timestamps.ts'
import { isBlockedWebhookUrl } from './url-guard.ts'

export interface Issue {
  field: string
  message: string
}

type Run<T> = (value: unknown, path: string, issues: Issue[]) => T | undefined

export interface Schema<T> {
  readonly _type?: T
  readonly isOptional: boolean
  readonly run: Run<T>
  optional(): Schema<T | undefined>
  nullable(): Schema<T | null>
}

export type Infer<S> = S extends Schema<infer T> ? T : never

function make<T>(run: Run<T>, isOptional = false): Schema<T> {
  return {
    isOptional,
    run,
    optional(): Schema<T | undefined> {
      return make<T | undefined>((v, p, i) => (v === undefined ? undefined : run(v, p, i)), true)
    },
    nullable(): Schema<T | null> {
      return make<T | null>((v, p, i) => (v === null ? null : run(v, p, i)), isOptional)
    },
  }
}

// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface StringOpts {
  min?: number
  max?: number
  trim?: boolean
  pattern?: RegExp
  patternMessage?: string
}

function string(opts: StringOpts = {}): Schema<string> {
  const trim = opts.trim ?? true
  return make<string>((value, path, issues) => {
    if (typeof value !== 'string') {
      issues.push({ field: path, message: 'deve ser um texto.' })
      return undefined
    }
    const text = trim ? value.trim() : value
    if (CONTROL_CHARS.test(text)) {
      issues.push({ field: path, message: 'contém caracteres de controle inválidos.' })
      return undefined
    }
    if (opts.min !== undefined && text.length < opts.min) {
      issues.push({ field: path, message: opts.min <= 1 ? 'não pode ser vazio.' : `deve ter ao menos ${opts.min} caracteres.` })
      return undefined
    }
    if (opts.max !== undefined && text.length > opts.max) {
      issues.push({ field: path, message: `deve ter no máximo ${opts.max} caracteres.` })
      return undefined
    }
    if (opts.pattern && !opts.pattern.test(text)) {
      issues.push({ field: path, message: opts.patternMessage ?? 'formato inválido.' })
      return undefined
    }
    return text
  })
}

function email(opts: { max?: number } = {}): Schema<string> {
  return string({ max: opts.max ?? 254, pattern: EMAIL_RE, patternMessage: 'e-mail inválido.' })
}

/**
 * URL http(s) absoluta, sem credenciais embutidas (user:pass@).
 * `publicHostOnly`: recusa host privado/reservado/interno (IP literal em qualquer
 * grafia, localhost, .internal, rótulo único) -- usado nas URLs de webhook de saída.
 */
function url(opts: { max?: number; httpsOnly?: boolean; publicHostOnly?: boolean } = {}): Schema<string> {
  const base = string({ max: opts.max ?? 2048 })
  return make<string>((value, path, issues) => {
    const text = base.run(value, path, issues)
    if (text === undefined) return undefined
    // new URL() DESCARTA \t \r \n ao parsear, mas o texto cru é o que se grava (e vira href/Location):
    // "https://x.com/a\r\nSet-Cookie: ..." passava (QA 2026-10-03). string() deixa passar \t\n\r de propósito
    // (texto livre); numa URL nenhum deles é válido.
    if (/[\t\r\n]/.test(text)) {
      issues.push({ field: path, message: 'não pode conter quebra de linha nem tabulação.' })
      return undefined
    }
    try {
      const parsed = new URL(text)
      const protocolOk = opts.httpsOnly
        ? parsed.protocol === 'https:'
        : parsed.protocol === 'https:' || parsed.protocol === 'http:'
      // `new URL` também aceita `https:exemplo.com`, `https:/exemplo.com` e `http:\\exemplo.com`, e o texto cru é o que se grava: o CHECK
      // `^https?://` do banco (migration 633) recusaria e a API devolveria um 400 genérico. Exige a forma com `//` logo na entrada.
      if (!protocolOk || !/^https?:\/\//i.test(text) || parsed.username || parsed.password) throw new Error('url inválida')
      if (opts.publicHostOnly && isBlockedWebhookUrl(text)) {
        issues.push({
          field: path,
          message: 'o endereço não pode ser privado, interno ou reservado (localhost, IP de rede local etc.): use um domínio público acessível pela internet.',
        })
        return undefined
      }
      return text
    } catch {
      issues.push({
        field: path,
        message: opts.httpsOnly
          ? 'deve ser uma URL https:// válida, sem usuário/senha.'
          : 'deve ser uma URL http(s) válida, sem usuário/senha.',
      })
      return undefined
    }
  })
}

function uuid(): Schema<string> {
  return string({ pattern: UUID_RE, patternMessage: 'deve ser um UUID válido.' })
}

export interface NumberOpts {
  min?: number
  max?: number
  /** true: aceita string numérica ("42") -- útil pra query string. */
  coerce?: boolean
  /**
   * Máximo de casas decimais. Recusa em vez de arredondar: `leads.rating` é numeric(2,1) e o Postgres
   * arredondava 4.55 para 4.6 em silêncio (o valor gravado não era o enviado; QA 2026-10-03).
   */
  maxDecimals?: number
}

function number(opts: NumberOpts = {}): Schema<number> {
  return make<number>((value, path, issues) => {
    let n: number | undefined
    if (typeof value === 'number') n = value
    else if (opts.coerce && typeof value === 'string' && value.trim() !== '') n = Number(value)
    if (n === undefined || !Number.isFinite(n)) {
      issues.push({ field: path, message: 'deve ser um número.' })
      return undefined
    }
    if (opts.min !== undefined && n < opts.min) {
      issues.push({ field: path, message: `deve ser no mínimo ${opts.min}.` })
      return undefined
    }
    if (opts.max !== undefined && n > opts.max) {
      issues.push({ field: path, message: `deve ser no máximo ${opts.max}.` })
      return undefined
    }
    if (opts.maxDecimals !== undefined && Math.abs(n * 10 ** opts.maxDecimals - Math.round(n * 10 ** opts.maxDecimals)) > 1e-9) {
      issues.push({
        field: path,
        message: opts.maxDecimals === 1 ? 'deve ter no máximo 1 casa decimal.' : `deve ter no máximo ${opts.maxDecimals} casas decimais.`,
      })
      return undefined
    }
    return n
  })
}

function integer(opts: NumberOpts = {}): Schema<number> {
  const base = number(opts)
  return make<number>((value, path, issues) => {
    const n = base.run(value, path, issues)
    if (n === undefined) return undefined
    if (!Number.isInteger(n)) {
      issues.push({ field: path, message: 'deve ser um número inteiro.' })
      return undefined
    }
    return n
  })
}

function boolean(opts: { coerce?: boolean } = {}): Schema<boolean> {
  return make<boolean>((value, path, issues) => {
    if (typeof value === 'boolean') return value
    if (opts.coerce && (value === 'true' || value === 'false')) return value === 'true'
    issues.push({ field: path, message: 'deve ser verdadeiro ou falso.' })
    return undefined
  })
}

/** Data/hora ISO 8601 (ex.: 2026-10-02T14:30:00Z). Devolve o ISO normalizado (UTC). */
function datetime(): Schema<string> {
  const base = string({ max: 40 })
  return make<string>((value, path, issues) => {
    const text = base.run(value, path, issues)
    if (text === undefined) return undefined
    if (!isRealIsoTimestamp(text)) {
      issues.push({ field: path, message: 'deve ser uma data/hora ISO 8601 válida (ex.: 2026-10-02T14:30:00Z).' })
      return undefined
    }
    return new Date(text).toISOString()
  })
}

function enumOf<const V extends readonly string[]>(values: V): Schema<V[number]> {
  return make<V[number]>((value, path, issues) => {
    if (typeof value === 'string' && (values as readonly string[]).includes(value)) return value as V[number]
    issues.push({ field: path, message: `deve ser um de: ${values.join(', ')}.` })
    return undefined
  })
}

function array<T>(item: Schema<T>, opts: { min?: number; max?: number; unique?: boolean } = {}): Schema<T[]> {
  return make<T[]>((value, path, issues) => {
    if (!Array.isArray(value)) {
      issues.push({ field: path, message: 'deve ser uma lista.' })
      return undefined
    }
    if (opts.min !== undefined && value.length < opts.min) {
      issues.push({ field: path, message: `deve ter ao menos ${opts.min} item(ns).` })
      return undefined
    }
    if (opts.max !== undefined && value.length > opts.max) {
      issues.push({ field: path, message: `deve ter no máximo ${opts.max} item(ns).` })
      return undefined
    }
    const before = issues.length
    const out: T[] = []
    value.forEach((entry, idx) => {
      const parsed = item.run(entry, `${path}[${idx}]`, issues)
      if (parsed !== undefined) out.push(parsed)
    })
    if (issues.length > before) return undefined
    return opts.unique ? Array.from(new Set(out)) : out
  })
}

/**
 * Objeto JSON livre (ex.: custom_fields), com teto de tamanho: sem NUL e sem
 * chaves de protótipo (__proto__/constructor/prototype).
 */
function json(opts: { maxBytes?: number } = {}): Schema<Record<string, unknown>> {
  const maxBytes = opts.maxBytes ?? 16_384
  return make<Record<string, unknown>>((value, path, issues) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      issues.push({ field: path, message: 'deve ser um objeto.' })
      return undefined
    }
    const text = JSON.stringify(value)
    if (text.length > maxBytes) {
      issues.push({ field: path, message: `é grande demais (máx ${maxBytes} caracteres).` })
      return undefined
    }
    // JSON.stringify escapa o NUL como \u0000 -- é nesse texto que se procura.
    if (/\\u0000/.test(text)) {
      issues.push({ field: path, message: 'contém caracteres inválidos.' })
      return undefined
    }
    if (/"(__proto__|constructor|prototype)"\s*:/.test(text)) {
      issues.push({ field: path, message: 'contém chave não permitida.' })
      return undefined
    }
    return value as Record<string, unknown>
  })
}

type Shape = Record<string, Schema<unknown>>
type OptionalKeys<S extends Shape> = { [K in keyof S]: undefined extends Infer<S[K]> ? K : never }[keyof S]
export type ObjectOut<S extends Shape> =
  & { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> }
  & { [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined> }

export interface ObjectSchema<S extends Shape> extends Schema<ObjectOut<S>> {
  /** Lança ApiError(400) com todas as violações. */
  parse(value: unknown): ObjectOut<S>
}

function object<S extends Shape>(shape: S): ObjectSchema<S> {
  const run: Run<ObjectOut<S>> = (value, path, issues) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      issues.push({ field: path || '(corpo)', message: 'deve ser um objeto.' })
      return undefined
    }
    const input = value as Record<string, unknown>
    const before = issues.length
    for (const key of Object.keys(input)) {
      if (!Object.prototype.hasOwnProperty.call(shape, key)) {
        issues.push({ field: path ? `${path}.${key}` : key, message: 'campo desconhecido.' })
      }
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(shape)) {
      const field = shape[key]
      const raw = input[key]
      const fieldPath = path ? `${path}.${key}` : key
      if (raw === undefined) {
        if (!field.isOptional) issues.push({ field: fieldPath, message: 'campo obrigatório.' })
        continue
      }
      const parsed = field.run(raw, fieldPath, issues)
      if (parsed !== undefined) out[key] = parsed
    }
    return issues.length > before ? undefined : (out as ObjectOut<S>)
  }
  const base = make<ObjectOut<S>>(run)
  return {
    ...base,
    parse(value: unknown): ObjectOut<S> {
      const issues: Issue[] = []
      const result = run(value, '', issues)
      if (issues.length > 0 || result === undefined) {
        throw new ApiError(400, 'invalid_request', 'Um ou mais campos são inválidos.', { details: issues })
      }
      return result
    },
  }
}

export const s = {
  string,
  email,
  url,
  uuid,
  number,
  integer,
  boolean,
  datetime,
  enum: enumOf,
  array,
  json,
  object,
}
