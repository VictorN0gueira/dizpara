import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import type { PipelineStage } from '../components/KanbanBoard'
import { DEFAULT_PIPELINE_STAGES } from '../components/pipelineDefaults'

// Achado CRITICAL dos reviews (2026-10-01): Pipeline.tsx e PipelineStagesSheet.tsx
// usavam a MESMA queryKey ['pipeline-stages', orgId] com queryFn diferentes --
// Pipeline.tsx sempre devolvia só os 4 estágios fixos (DEFAULT_STAGES.map(d =>
// rows.find(...) ?? d), descartando customizados/vendido), enquanto o sheet
// devolvia o shape completo. Como o React Query mantém 1 cache por chave, o
// fetch de qualquer um dos dois sobrescrevia o valor pro outro -- colunas
// customizadas apareciam/desapareciam do Kanban de forma não-determinística,
// dependendo só de quando cada componente buscava por último.
//
// Fonte única: todo consumidor de estágios ativos de uma org usa este hook.
// Nunca duplicar esta query com um shape diferente sob a mesma chave.
export function usePipelineStages(orgId: string | undefined, options?: { enabled?: boolean }) {
  return useQuery<PipelineStage[]>({
    queryKey: ['pipeline-stages', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_stages')
        .select('status, label, color, position, is_system, kind, deleted_at')
        .eq('org_id', orgId as string)
        .is('deleted_at', null)
        .order('position')
      if (error) throw error
      const rows = (data ?? []) as PipelineStage[]
      // Defensivo: org sem nenhuma linha ativa (não deveria acontecer pós
      // migration 546, mas o backfill roda uma vez só) cai nos defaults locais.
      return rows.length > 0 ? rows : DEFAULT_PIPELINE_STAGES
    },
    enabled: (options?.enabled ?? true) && !!orgId,
    // Sem initialData: com staleTime>0, initialData marca a query como "fresca"
    // e o fetch real nunca dispara no mount -- labels/cores/ordem customizados
    // ficavam invisíveis por até 60s após todo reload. Os consumidores já
    // fazem `?? DEFAULT_PIPELINE_STAGES`, então o fallback síncrono continua
    // igual enquanto carrega; só o refetch deixa de ser bloqueado.
    staleTime: 60_000,
  })
}
