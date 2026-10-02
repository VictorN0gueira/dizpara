import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import {
  toFollowupRuleUpsertRow,
  validateFollowupRuleInput,
  type FollowupRuleInput,
  type FollowupRuleRow,
} from '../components/pipelineFollowupRules'

export function followupRulesQueryKey(orgId: string | undefined, status: string | undefined) {
  return ['pipeline-followup-rules', orgId, status] as const
}

export function usePipelineFollowupRules(orgId: string | undefined, status: string | undefined) {
  return useQuery<FollowupRuleRow[]>({
    queryKey: followupRulesQueryKey(orgId, status),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('pipeline_followup_rules')
        .select('id, org_id, status, trigger_type, delay_hours, repeat_interval_hours, max_attempts, channel_type, email_config_id, instance_id, message_body, whatsapp_template_id, is_active')
        .eq('org_id', orgId as string)
        .eq('status', status as string)
      if (error) throw error
      return (data ?? []) as FollowupRuleRow[]
    },
    enabled: !!orgId && !!status,
  })
}

export function useSaveFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { input: FollowupRuleInput; ruleId?: string }) => {
      if (!orgId || !status) throw new Error('Organização ou estágio não encontrado')
      const validationError = validateFollowupRuleInput(params.input)
      if (validationError) throw new Error(validationError)
      // Fix 5 (review final, Task 16): toFollowupRuleUpsertRow agora devolve o
      // tipo Insert real da tabela (pipelineFollowupRules.ts) -- o `as any`
      // daqui, único erro de lint em todo `src/`, não é mais necessário.
      const { error } = await supabase
        .from('pipeline_followup_rules')
        .upsert(toFollowupRuleUpsertRow(orgId, status, params.input, params.ruleId))
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}

export function useDeleteFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (ruleId: string) => {
      const { error } = await supabase.from('pipeline_followup_rules').delete().eq('id', ruleId)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}

export function useToggleFollowupRule(orgId: string | undefined, status: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { ruleId: string; isActive: boolean }) => {
      const { error } = await supabase.from('pipeline_followup_rules').update({ is_active: params.isActive }).eq('id', params.ruleId)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: followupRulesQueryKey(orgId, status) }),
  })
}
