import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import {
  toRuleUpsertRow,
  validateRuleInput,
  type AiStageRuleInput,
  type AiStageRuleRow,
} from '../components/aiStageRules'

export function aiStageRulesQueryKey(orgId: string | undefined) {
  return ['ai-pipeline-stage-rules', orgId] as const
}

export function useAiStageRules(orgId: string | undefined) {
  return useQuery<AiStageRuleRow[]>({
    queryKey: aiStageRulesQueryKey(orgId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_pipeline_stage_rules')
        .select('org_id, status, instructions, can_move_stage, can_tag, can_add_note, can_edit_lead')
        .eq('org_id', orgId as string)
      if (error) throw error
      return (data ?? []) as AiStageRuleRow[]
    },
    enabled: !!orgId,
  })
}

export function useSaveAiStageRule(orgId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { status: string; input: AiStageRuleInput }) => {
      if (!orgId) throw new Error('Organização não encontrada')
      const validationError = validateRuleInput(params.input)
      if (validationError) throw new Error(validationError)
      const { error } = await supabase
        .from('ai_pipeline_stage_rules')
        .upsert(toRuleUpsertRow(orgId, params.status, params.input), { onConflict: 'org_id,status' })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiStageRulesQueryKey(orgId) })
    },
  })
}

// "Restaurar padrão" = apagar a linha: estágio sem linha cai no default no
// motor (DEFAULT_STAGE_RULE em trigger-processor/ai-tools-schema.ts).
export function useResetAiStageRule(orgId: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (status: string) => {
      if (!orgId) throw new Error('Organização não encontrada')
      const { error } = await supabase
        .from('ai_pipeline_stage_rules')
        .delete()
        .eq('org_id', orgId)
        .eq('status', status)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiStageRulesQueryKey(orgId) })
    },
  })
}

// RPC em vez de UPDATE direto: organizations é só-leitura pra clientes
// desde a migration 035. onToggled = useOrg().refetch, pra o toggle refletir
// o valor persistido (o listener Realtime de OrgContext também atualiza).
export function useSetAiPipelineToolsEnabled(onToggled: () => void) {
  return useMutation({
    mutationFn: async (enabled: boolean) => {
      const { error } = await supabase.rpc('set_ai_pipeline_tools_enabled' as never, { p_enabled: enabled } as never)
      if (error) throw new Error(error.message)
      return enabled
    },
    onSuccess: () => onToggled(),
  })
}
