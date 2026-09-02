import type { RecipientStatus, CampaignChannel } from '@/shared/types/database'

export interface TagPerformanceRow {
  tag: string
  total: number
  deliveryRate: number
  engagementRate: number | null
}

interface RecipientForTagPerformance {
  status: RecipientStatus
  replied_at: string | null
  leads: { tags: string[] | null } | null
}

const NOT_DELIVERED_STATUSES = new Set<RecipientStatus>(['falhou', 'pendente', 'processando'])

function isEngaged(r: RecipientForTagPerformance, channel: CampaignChannel): boolean {
  if (channel === 'whatsapp') return !!r.replied_at
  return r.status === 'abriu' || r.status === 'clicou'
}

/**
 * Agrupa recipients por tag do lead e calcula taxa de entrega e taxa de
 * engajamento por tag. Um recipient com múltiplas tags conta para cada tag
 * separadamente (mesmo destinatário pode aparecer em mais de uma linha).
 * engagementRate é null quando não há nenhum destinatário entregue pra
 * aquela tag (evita divisão por zero).
 */
export function buildTagPerformance(
  recipients: RecipientForTagPerformance[],
  channel: CampaignChannel,
): TagPerformanceRow[] {
  const byTag = new Map<string, { total: number; delivered: number; engaged: number }>()

  for (const r of recipients) {
    const tags = r.leads?.tags
    if (!tags || tags.length === 0) continue

    const delivered = !NOT_DELIVERED_STATUSES.has(r.status)
    const engaged = delivered && isEngaged(r, channel)

    for (const tag of tags) {
      const entry = byTag.get(tag) ?? { total: 0, delivered: 0, engaged: 0 }
      entry.total += 1
      if (delivered) entry.delivered += 1
      if (engaged) entry.engaged += 1
      byTag.set(tag, entry)
    }
  }

  return Array.from(byTag.entries())
    .map(([tag, { total, delivered, engaged }]) => ({
      tag,
      total,
      deliveryRate: total > 0 ? delivered / total : 0,
      engagementRate: delivered > 0 ? engaged / delivered : null,
    }))
    .sort((a, b) => b.total - a.total)
}
