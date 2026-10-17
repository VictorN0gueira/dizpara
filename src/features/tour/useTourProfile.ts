import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'

export interface TourProfileData {
  tourCompletedAt: string | null
  tourSkippedAt: string | null
  tourVersionSeen: string | null
}

export function useTourProfile() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const queryKey = ['tour-profile', user?.id]

  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: async (): Promise<TourProfileData | null> => {
      // tour_completed_at/tour_skipped_at/tour_version_seen existem no banco
      // (migration 611) mas não estão no Database gerado — mesmo padrão de
      // OnboardingChecklist.tsx.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from('profiles')
        .select('tour_completed_at, tour_skipped_at, tour_version_seen')
        .eq('id', user!.id)
        .single()
      // Erro NÃO pode virar `null`: o TourGate lê "null nas duas colunas" como "nunca viu o tour" e abre o
      // overlay. Com o frontend no ar antes da migration 611 (coluna inexistente → 400 do PostgREST), ou numa
      // falha de rede passageira, todo usuário receberia o tour bloqueante — inclusive quem já concluiu.
      // Lançando, a query fica em `isError` e o TourGate simplesmente não inicia nada.
      if (error) throw new Error(`Falha ao ler o estado do tour guiado: ${error.message}`)
      if (!data) return null
      return {
        tourCompletedAt: data.tour_completed_at,
        tourSkippedAt: data.tour_skipped_at,
        tourVersionSeen: data.tour_version_seen,
      }
    },
    enabled: !!user,
  })

  async function update(patch: Record<string, string | null>) {
    if (!user) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('profiles').update(patch).eq('id', user.id)
    // Sem isto, "Pular"/"Finalizar" pareciam gravados quando a escrita falhava (ex.: migration 611 ainda não
    // aplicada) — o erro sobe para quem chamou em vez de fingir sucesso.
    if (error) throw new Error(`Falha ao gravar o estado do tour guiado: ${error.message}`)
    await qc.invalidateQueries({ queryKey })
  }

  return {
    data,
    isLoading,
    isError,
    markCompleted: (version: string) => update({ tour_completed_at: new Date().toISOString(), tour_version_seen: version }),
    markSkipped: () => update({ tour_skipped_at: new Date().toISOString() }),
    clearSkip: () => update({ tour_skipped_at: null }),
  }
}
