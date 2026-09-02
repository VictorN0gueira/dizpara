import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'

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
  // Guarda por ref (síncrona, imune a timing de re-render) contra o clique
  // duplo: toggle_lead_favorite não é idempotente por valor desejado (é um
  // toggle real), então 2 chamadas concorrentes pro mesmo lead alternam o
  // estado real 2x, deixando o resultado dependente da ordem de chegada das
  // respostas. `pendingIds` é só o espelho reativo pra UI poder desabilitar.
  const pendingRef = useRef<Set<string>>(new Set())
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())

  const { data: userFavData } = useQuery<UserFav[]>({
    queryKey: ['user-lead-favorites', user?.id],
    queryFn: async () => {
      // Fase 27.11: descartar `error` aqui reintroduz exatamente o bug que o
      // comentário do topo do arquivo diz ter corrigido — com favSet vazio
      // (por erro, não por "zero favoritos"), clicar pra favoritar chama a
      // RPC de toggle real vendo o EXISTS verdadeiro no banco e desfavorita.
      // Lançar o erro deixa a query em estado isError, distinguível de
      // "carregou e não tem favorito nenhum". `.limit()` explícito evita o
      // corte silencioso do default do PostgREST acima de 1000 linhas.
      const { data, error } = await supabase
        .from('lead_favorites')
        .select('lead_id, created_at')
        .order('created_at', { ascending: false })
        .limit(5000)
      if (error) throw error
      return ((data as { lead_id: string; created_at: string }[] | null) ?? []).map(r => ({ leadId: r.lead_id, createdAt: r.created_at }))
    },
    staleTime: 30_000,
    enabled: !!user?.id,
  })
  const favSet = useMemo(() => new Set(userFavData?.map(f => f.leadId) ?? []), [userFavData])

  function isFavorited(leadId: string): boolean {
    return favSet.has(leadId)
  }

  function isTogglingFavorite(leadId: string): boolean {
    return pendingIds.has(leadId)
  }

  async function toggleFavorite(leadId: string) {
    if (pendingRef.current.has(leadId)) return
    pendingRef.current.add(leadId)
    setPendingIds(prev => new Set(prev).add(leadId))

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
    } finally {
      pendingRef.current.delete(leadId)
      setPendingIds(prev => {
        const next = new Set(prev)
        next.delete(leadId)
        return next
      })
    }
  }

  return { isFavorited, toggleFavorite, isTogglingFavorite }
}
