import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { computeNextSchedule } from './pipeline-followup-schedule.ts'

const NOW = new Date('2026-10-01T12:00:00Z')

Deno.test('computeNextSchedule - abaixo do teto de tentativas e com intervalo definido, reagenda', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 3 }, 1, NOW)
  assertEquals(result, { outcome: 'reschedule', nextScheduledFor: new Date('2026-10-02T12:00:00Z') })
})

Deno.test('computeNextSchedule - atingiu o teto de tentativas, exhausted', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 3 }, 3, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - repeat_interval_hours nulo (tiro único) sempre exhausted após 1 envio', () => {
  const result = computeNextSchedule({ repeat_interval_hours: null, max_attempts: 1 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - max_attempts=1 e repeat_interval_hours definido por engano também é tiro único (max_attempts manda)', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 24, max_attempts: 1 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})

Deno.test('computeNextSchedule - repeat_interval_hours <= 0 é tratado como tiro único (defesa contra config inválida -- achado do Review Focus)', () => {
  const result = computeNextSchedule({ repeat_interval_hours: 0, max_attempts: 5 }, 1, NOW)
  assertEquals(result, { outcome: 'exhausted' })
})
