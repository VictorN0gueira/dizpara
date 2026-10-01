import type { PipelineStage } from '@/features/pipeline/components/KanbanBoard'
import type { DbAiPipelineStageRule } from '@/shared/types/database'

// Espelho do CHECK ai_pipeline_stage_rules_instructions_len (migration 550)
// -- o banco é quem barra de verdade; isto só evita um round-trip fadado a
// falhar e dá feedback imediato no formulário.
export const AI_STAGE_RULE_INSTRUCTIONS_MAX = 500

export type AiCapabilityKey = 'can_move_stage' | 'can_tag' | 'can_add_note' | 'can_edit_lead'

export interface AiStageRuleInput {
  instructions: string
  can_move_stage: boolean
  can_tag: boolean
  can_add_note: boolean
  can_edit_lead: boolean
}

export type AiStageRuleRow = Omit<DbAiPipelineStageRule, 'created_at' | 'updated_at'>

// Espelha DEFAULT_STAGE_RULE de supabase/functions/trigger-processor/ai-tools-schema.ts
// (estágio sem linha = tudo liberado) -- manter os dois em sincronia.
export const DEFAULT_AI_STAGE_RULE_INPUT: Readonly<AiStageRuleInput> = {
  instructions: '',
  can_move_stage: true,
  can_tag: true,
  can_add_note: true,
  can_edit_lead: true,
}

export const AI_CAPABILITIES: ReadonlyArray<{ key: AiCapabilityKey; label: string; description: string }> = [
  { key: 'can_move_stage', label: 'Mover de estágio', description: 'A IA pode trocar o lead de coluna no funil.' },
  { key: 'can_tag', label: 'Aplicar e remover tags', description: 'A IA pode marcar o lead com tags.' },
  { key: 'can_add_note', label: 'Registrar anotação', description: 'A IA pode deixar uma anotação no histórico de qualificação.' },
  {
    key: 'can_edit_lead',
    label: 'Editar dados do lead',
    description: 'Nome, e-mail, telefone, cidade ou categoria — só quando o próprio lead informar na conversa. Anotações ficam com a capacidade "Registrar anotação".',
  },
]

// actionAiQualifyLead (trigger-processor) retorna antes de qualquer IA pra
// leads nesses estágios -- uma regra configurada aqui nunca teria efeito.
export const AI_LOCKED_STAGES: ReadonlySet<string> = new Set(['descartado', 'vendido'])

export function editableStagesForAi(stages: readonly PipelineStage[]): PipelineStage[] {
  return stages.filter(s => !AI_LOCKED_STAGES.has(s.status))
}

export function ruleInputFor(
  status: string,
  rules: readonly AiStageRuleRow[],
): { input: AiStageRuleInput; isDefault: boolean } {
  const saved = rules.find(r => r.status === status)
  if (!saved) return { input: { ...DEFAULT_AI_STAGE_RULE_INPUT }, isDefault: true }
  return {
    input: {
      instructions: saved.instructions ?? '',
      can_move_stage: saved.can_move_stage,
      can_tag: saved.can_tag,
      can_add_note: saved.can_add_note,
      can_edit_lead: saved.can_edit_lead,
    },
    isDefault: false,
  }
}

export function summarizeRule(input: AiStageRuleInput, isDefault: boolean): string {
  if (isDefault) return 'Padrão: todas as ações liberadas'
  const enabled = AI_CAPABILITIES.filter(c => input[c.key]).map(c => c.label)
  if (enabled.length === 0) return 'A IA não age neste estágio'
  const base = enabled.join(' · ')
  return input.instructions.trim() !== '' ? `${base} · com instrução` : base
}

export function validateRuleInput(input: AiStageRuleInput): string | null {
  if (input.instructions.trim().length > AI_STAGE_RULE_INSTRUCTIONS_MAX) {
    return `A instrução pode ter no máximo ${AI_STAGE_RULE_INSTRUCTIONS_MAX} caracteres.`
  }
  return null
}

export function toRuleUpsertRow(orgId: string, status: string, input: AiStageRuleInput): AiStageRuleRow {
  const instructions = input.instructions.trim()
  return {
    org_id: orgId,
    status,
    instructions: instructions === '' ? null : instructions,
    can_move_stage: input.can_move_stage,
    can_tag: input.can_tag,
    can_add_note: input.can_add_note,
    can_edit_lead: input.can_edit_lead,
  }
}
