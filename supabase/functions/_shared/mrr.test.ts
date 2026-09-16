import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { normalizeToMonthlyCents, normalizeInvoiceToMonthlyCents } from './mrr.ts'

Deno.test('normalizeToMonthlyCents - mensal simples', () => {
  assertEquals(normalizeToMonthlyCents(8700, 1, 'month', 1), 8700)
})

Deno.test('normalizeToMonthlyCents - anual vira 1/12', () => {
  assertEquals(normalizeToMonthlyCents(93600, 1, 'year', 1), 7800)
})

Deno.test('normalizeToMonthlyCents - semanal vira *52/12', () => {
  assertEquals(normalizeToMonthlyCents(1000, 1, 'week', 1), Math.round((1000 * 52) / 12))
})

Deno.test('normalizeToMonthlyCents - diario vira *365/12', () => {
  assertEquals(normalizeToMonthlyCents(100, 1, 'day', 1), Math.round((100 * 365) / 12))
})

Deno.test('normalizeToMonthlyCents - respeita quantity e interval_count', () => {
  // 2 assentos, cobrado a cada 3 meses, R$100 por assento por ciclo
  assertEquals(normalizeToMonthlyCents(10000, 2, 'month', 3), Math.round((10000 * 2) / 3))
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo de ~30 dias fica igual ao valor pago', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-31T00:00:00Z')
  assertEquals(normalizeInvoiceToMonthlyCents(8700, start, end), 8700)
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo anual vira 1/12', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2027-01-01T00:00:00Z') // 365 dias
  assertEquals(normalizeInvoiceToMonthlyCents(93600, start, end), Math.round(93600 * 30 / 365))
})

Deno.test('normalizeInvoiceToMonthlyCents - periodo invalido (fim <= inicio) nao divide por zero', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-01T00:00:00Z')
  assertEquals(normalizeInvoiceToMonthlyCents(8700, start, end), 8700) // fallback: usa o valor bruto
})
