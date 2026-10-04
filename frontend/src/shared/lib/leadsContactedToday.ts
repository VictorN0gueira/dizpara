import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/shared/types/database'

/**
 * Consulta quais destes leads já foram contatados HOJE pela instância
 * informada (cooldown anti-ban cross-campanha, lead_instance_contacted).
 * A tabela tem RLS authenticated_deny — a checagem passa pela RPC
 * get_leads_contacted_today (SECURITY DEFINER, escopada pela org).
 */
export async function fetchLeadsContactedToday(
  supabase: SupabaseClient<Database>,
  leadIds: string[],
  instanceId: string,
): Promise<Set<string>> {
  if (leadIds.length === 0) return new Set()

  const { data, error } = await supabase.rpc('get_leads_contacted_today', {
    p_lead_ids: leadIds,
    p_instance_id: instanceId,
  })
  if (error) throw error

  return new Set((data ?? []).map(row => row.lead_id))
}
