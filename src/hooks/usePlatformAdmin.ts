import { useQuery } from '@tanstack/react-query'
import { db } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

/**
 * Verifica se o usuário logado é platform admin via RPC SECURITY DEFINER.
 * O frontend usa este flag só pra UX (esconder menu/redirecionar) — a proteção
 * real está nas Edge Functions e RLS do banco.
 */
export function usePlatformAdmin() {
  const { user } = useAuth()
  return useQuery<boolean>({
    queryKey: ['platform-admin', user?.id],
    queryFn: async () => {
      const { data, error } = await db.rpc('is_platform_admin')
      if (error) return false
      return data === true
    },
    enabled: !!user?.id,
    staleTime: 5 * 60_000,
  })
}
