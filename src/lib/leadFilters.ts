import { supabase } from '@/lib/supabase'
import type { LeadStatus, SmartListRule } from '@/types/database'
import { applyFilters as applySmartListRules } from '@/pages/SmartLists'

// Fonte única de verdade dos predicados de filtro da tela de Leads.
// ANTES desta função, os mesmos filtros eram escritos 3x (query de contagem,
// query de dados, export CSV) e saíram de sincronia — o export ignorava
// categoryFilter/stateFilter/myLeadsFilter e o guard de radar_status,
// exportando mais linhas do que o próprio botão anunciava.
//
// Qualquer filtro novo na tela de Leads entra AQUI, uma vez só, e os 3
// consumidores (count, list, export) ganham automaticamente.
export interface LeadFilters {
  search: string
  statusFilter: LeadStatus | 'all'
  tagFilter: string | null
  formFilter: string | null
  categoryFilter: string[]
  stateFilter: string | null
  minScore: number
  /** null = filtro de favoritos desligado; array = restringe a esses ids */
  favoriteIds: string[] | null
  /** null = filtro "meus leads" desligado (a chamada já resolve a regra de isAdmin) */
  myLeadsUserId: string | null
  // Fase 3 — paridade com os campos que o Smart Lists já tinha e o Leads não:
  // has_email, has_phone, unsubscribed_*, source. null/undefined = filtro desligado.
  hasEmail?: boolean | null
  hasPhone?: boolean | null
  unsubscribedEmail?: boolean | null
  unsubscribedWhatsapp?: boolean | null
  source?: string | null
  // Fase 13 da auditoria (13.7): antes resolvia a Smart List pra um array de
  // IDs e filtrava com `.in('id', ids)` — em org grande isso é uma URL de
  // centenas de KB, 414/400 no Kong. Agora as regras da lista são compostas
  // como filtros de coluna normais na MESMA query (ver applySmartListRules
  // abaixo), sem nenhum teto de tamanho.
  /** null = nenhuma Smart List aplicada */
  smartListRules?: SmartListRule[] | null
  /** resultado de fetchFavoriteIdsIfNeeded(smartListRules) — só relevante se a lista tiver uma regra is_favorite */
  smartListFavIds?: string[] | null
}

// Escapa caracteres especiais do LIKE/ILIKE — sem isso, buscar "50%" ou
// "nome_da_empresa" vira coringa em vez de texto literal (mesmo problema já
// corrigido no Smart Lists, ver SmartLists.tsx:60-62).
function escapeLike(v: string): string {
  return v.replace(/[%_\\]/g, c => '\\' + c)
}

export function applyLeadFilters(
  query: ReturnType<typeof supabase['from']>,
  filters: LeadFilters,
): ReturnType<typeof supabase['from']> {
  // O tipo de retorno de cada .eq()/.or()/.not() encadeado no builder do
  // Supabase muda a cada chamada (genéricos aninhados profundos) — any é o
  // escape hatch pragmático aqui, já usado por todo o arquivo antes de
  // devolver como ReturnType<typeof supabase['from']> na assinatura pública.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q = query as any

  // Radar de Oportunidades: oculta leads em triagem ('pendente') e recusados
  // ('arquivado'). Leads normais (radar_status null) e aceitos aparecem.
  // Presente nas 3 queries — era o guard que o export esquecia.
  q = q.or('radar_status.is.null,radar_status.eq.aceito')

  // Busca ampliada (Fase 3): antes só batia no nome. Agora também email,
  // telefone e cidade — o mesmo texto pode ser o único dado que o usuário
  // lembra de um lead.
  if (filters.search.trim()) {
    const term = escapeLike(filters.search.trim())
    q = q.or(`name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%,city.ilike.%${term}%`)
  }
  if (filters.statusFilter !== 'all') q = q.eq('status', filters.statusFilter)
  if (filters.tagFilter) q = q.contains('tags', [filters.tagFilter])
  if (filters.formFilter) q = q.eq('source', 'form').like('source_id', `form_${filters.formFilter}_%`)
  if (filters.favoriteIds) q = q.in('id', filters.favoriteIds)
  if (filters.minScore > 0) q = q.gte('lead_score', filters.minScore)
  if (filters.myLeadsUserId) q = q.or(`assigned_to.eq.${filters.myLeadsUserId},created_by.eq.${filters.myLeadsUserId}`)
  if (filters.categoryFilter.length > 0) q = q.in('category', filters.categoryFilter)
  if (filters.stateFilter) q = q.eq('state', filters.stateFilter)
  if (filters.hasEmail === true) q = q.not('email', 'is', null)
  else if (filters.hasEmail === false) q = q.is('email', null)
  if (filters.hasPhone === true) q = q.not('phone', 'is', null)
  else if (filters.hasPhone === false) q = q.is('phone', null)
  if (filters.unsubscribedEmail != null) q = q.eq('unsubscribed_email', filters.unsubscribedEmail)
  if (filters.unsubscribedWhatsapp != null) q = q.eq('unsubscribed_whatsapp', filters.unsubscribedWhatsapp)
  if (filters.source) q = q.eq('source', filters.source)
  if (filters.smartListRules && filters.smartListRules.length > 0) {
    q = applySmartListRules(q, filters.smartListRules, filters.smartListFavIds ?? null) as typeof q
  }

  return q
}
