import { describe, it, expect } from 'vitest'
import {
  AI_STAGE_RULE_INSTRUCTIONS_MAX,
  DEFAULT_AI_STAGE_RULE_INPUT,
  editableStagesForAi,
  ruleInputFor,
  summarizeRule,
  toRuleUpsertRow,
  validateRuleInput,
  type AiStageRuleRow,
} from '../aiStageRules'
import type { PipelineStage } from '@/features/pipeline/components/KanbanBoard'

const STAGES: PipelineStage[] = [
  { status: 'novo', label: 'Novo', color: '#09C0E0', position: 0, is_system: true, kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', color: '#008BFE', position: 1, is_system: true, kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', color: '#22c55e', position: 2, is_system: true, kind: 'ganho' },
  { status: 'descartado', label: 'Descartado', color: '#a1a1aa', position: 3, is_system: true, kind: 'perda' },
  { status: 'vendido', label: 'Vendido', color: '#16a34a', position: 4, is_system: true, kind: 'ganho' },
  { status: 'custom_ab12cd34', label: 'Proposta enviada', color: '#f59e0b', position: 5, is_system: false, kind: 'em_andamento' },
]

function row(overrides: Partial<AiStageRuleRow> = {}): AiStageRuleRow {
  return {
    org_id: 'org-1', status: 'em_contato', instructions: null,
    can_move_stage: true, can_tag: true, can_add_note: true, can_edit_lead: true,
    ...overrides,
  }
}

describe('editableStagesForAi', () => {
  it('esconde Descartado e Vendido (a IA nunca age nesses estágios)', () => {
    expect(editableStagesForAi(STAGES).map(s => s.status)).toEqual(['novo', 'em_contato', 'qualificado', 'custom_ab12cd34'])
  })
})

describe('ruleInputFor', () => {
  it('estágio sem linha salva devolve o default com isDefault=true', () => {
    expect(ruleInputFor('novo', [row()])).toEqual({ input: { ...DEFAULT_AI_STAGE_RULE_INPUT }, isDefault: true })
  })

  it('estágio com linha salva devolve os valores dela; instrução nula vira string vazia', () => {
    expect(ruleInputFor('em_contato', [row({ can_edit_lead: false })])).toEqual({
      input: { instructions: '', can_move_stage: true, can_tag: true, can_add_note: true, can_edit_lead: false },
      isDefault: false,
    })
  })
})

describe('summarizeRule', () => {
  it('estágio no padrão', () => {
    expect(summarizeRule({ ...DEFAULT_AI_STAGE_RULE_INPUT }, true)).toBe('Padrão: todas as ações liberadas')
  })

  it('lista só as capacidades ligadas, na ordem fixa', () => {
    expect(summarizeRule({ ...DEFAULT_AI_STAGE_RULE_INPUT, can_tag: false, can_edit_lead: false }, false))
      .toBe('Mover de estágio · Registrar anotação')
  })

  it('todas desligadas', () => {
    expect(summarizeRule({ instructions: '', can_move_stage: false, can_tag: false, can_add_note: false, can_edit_lead: false }, false))
      .toBe('A IA não age neste estágio')
  })

  it('indica quando há instrução configurada', () => {
    expect(summarizeRule({ ...DEFAULT_AI_STAGE_RULE_INPUT, instructions: 'Mova se pedir proposta' }, false))
      .toBe('Mover de estágio · Aplicar e remover tags · Registrar anotação · Editar dados do lead · com instrução')
  })
})

describe('validateRuleInput', () => {
  it('aceita instrução com até 500 caracteres', () => {
    expect(validateRuleInput({ ...DEFAULT_AI_STAGE_RULE_INPUT, instructions: 'x'.repeat(500) })).toBeNull()
  })

  it('recusa instrução com 501 caracteres', () => {
    expect(validateRuleInput({ ...DEFAULT_AI_STAGE_RULE_INPUT, instructions: 'x'.repeat(501) }))
      .toBe(`A instrução pode ter no máximo ${AI_STAGE_RULE_INSTRUCTIONS_MAX} caracteres.`)
  })
})

describe('toRuleUpsertRow', () => {
  it('apara a instrução e grava null quando ela fica vazia', () => {
    expect(toRuleUpsertRow('org-1', 'em_contato', { ...DEFAULT_AI_STAGE_RULE_INPUT, instructions: '   ' }).instructions).toBeNull()
    expect(toRuleUpsertRow('org-1', 'em_contato', { ...DEFAULT_AI_STAGE_RULE_INPUT, instructions: '  Mova se pedir proposta  ' })).toEqual({
      org_id: 'org-1', status: 'em_contato', instructions: 'Mova se pedir proposta',
      can_move_stage: true, can_tag: true, can_add_note: true, can_edit_lead: true,
    })
  })
})
