// src/shared/lib/recurrence.ts
//
// Lógica pura de recorrência para o wizard (prévia dos próximos disparos,
// descrição em PT-BR). O cálculo AUTORITATIVO acontece no backend
// (campaign_schedule_next_run, migration 450) -- este arquivo existe só pra
// dar feedback imediato na UI sem round-trip. Mantenha a aritmética em
// getFullYear/getMonth/getDate/getHours (getters locais), NUNCA via
// toISOString() -- este repo já teve um bug real de +3h BRT por isso
// (ver CampaignCreateModal.tsx, toLocalDatetimeValue).

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly'

export interface RecurrenceRule {
  freq: RecurrenceFreq
  intervalN: number
  byWeekday?: number   // 0=Dom ... 6=Sáb, igual Date#getDay()
  byMonthday?: number  // 1-31
  atTime: string       // 'HH:mm'
}

const WEEKDAY_NAMES = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
// "todo X" vs "toda X" -- concordância de gênero em PT-BR
const WEEKDAY_MASCULINE = new Set([0, 6]) // domingo, sábado

function lastDayOfMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate()
}

function atTimeParts(atTime: string): { h: number; m: number } {
  const [h, m] = atTime.split(':').map(Number)
  return { h, m }
}

function setTime(d: Date, atTime: string): Date {
  const { h, m } = atTimeParts(atTime)
  const next = new Date(d)
  next.setHours(h, m, 0, 0)
  return next
}

/** Calcula as N próximas ocorrências a partir de `from`, localmente (aproximação de UI). */
export function nextOccurrences(rule: RecurrenceRule, from: Date, count: number): Date[] {
  const out: Date[] = []
  let cursor = new Date(from)

  while (out.length < count) {
    let candidate: Date

    if (rule.freq === 'daily') {
      candidate = setTime(cursor, rule.atTime)
      if (candidate <= cursor) {
        candidate = new Date(candidate)
        candidate.setDate(candidate.getDate() + rule.intervalN)
      }
    } else if (rule.freq === 'weekly') {
      const targetDow = rule.byWeekday ?? cursor.getDay()
      const diff = (targetDow - cursor.getDay() + 7) % 7
      candidate = setTime(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + diff), rule.atTime)
      if (candidate <= cursor) {
        candidate = new Date(candidate)
        candidate.setDate(candidate.getDate() + 7 * rule.intervalN)
      }
    } else {
      const dom = rule.byMonthday ?? cursor.getDate()
      const year = cursor.getFullYear()
      const month = cursor.getMonth()
      const clampedDom = Math.min(dom, lastDayOfMonth(year, month))
      candidate = setTime(new Date(year, month, clampedDom), rule.atTime)
      if (candidate <= cursor) {
        const nextMonth = month + rule.intervalN
        const nextYear = year + Math.floor(nextMonth / 12)
        const nextMonthIdx = ((nextMonth % 12) + 12) % 12
        const nextClampedDom = Math.min(dom, lastDayOfMonth(nextYear, nextMonthIdx))
        candidate = setTime(new Date(nextYear, nextMonthIdx, nextClampedDom), rule.atTime)
      }
    }

    out.push(candidate)
    cursor = candidate
  }

  return out
}

/** Descrição em PT-BR com concordância de gênero para o dia da semana. */
export function describeRecurrence(rule: RecurrenceRule): string {
  const { atTime } = rule

  if (rule.freq === 'daily') {
    return rule.intervalN === 1
      ? `Todo dia às ${atTime}`
      : `A cada ${rule.intervalN} dias às ${atTime}`
  }

  if (rule.freq === 'weekly') {
    const dow = rule.byWeekday ?? 1
    const name = WEEKDAY_NAMES[dow]
    const article = WEEKDAY_MASCULINE.has(dow) ? 'Todo' : 'Toda'
    if (rule.intervalN === 1) {
      return `${article} ${name} às ${atTime}`
    }
    return `A cada ${rule.intervalN} semanas, ${WEEKDAY_MASCULINE.has(dow) ? 'no' : 'na'} ${name}, às ${atTime}`
  }

  // monthly
  const dom = rule.byMonthday ?? 1
  const base = rule.intervalN === 1
    ? `Todo mês no dia ${dom} às ${atTime}`
    : `A cada ${rule.intervalN} meses no dia ${dom} às ${atTime}`
  return dom > 28 ? `${base} · meses mais curtos usam o último dia` : base
}

/** Estimativa de ocorrências por ciclo de 30 dias -- usada na previsão de cota de WhatsApp. */
export function estimateOccurrencesPerCycle(rule: RecurrenceRule): number {
  const CYCLE_DAYS = 30
  if (rule.freq === 'daily') return Math.round(CYCLE_DAYS / rule.intervalN)
  if (rule.freq === 'weekly') return Math.round(CYCLE_DAYS / (7 * rule.intervalN))
  return Math.round(CYCLE_DAYS / (30 * rule.intervalN)) || 1
}

/** Deriva a regra padrão a partir da data-âncora escolhida no calendário (zero-config). */
export function defaultsFromAnchor(freq: RecurrenceFreq, anchor: Date): RecurrenceRule {
  const atTime = `${String(anchor.getHours()).padStart(2, '0')}:${String(anchor.getMinutes()).padStart(2, '0')}`
  return {
    freq,
    intervalN: 1,
    atTime,
    byWeekday: freq === 'weekly' ? anchor.getDay() : undefined,
    byMonthday: freq === 'monthly' ? anchor.getDate() : undefined,
  }
}
