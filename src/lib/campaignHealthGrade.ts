import type { DbCampaign, DbCampaignEvent } from '@/types/database'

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
const NEGATIVE_EVENT_TYPES = new Set([
  'circuit_breaker_tripped',
  'instance_disconnected',
  'paused_error',
  'paused_no_engagement',
])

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
  const hasNegativeEvent = events.some(e => NEGATIVE_EVENT_TYPES.has(e.event_type))

  if (hasNegativeEvent) return deliveryRate >= 0.7 ? 'C' : 'D'
  if (deliveryRate >= 0.95 && (engagementRate === null || engagementRate >= 0.2)) return 'A'
  if (deliveryRate >= 0.85) return 'B'
  if (deliveryRate >= 0.6) return 'C'
  return 'D'
}
