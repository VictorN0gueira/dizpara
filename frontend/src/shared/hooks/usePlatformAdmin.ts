import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'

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
      const { data, error } = await supabase.rpc('is_platform_admin')
      // Propaga o erro em vez de tratar como "não é admin" — uma falha
      // transitória de rede/RPC não deve redirecionar um admin real para
      // fora da área administrativa (ver RequireAdmin, que trata isError).
      if (error) throw error
      return data === true
    },
    enabled: !!user?.id,
    staleTime: 60_000,
    retry: 2,
  })
}
