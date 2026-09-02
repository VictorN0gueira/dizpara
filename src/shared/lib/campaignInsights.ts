import type { DbCampaign, RecipientErrorKind } from '@/shared/types/database'
import { getErrorMeta } from '@/shared/lib/recipientErrorMeta'
import type { CampaignBenchmark } from '@/shared/lib/campaignHealthGrade'

type VariantStats = Record<number, { sent: number; opened: number; clicked: number }>

/**
 * Gera até 3 frases de insight a partir de dados já calculados na página
 * (nenhuma chamada nova, nenhuma IA) — comparação com a média, erro
 * dominante, e diferença entre variantes de A/B teste.
 */
export function buildCampaignInsights(
  campaign: DbCampaign,
  benchmark: CampaignBenchmark | null,
  variantStats: VariantStats | null,
  failedByKind: Record<string, number>,
): string[] {
  const insights: string[] = []
  const channelLabel = campaign.channel === 'email' ? 'e-mail' : 'WhatsApp'

  if (benchmark && (benchmark.sample_size ?? 0) >= 3 && benchmark.avg_delivery_rate != null && campaign.total_recipients > 0) {
    const deliveryRate = campaign.sent_count / campaign.total_recipients
    const diffPct = Math.round((deliveryRate - benchmark.avg_delivery_rate) * 100)
    if (Math.abs(diffPct) >= 5) {
      insights.push(
        diffPct > 0
          ? `Taxa de entrega ${diffPct}% acima da média das suas outras campanhas de ${channelLabel}.`
          : `Taxa de entrega ${Math.abs(diffPct)}% abaixo da média das suas outras campanhas de ${channelLabel}.`
      )
    }
  }

  const failedTotal = Object.values(failedByKind).reduce((a, b) => a + b, 0)
  if (failedTotal > 0) {
    const sorted = Object.entries(failedByKind).sort((a, b) => b[1] - a[1])
    const [topKind, topCount] = sorted[0]
    const pct = Math.round((topCount / failedTotal) * 100)
    if (pct >= 50) {
      const label = getErrorMeta(topKind as RecipientErrorKind).label
      insights.push(`${pct}% das falhas foram por "${label}" — considere higienizar a lista antes da próxima campanha.`)
    }
  }

  if (variantStats && Object.keys(variantStats).length >= 2) {
    const entries = Object.entries(variantStats).map(([vi, s]) => ({
      vi: Number(vi),
      rate: s.sent > 0 ? s.opened / s.sent : 0,
      sent: s.sent,
    }))
    entries.sort((a, b) => b.rate - a.rate)
    const [best, second] = entries
    // Fase 27.16: dividir por `second.rate || 0.01` produzia percentuais
    // absurdos ("Variante A teve 5000% mais aberturas") sempre que a segunda
    // variante tinha zero aberturas — 0.01 é um denominador artificial, não
    // uma taxa real. Uma taxa saindo de 0 pra qualquer valor positivo não é
    // uma "diferença percentual" (seria matematicamente infinita).
    if (best && second && best.rate > second.rate) {
      if (second.rate > 0) {
        const diffPct = Math.round(((best.rate - second.rate) / second.rate) * 100)
        if (diffPct >= 10) {
          const label = String.fromCharCode(65 + best.vi)
          insights.push(`Variante ${label} teve ${diffPct}% mais aberturas que as demais.`)
        }
      } else if (best.rate > 0 && second.sent >= 10) {
        const label = String.fromCharCode(65 + best.vi)
        insights.push(`Variante ${label} teve aberturas; as demais não tiveram nenhuma.`)
      }
    }
  }

  return insights.slice(0, 3)
}
