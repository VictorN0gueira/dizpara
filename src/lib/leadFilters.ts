import { supabase } from '@/lib/supabase'
import type { LeadStatus } from '@/types/database'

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
}

export function applyLeadFilters(
  query: ReturnType<typeof supabase['from']>,
  filters: LeadFilters,
): ReturnType<typeof supabase['from']> {
  // deno-lint-ignore no-explicit-any
  let q = query as any

  // Radar de Oportunidades: oculta leads em triagem ('pendente') e recusados
  // ('arquivado'). Leads normais (radar_status null) e aceitos aparecem.
  // Presente nas 3 queries — era o guard que o export esquecia.
  q = q.or('radar_status.is.null,radar_status.eq.aceito')

  if (filters.search.trim()) q = q.ilike('name', `%${filters.search.trim()}%`)
  if (filters.statusFilter !== 'all') q = q.eq('status', filters.statusFilter)
  if (filters.tagFilter) q = q.contains('tags', [filters.tagFilter])
  if (filters.formFilter) q = q.eq('source', 'form').like('source_id', `form_${filters.formFilter}_%`)
  if (filters.favoriteIds) q = q.in('id', filters.favoriteIds)
  if (filters.minScore > 0) q = q.gte('lead_score', filters.minScore)
  if (filters.myLeadsUserId) q = q.or(`assigned_to.eq.${filters.myLeadsUserId},created_by.eq.${filters.myLeadsUserId}`)
  if (filters.categoryFilter.length > 0) q = q.in('category', filters.categoryFilter)
  if (filters.stateFilter) q = q.eq('state', filters.stateFilter)

  return q
}
