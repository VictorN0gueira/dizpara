// src/shared/lib/scheduleInsights.ts
//
// Insights de uma recorrência, modelado 1:1 em buildCampaignInsights
// (campaignInsights.ts): puro, sem IA, sem query extra, máx 3 frases.

export interface ScheduleOccurrenceRow {
  occurrence_number: number
  sent_count: number
  failed_count: number
  total_recipients: number
  created_at: string
}

const MIN_SAMPLE = 3

function deliveryRate(row: ScheduleOccurrenceRow): number {
  const total = row.sent_count + row.failed_count
  return total > 0 ? (row.sent_count / total) * 100 : 0
}

export function buildScheduleInsights(occurrences: ScheduleOccurrenceRow[]): string[] {
  const insights: string[] = []
  if (occurrences.length < MIN_SAMPLE) return insights

  const sorted = [...occurrences].sort((a, b) => a.occurrence_number - b.occurrence_number)
  const last3 = sorted.slice(-3)
  const prev3 = sorted.slice(-6, -3)

  if (prev3.length === 3) {
    const avgLast = last3.reduce((s, r) => s + deliveryRate(r), 0) / 3
    const avgPrev = prev3.reduce((s, r) => s + deliveryRate(r), 0) / 3
    if (avgPrev - avgLast >= 8) {
      insights.push(
        `Entrega caindo: ${avgLast.toFixed(0)}% nas últimas 3 ocorrências vs ${avgPrev.toFixed(0)}% antes. Verifique a conexão ou higienize a lista.`
      )
    }
  }

  const firstRecipients = sorted[0].total_recipients
  const lastRecipients = sorted[sorted.length - 1].total_recipients
  if (firstRecipients > 0) {
    const change = ((lastRecipients - firstRecipients) / firstRecipients) * 100
    if (change <= -20) {
      insights.push(`O público caiu de ${firstRecipients} para ${lastRecipients} destinatários.`)
    } else if (change >= 20) {
      insights.push(`Público cresceu ${change.toFixed(0)}% desde a 1ª ocorrência.`)
    }
  }

  return insights.slice(0, 3)
}
