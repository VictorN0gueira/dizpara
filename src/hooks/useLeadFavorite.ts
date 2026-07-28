import { useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

// Fase 9 da auditoria: até aqui, este hook lia/escrevia `lead.is_favorite`
// (coluna em `leads`) — mas a migration 152 moveu favoritos pra uma tabela
// per-user (`lead_favorites`), sem nunca mais tocar essa coluna. Um lead
// favoritado depois da 152 aparecia com a estrela apagada no Pipeline, e
// clicar pra "favoritar" na verdade desfavoritava (o RPC via EXISTS real).
// Reusa o mesmo cache ['user-lead-favorites', userId] de Leads.tsx/Sidebar.tsx.
type UserFav = { leadId: string; createdAt: string }

export function useLeadFavorite() {
  const qc = useQueryClient()
  const { user } = useAuth()

  const { data: userFavData } = useQuery<UserFav[]>({
    queryKey: ['user-lead-favorites', user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('lead_favorites')
        .select('lead_id, created_at')
        .order('created_at', { ascending: false })
      return ((data as { lead_id: string; created_at: string }[] | null) ?? []).map(r => ({ leadId: r.lead_id, createdAt: r.created_at }))
    },
    staleTime: 30_000,
    enabled: !!user?.id,
  })
  const favSet = useMemo(() => new Set(userFavData?.map(f => f.leadId) ?? []), [userFavData])

  function isFavorited(leadId: string): boolean {
    return favSet.has(leadId)
  }

  async function toggleFavorite(leadId: string) {
    const wasFav = favSet.has(leadId)

    await qc.cancelQueries({ queryKey: ['user-lead-favorites', user?.id] })
    const prevFavs = qc.getQueryData<UserFav[]>(['user-lead-favorites', user?.id]) ?? []
    qc.setQueryData<UserFav[]>(
      ['user-lead-favorites', user?.id],
      wasFav
        ? prevFavs.filter(f => f.leadId !== leadId)
        : [{ leadId, createdAt: new Date().toISOString() }, ...prevFavs],
    )

    try {
      const { error } = await supabase.rpc('toggle_lead_favorite', { p_lead_id: leadId })
      if (error) throw error
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
    } catch {
      qc.setQueryData(['user-lead-favorites', user?.id], prevFavs)
      toast.error('Erro ao atualizar favorito')
    }
  }

  return { isFavorited, toggleFavorite }
}
