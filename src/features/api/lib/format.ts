import { formatDistance } from 'date-fns'
import { ptBR } from 'date-fns/locale'

// Formatação de datas e estados visuais da tela de API. Funções puras (o `now` é
// injetável) pra serem testáveis sem relógio falso.

const DAY_MS = 24 * 60 * 60 * 1000

/** Dias restantes dentro dos quais a expiração vira aviso âmbar. */
export const EXPIRY_WARNING_DAYS = 7

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/** "há 3 dias", "em 2 horas". Vazio/inválido -> null (a UI escolhe o texto, ex.: "Nunca"). */
export function formatRelative(iso: string | null | undefined, now: Date = new Date()): string | null {
  const date = parse(iso)
  if (!date) return null
  return formatDistance(date, now, { addSuffix: true, locale: ptBR })
}

/** "02/10/2026 14:03" no fuso do navegador. */
export function formatAbsolute(iso: string | null | undefined): string {
  const date = parse(iso)
  if (!date) return '—'
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date)
}

export type ExpiryState = 'never' | 'ok' | 'soon' | 'expired'

export interface ExpiryInfo {
  state: ExpiryState
  /** Texto curto pra exibir: "Sem expiração", "Expira em 12 dias", "Expirou há 2 dias". */
  label: string
}

export function expiryInfo(expiresAt: string | null, now: Date = new Date()): ExpiryInfo {
  const date = parse(expiresAt)
  if (!date) return { state: 'never', label: 'Sem expiração' }
  const relative = formatDistance(date, now, { addSuffix: true, locale: ptBR })
  if (date.getTime() <= now.getTime()) return { state: 'expired', label: `Expirou ${relative}` }
  const daysLeft = (date.getTime() - now.getTime()) / DAY_MS
  return { state: daysLeft <= EXPIRY_WARNING_DAYS ? 'soon' : 'ok', label: `Expira ${relative}` }
}

/** Tentativas de entrega no formato "n/max" (ex.: "2/6"). */
export function attemptsLabel(attempts: number, maxAttempts: number): string {
  return `${attempts}/${maxAttempts}`
}

/** JSON indentado pra exibição (sempre como texto escapado, nunca como HTML). */
export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return 'Não foi possível exibir o conteúdo.'
  }
}
