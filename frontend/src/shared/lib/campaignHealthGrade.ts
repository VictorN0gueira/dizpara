import type { DbCampaign, DbCampaignEvent } from '@/shared/types/database'

export interface CampaignBenchmark {
  sample_size: number | null
  avg_delivery_rate: number | null
  avg_failure_rate: number | null
  avg_open_rate: number | null
  avg_click_rate: number | null
  avg_duration_seconds: number | null
  rank: number | null
  total_ranked: number | null
}

// Eventos que indicam que algo deu errado durante o envio — mesmo que a
// campanha tenha terminado "concluida", esses sinais pesam contra a nota.
// Exportado (não só um Set privado) porque CampaignScheduleDetail.tsx
// (estatísticas de recorrência) também precisa filtrar por esses tipos ao
// buscar eventos em lote pra várias ocorrências de uma vez, sem duplicar a
// lista de strings aqui.
export const NEGATIVE_EVENT_TYPES: readonly string[] = [
  'circuit_breaker_tripped',
  'instance_disconnected',
  'paused_error',
  'paused_no_engagement',
]

const NEGATIVE_EVENT_TYPE_SET = new Set(NEGATIVE_EVENT_TYPES)

// Cores da badge de nota (A-D) -- extraído de CampaignSummaryCard.tsx pra
// CampaignScheduleDetail.tsx também poder reusar sem duplicar.
export const GRADE_COLORS: Record<string, string> = {
  A: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400 border-green-200 dark:border-green-900',
  B: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  C: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border-amber-200 dark:border-amber-900',
  D: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400 border-red-200 dark:border-red-900',
}

/**
 * Nota de saúde consolidada (A-D) combinando entrega, engajamento (calculado
 * pelo chamador — abertura pra email, resposta pra WhatsApp — e passado aqui
 * já pronto pra manter esta função agnóstica de canal) e ausência de
 * incidentes negativos durante o envio.
 */
export function computeHealthGrade(
  campaign: DbCampaign,
  events: DbCampaignEvent[],
  _benchmark: CampaignBenchmark | null,
  engagementRate: number | null,
): 'A' | 'B' | 'C' | 'D' {
  const deliveryRate = campaign.total_recipients > 0 ? campaign.sent_count / campaign.total_recipients : 0
  const hasNegativeEvent = events.some(e => NEGATIVE_EVENT_TYPE_SET.has(e.event_type))

  if (hasNegativeEvent) return deliveryRate >= 0.7 ? 'C' : 'D'
  if (deliveryRate >= 0.95 && (engagementRate === null || engagementRate >= 0.2)) return 'A'
  if (deliveryRate >= 0.85) return 'B'
  if (deliveryRate >= 0.6) return 'C'
  return 'D'
}
