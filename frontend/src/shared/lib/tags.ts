import { supabase } from './supabase'

// Fase 13 da auditoria: .select('tags') sem paginação parava no teto de 1000
// linhas do PostgREST — org com mais leads que isso via contagens erradas
// ("vip — em 47 leads" quando eram ~230) e tags usadas só além da linha 1000
// nunca apareciam em nenhum picker/filtro/automação. Varre em páginas.
async function fetchAllLeadsTags(): Promise<string[][]> {
  const PAGE = 1000
  let offset = 0
  const pages: string[][] = []
  while (true) {
    const { data } = await supabase
      .from('leads')
      .select('tags')
      .not('tags', 'eq', '{}')
      .order('id')
      .range(offset, offset + PAGE - 1)
    const rows = (data ?? []) as { tags: string[] }[]
    pages.push(...rows.map(r => r.tags ?? []))
    if (rows.length < PAGE) break
    offset += PAGE
  }
  return pages
}

/**
 * Retorna todas as tags da org — união de:
 *   1. tags denormalizadas em leads.tags (apenas as que já foram aplicadas a algum lead)
 *   2. registry em public.tags (tags pré-cadastradas em Settings mesmo sem leads)
 *
 * Usado por: TagPicker em LeadFormModal, condição tag_contains em Automações,
 * filtro de tag em Leads/AddLeadsDialog/CampaignCreateModal, etc.
 */
export async function fetchAllOrgTags(): Promise<string[]> {
  const [leadsTags, registryRes] = await Promise.all([
    fetchAllLeadsTags(),
    supabase.from('tags').select('name'),
  ])

  const set = new Set<string>()
  for (const tags of leadsTags) {
    for (const t of tags) if (t) set.add(t)
  }
  for (const r of (registryRes.data ?? []) as { name: string }[]) {
    if (r.name) set.add(r.name)
  }
  return Array.from(set).sort()
}

/**
 * Tags com contagem de leads — usado pela TagsSection no Settings.
 * Tags registradas mas sem leads aparecem com count=0.
 */
export async function fetchOrgTagsWithCounts(): Promise<{ tag: string; count: number }[]> {
  const [leadsTags, registryRes] = await Promise.all([
    fetchAllLeadsTags(),
    supabase.from('tags').select('name'),
  ])

  const counts: Record<string, number> = {}
  for (const tags of leadsTags) {
    for (const t of tags) if (t) counts[t] = (counts[t] ?? 0) + 1
  }
  // Registry: garante que tags sem lead apareçam com count=0
  for (const r of (registryRes.data ?? []) as { name: string }[]) {
    if (r.name && !(r.name in counts)) counts[r.name] = 0
  }
  return Object.entries(counts)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}
