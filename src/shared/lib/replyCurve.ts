import type { DbCampaignRecipient } from '@/shared/types/database'

export interface ReplyCurvePoint {
  hour: number
  replies: number
}

const MS_PER_HOUR = 3_600_000
const MAX_HOURS = 24 * 90 // 90 days cap to prevent unbounded allocation

/**
 * Agrupa respostas por hora relativa ao início da campanha (bucket=1h),
 * preenchendo horas sem resposta com 0 para que o gráfico não tenha buracos.
 * Ignora replied_at anterior a startedAt (dado inconsistente, nunca deveria
 * ocorrer em produção, mas evita gerar um gráfico com horas negativas).
 * Caps loop at MAX_HOURS (90 days) to prevent unbounded allocation on corrupted data.
 */
export function buildReplyCurveData(
  recipients: Pick<DbCampaignRecipient, 'replied_at'>[],
  startedAt: string | null,
): ReplyCurvePoint[] {
  if (!startedAt) return []
  const startMs = new Date(startedAt).getTime()
  if (Number.isNaN(startMs)) return []

  const buckets = new Map<number, number>()
  for (const r of recipients) {
    if (!r.replied_at) continue
    const repliedMs = new Date(r.replied_at).getTime()
    if (Number.isNaN(repliedMs) || repliedMs < startMs) continue
    const hour = Math.min(MAX_HOURS, Math.floor((repliedMs - startMs) / MS_PER_HOUR))
    buckets.set(hour, (buckets.get(hour) ?? 0) + 1)
  }

  if (buckets.size === 0) return []

  const maxHour = Array.from(buckets.keys()).reduce((a, b) => Math.max(a, b), 0)
  const points: ReplyCurvePoint[] = []
  for (let h = 0; h <= maxHour; h++) {
    points.push({ hour: h, replies: buckets.get(h) ?? 0 })
  }
  return points
}

/** Tempo médio (em horas, arredondado para 2 casas decimais) entre sent_at e replied_at, ignorando recipients sem os dois campos preenchidos. */
export function computeAvgReplyTimeHours(recipients: Pick<DbCampaignRecipient, 'sent_at' | 'replied_at'>[]): number | null {
  const diffsHours: number[] = []
  for (const r of recipients) {
    if (!r.sent_at || !r.replied_at) continue
    const sentMs = new Date(r.sent_at).getTime()
    const repliedMs = new Date(r.replied_at).getTime()
    if (Number.isNaN(sentMs) || Number.isNaN(repliedMs) || repliedMs < sentMs) continue
    diffsHours.push((repliedMs - sentMs) / MS_PER_HOUR)
  }
  if (diffsHours.length === 0) return null
  const avg = diffsHours.reduce((a, b) => a + b, 0) / diffsHours.length
  return Math.round(avg * 100) / 100
}
