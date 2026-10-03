// Validação de calendário REAL para timestamps ISO 8601 vindos do cliente (filtros created_after/before,
// cursor de paginação, campos datetime).
//
// Por que existe: `Date.parse` aceita "2026-02-30" (e desloca pra 02/03 em silêncio) e `new Date('0000-...')`
// vira uma data que o Postgres recusa ("year 0 is invalid") -- e o 22008 voltava como 500 internal_error
// (QA ao vivo, 2026-10-03). Aqui a data é conferida campo a campo ANTES de qualquer consulta.

// A HORA é obrigatória (contrato antigo do `datetime()`: "só a data é recusada"); só o fuso é opcional.
const ISO_PARTS = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?\s*(?:Z|([+-])(\d{2}):?(\d{2}))?$/i

// O Postgres só aceita deslocamento de fuso até ±15:59 (MAX_TZDISP_HOUR); acima disso levanta 22009.
const MAX_TZ_OFFSET_HOUR = 15

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** true só se `text` é uma data/hora ISO 8601 com campos que existem no calendário (ano 0001..9999). */
export function isRealIsoTimestamp(text: string): boolean {
  const m = ISO_PARTS.exec(text.trim())
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false
  const [hour, minute] = [Number(m[4]), Number(m[5])]
  const second = m[6] === undefined ? 0 : Number(m[6])
  if (hour > 23 || minute > 59 || second > 59) return false
  if (m[8] !== undefined && (Number(m[8]) > MAX_TZ_OFFSET_HOUR || Number(m[9]) > 59)) return false
  const ms = Date.parse(text)
  if (Number.isNaN(ms)) return false
  // O ano que vale pro banco é o do instante em UTC: "0001-01-01T00:00:00+05:00" é ano 0 (22008) e
  // "9999-12-31T23:59:59-05:00" já é ano 10000.
  const utcYear = new Date(ms).getUTCFullYear()
  return utcYear >= 1 && utcYear <= 9999
}
