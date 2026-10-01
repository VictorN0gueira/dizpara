import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { INELIGIBLE_FOLLOWUP_STATUSES, isStageEligibleForFollowup } from './pipeline-followup-schema.ts'

Deno.test('isStageEligibleForFollowup - descartado e vendido nunca são elegíveis', () => {
  assert(!isStageEligibleForFollowup('descartado'))
  assert(!isStageEligibleForFollowup('vendido'))
})

Deno.test('isStageEligibleForFollowup - estágios de sistema não-terminais e customizados são elegíveis', () => {
  assert(isStageEligibleForFollowup('novo'))
  assert(isStageEligibleForFollowup('em_contato'))
  assert(isStageEligibleForFollowup('qualificado'))
  assert(isStageEligibleForFollowup('custom_ab12cd34'))
})

Deno.test('INELIGIBLE_FOLLOWUP_STATUSES - contém exatamente os 2 terminais', () => {
  assertEquals([...INELIGIBLE_FOLLOWUP_STATUSES].sort(), ['descartado', 'vendido'])
})
