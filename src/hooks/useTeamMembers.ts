import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import type { DbOrgMember } from '@/types/database'

export function useTeamMembers() {
  const { org } = useOrg()

  return useQuery<DbOrgMember[]>({
    queryKey: ['team-members', org?.id],
    queryFn: async () => {
      if (!org) return []
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase.rpc as any)('get_org_members', { p_org_id: org.id })
      if (error) throw error
      return (data ?? []) as DbOrgMember[]
    },
    enabled: !!org?.id,
    staleTime: 60_000,
  })
}
