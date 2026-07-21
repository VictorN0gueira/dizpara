export interface ReplyCurvePoint {
  hour: number
  replies: number
}

interface RepliedAtOnly {
  replied_at: string | null
}

interface SentAndRepliedAt {
  sent_at: string | null
  replied_at: string | null
}

/**
 * Agrupa respostas por hora relativa ao início da campanha (bucket=1h),
 * preenchendo horas sem resposta com 0 para que o gráfico não tenha buracos.
 * Ignora replied_at anterior a startedAt (dado inconsistente, nunca deveria
 * ocorrer em produção, mas evita gerar um gráfico com horas negativas).
 */
export function buildReplyCurveData(
  recipients: RepliedAtOnly[],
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
    const hour = Math.floor((repliedMs - startMs) / 3_600_000)
    buckets.set(hour, (buckets.get(hour) ?? 0) + 1)
  }

  if (buckets.size === 0) return []

  const maxHour = Math.max(...buckets.keys())
  const points: ReplyCurvePoint[] = []
  for (let h = 0; h <= maxHour; h++) {
    points.push({ hour: h, replies: buckets.get(h) ?? 0 })
  }
  return points
}

/** Tempo médio (em horas, arredondado para 2 casas decimais) entre sent_at e replied_at, ignorando recipients sem os dois campos preenchidos. */
export function computeAvgReplyTimeHours(recipients: SentAndRepliedAt[]): number | null {
  const diffsHours: number[] = []
  for (const r of recipients) {
    if (!r.sent_at || !r.replied_at) continue
    const sentMs = new Date(r.sent_at).getTime()
    const repliedMs = new Date(r.replied_at).getTime()
    if (Number.isNaN(sentMs) || Number.isNaN(repliedMs) || repliedMs < sentMs) continue
    diffsHours.push((repliedMs - sentMs) / 3_600_000)
  }
  if (diffsHours.length === 0) return null
  const avg = diffsHours.reduce((a, b) => a + b, 0) / diffsHours.length
  return Math.round(avg * 100) / 100
}
