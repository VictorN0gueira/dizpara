import { useQueryClient } from '@tanstack/react-query'
import type { InfiniteData } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import type { DbLead } from '@/types/database'

type ColPage = { leads: DbLead[]; total: number }
type ColData = InfiniteData<ColPage>

export function useLeadFavorite() {
  const qc = useQueryClient()

  async function toggleFavorite(lead: DbLead) {
    const newFav = !lead.is_favorite

    // Otimismo: cards do kanban desktop (infinite query)
    qc.setQueriesData<ColData>(
      { queryKey: ['pipeline'], type: 'active' },
      old => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map(p => ({
            ...p,
            leads: p.leads.map(l => l.id === lead.id ? { ...l, is_favorite: newFav } : l),
          })),
        }
      }
    )

    // Otimismo: lista do kanban mobile (query simples, sem paginação)
    qc.setQueriesData<DbLead[]>(
      { queryKey: ['pipeline-mobile'], type: 'active' },
      old => old?.map(l => l.id === lead.id ? { ...l, is_favorite: newFav } : l)
    )

    // Otimismo: badge "Favoritos" na sidebar
    qc.setQueryData<number>(['leads-favorites-count', lead.org_id], old =>
      typeof old === 'number' ? Math.max(0, newFav ? old + 1 : old - 1) : old
    )

    try {
      const { error } = await supabase.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      if (error) throw error
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
    } catch {
      qc.invalidateQueries({ queryKey: ['pipeline'] })
      qc.invalidateQueries({ queryKey: ['pipeline-mobile'] })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      toast.error('Erro ao atualizar favorito')
    }
  }

  return { toggleFavorite }
}
