import { supabase } from './supabase'

/**
 * Retorna todas as tags da org — união de:
 *   1. tags denormalizadas em leads.tags (apenas as que já foram aplicadas a algum lead)
 *   2. registry em public.tags (tags pré-cadastradas em Settings mesmo sem leads)
 *
 * Usado por: TagPicker em LeadFormModal, condição tag_contains em Automações,
 * filtro de tag em Leads/AddLeadsDialog/CampaignCreateModal, etc.
 */
export async function fetchAllOrgTags(): Promise<string[]> {
  const [leadsRes, registryRes] = await Promise.all([
    supabase.from('leads').select('tags').not('tags', 'eq', '{}'),
    supabase.from('tags').select('name'),
  ])

  if (leadsRes.error) console.error('[fetchAllOrgTags] leads query falhou:', leadsRes.error.message)
  if (registryRes.error) console.error('[fetchAllOrgTags] registry query falhou:', registryRes.error.message)

  const set = new Set<string>()
  for (const row of (leadsRes.data ?? []) as { tags: string[] }[]) {
    for (const t of row.tags ?? []) if (t) set.add(t)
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
  const [leadsRes, registryRes] = await Promise.all([
    supabase.from('leads').select('tags').not('tags', 'eq', '{}'),
    supabase.from('tags').select('name'),
  ])

  if (leadsRes.error) console.error('[fetchOrgTagsWithCounts] leads query falhou:', leadsRes.error.message)
  if (registryRes.error) console.error('[fetchOrgTagsWithCounts] registry query falhou:', registryRes.error.message)

  const counts: Record<string, number> = {}
  for (const row of (leadsRes.data ?? []) as { tags: string[] }[]) {
    for (const t of row.tags ?? []) if (t) counts[t] = (counts[t] ?? 0) + 1
  }
  // Registry: garante que tags sem lead apareçam com count=0
  for (const r of (registryRes.data ?? []) as { name: string }[]) {
    if (r.name && !(r.name in counts)) counts[r.name] = 0
  }
  return Object.entries(counts)
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}
