import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { useAuth } from '@/app/providers/AuthContext'

export interface TourProfileData {
  tourCompletedAt: string | null
  tourSkippedAt: string | null
  tourVersionSeen: string | null
}

type TourColumn = 'tour_completed_at' | 'tour_skipped_at' | 'tour_version_seen'
type TourPatch = Partial<Record<TourColumn, string | null>>

/** Coluna do banco → campo do cache (o mesmo mapeamento da queryFn), para a gravação otimista. */
function toCachePatch(patch: TourPatch): Partial<TourProfileData> {
  return {
    ...('tour_completed_at' in patch && { tourCompletedAt: patch.tour_completed_at ?? null }),
    ...('tour_skipped_at' in patch && { tourSkippedAt: patch.tour_skipped_at ?? null }),
    ...('tour_version_seen' in patch && { tourVersionSeen: patch.tour_version_seen ?? null }),
  }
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

  async function update(patch: TourPatch) {
    if (!user) return
    // Gravação otimista no cache, ANTES de ir ao banco e de forma síncrona (tudo até o 1º await roda no instante em que
    // markCompleted/markSkipped é chamado). Toda troca de rota remonta o AppLayout (RouteErrorBoundary com
    // key={pathname} em App.tsx) e o TourGate novo lê ESTE cache: se o valor só chegasse pelo refetch do invalidate, um
    // "Finalizar"/"Pular" seguido de uma navegação antes da ida e volta ao banco mostraria as duas colunas null ao
    // TourGate novo, e o tour reabriria sozinho. Só com o perfil já em cache: o otimista é sempre o perfil anterior +
    // o patch, nunca um perfil parcial inventado (sem perfil carregado, isLoading já impede o auto-início).
    const previous = qc.getQueryData<TourProfileData | null>(queryKey)
    let optimistic: TourProfileData | null | undefined
    if (previous) {
      // Uma leitura em voo (ex.: o refetch que a remontagem dispara com o dado velho) traria o valor de ANTES desta
      // gravação e sobrescreveria o otimista. O cancelQueries reverte essa leitura na hora (no React Query v5 a
      // reversão roda no onCancel, de forma síncrona) e o invalidate do fim busca o valor já gravado.
      void qc.cancelQueries({ queryKey })
      optimistic = qc.setQueryData<TourProfileData | null>(queryKey, { ...previous, ...toCachePatch(patch) })
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase as any).from('profiles').update(patch).eq('id', user.id)
      // Sem isto, "Pular"/"Finalizar" pareciam gravados quando a escrita falhava (ex.: migration 611 ainda não
      // aplicada) — o erro sobe para quem chamou em vez de fingir sucesso.
      if (error) throw new Error(`Falha ao gravar o estado do tour guiado: ${error.message}`)
    } catch (err) {
      // A gravação não aconteceu: o cache não pode ficar mostrando o otimista. Volta ao valor anterior (se ninguém
      // escreveu por cima desde então) e relê o banco para garantir a verdade do servidor.
      if (optimistic !== undefined && qc.getQueryData(queryKey) === optimistic) qc.setQueryData(queryKey, previous)
      void qc.invalidateQueries({ queryKey })
      throw err
    }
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
