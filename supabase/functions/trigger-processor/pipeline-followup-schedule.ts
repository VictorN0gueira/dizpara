// Decisão puramente aritmética de "reagendar ou encerrar" -- sem I/O, sem
// Supabase client, testável em isolamento total. Ver Review Focus do
// plano: repeat_interval_hours<=0 (config inválida) tem que virar tiro
// único, nunca um reagendamento imediato em loop.
export type NextScheduleOutcome =
  | { outcome: 'reschedule'; nextScheduledFor: Date }
  | { outcome: 'exhausted' }

export function computeNextSchedule(
  rule: { repeat_interval_hours: number | null; max_attempts: number },
  attemptsSentSoFar: number,
  now: Date = new Date(),
): NextScheduleOutcome {
  const hasValidInterval = typeof rule.repeat_interval_hours === 'number' && rule.repeat_interval_hours > 0
  if (!hasValidInterval) return { outcome: 'exhausted' }
  if (attemptsSentSoFar >= rule.max_attempts) return { outcome: 'exhausted' }

  const nextScheduledFor = new Date(now.getTime() + (rule.repeat_interval_hours as number) * 60 * 60 * 1000)
  return { outcome: 'reschedule', nextScheduledFor }
}
