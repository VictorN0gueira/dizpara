import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { INELIGIBLE_FOLLOWUP_STATUSES, isStageEligibleForFollowup } from './pipeline-followup-schema.ts'

Deno.test('isStageEligibleForFollowup - descartado e vendido nunca são elegíveis, independente do kind', () => {
  assert(!isStageEligibleForFollowup('descartado', 'perda'))
  assert(!isStageEligibleForFollowup('vendido', 'ganho'))
})

Deno.test('isStageEligibleForFollowup - estágios de sistema não-terminais e customizados não-terminais são elegíveis', () => {
  assert(isStageEligibleForFollowup('novo', 'entrada'))
  assert(isStageEligibleForFollowup('em_contato', 'em_andamento'))
  assert(isStageEligibleForFollowup('qualificado', null))
  assert(isStageEligibleForFollowup('custom_ab12cd34', 'em_andamento'))
  assert(isStageEligibleForFollowup('custom_ab12cd34', null))
})

Deno.test('isStageEligibleForFollowup - achado HIGH 2026-10-02: estágio CUSTOMIZADO com kind ganho/perda nunca é elegível', () => {
  assert(!isStageEligibleForFollowup('custom_perdido_concorrente', 'perda'))
  assert(!isStageEligibleForFollowup('custom_fechado_indicacao', 'ganho'))
})

Deno.test('INELIGIBLE_FOLLOWUP_STATUSES - contém exatamente os 2 terminais de sistema', () => {
  assertEquals([...INELIGIBLE_FOLLOWUP_STATUSES].sort(), ['descartado', 'vendido'])
})
