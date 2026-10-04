// Categoria semântica de notificações (Fase 6 do plano de melhorias de
// Leads). A coluna `notifications.category` (migration 300) já vem populada
// pro backend em inserts novos que a informam explicitamente, mas a maioria
// dos ~12 pontos de insert no backend não foi retrofitada — por isso o
// client sempre tem um fallback aqui, inferido do `link`, nunca falha pra
// "sem categoria".
import type { DbNotification } from '@/shared/types/database'

export type NotificationCategory = 'leads' | 'campanhas' | 'whatsapp' | 'billing' | 'sistema'

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  leads: 'Leads',
  campanhas: 'Campanhas',
  whatsapp: 'WhatsApp',
  billing: 'Billing',
  sistema: 'Sistema',
}

export function inferCategoryFromLink(link: string | null): NotificationCategory {
  if (!link) return 'sistema'
  if (link.startsWith('/leads') || link.startsWith('/radar') || link.startsWith('/pipeline') || link.startsWith('/groups')) return 'leads'
  if (link.startsWith('/campaigns') || link.startsWith('/whatsapp-groups') || link.startsWith('/calendar')) return 'campanhas'
  if (link.startsWith('/connections')) return 'whatsapp'
  if (link.startsWith('/billing')) return 'billing'
  return 'sistema'
}

export function categoryOf(n: Pick<DbNotification, 'link'> & { category?: string | null }): NotificationCategory {
  if (n.category === 'leads' || n.category === 'campanhas' || n.category === 'whatsapp' || n.category === 'billing' || n.category === 'sistema') {
    return n.category
  }
  return inferCategoryFromLink(n.link)
}
