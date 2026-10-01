import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  type ActiveStage,
  type AiStageRule,
  DEFAULT_STAGE_RULE,
  buildToolsForStage,
  isAiEditableLeadField,
  isAiOriginTag,
  isStageKind,
  sanitizeStageLabel,
} from './ai-tools-schema.ts'

const STAGES: ActiveStage[] = [
  { status: 'novo', label: 'Novo', kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', kind: 'ganho' },
  { status: 'descartado', label: 'Descartado', kind: 'perda' },
  { status: 'custom_ab12cd34', label: 'Proposta enviada', kind: 'em_andamento' },
]

const names = (rule: AiStageRule, stages: ActiveStage[] = STAGES) =>
  buildToolsForStage(rule, stages).map(t => t.function.name)

Deno.test('buildToolsForStage - regra default oferece as 5 tools na ordem fixa', () => {
  assertEquals(names({ ...DEFAULT_STAGE_RULE }), [
    'mover_estagio_pipeline', 'aplicar_tag', 'remover_tag', 'registrar_nota', 'editar_lead',
  ])
})

Deno.test('buildToolsForStage - can_edit_lead=false nem inclui editar_lead no array', () => {
  assertEquals(names({ ...DEFAULT_STAGE_RULE, can_edit_lead: false }), [
    'mover_estagio_pipeline', 'aplicar_tag', 'remover_tag', 'registrar_nota',
  ])
})

Deno.test('buildToolsForStage - can_tag=false tira aplicar_tag E remover_tag', () => {
  assertEquals(names({ ...DEFAULT_STAGE_RULE, can_tag: false }), [
    'mover_estagio_pipeline', 'registrar_nota', 'editar_lead',
  ])
})

Deno.test('buildToolsForStage - todas as capacidades desligadas devolve array vazio', () => {
  assertEquals(names({ instructions: null, can_move_stage: false, can_tag: false, can_edit_lead: false, can_add_note: false }), [])
})

Deno.test('buildToolsForStage - sem nenhum estágio ativo o mover não é oferecido', () => {
  assertEquals(names({ ...DEFAULT_STAGE_RULE }, []), ['aplicar_tag', 'remover_tag', 'registrar_nota', 'editar_lead'])
})

Deno.test('buildToolsForStage - enum de status do mover lista exatamente os slugs ativos, com label na descrição, e exige confianca (achado HIGH da review Task 22)', () => {
  const mover = buildToolsForStage({ ...DEFAULT_STAGE_RULE }, STAGES)[0]
  assertEquals(mover.function.parameters.properties.status.enum, [
    'novo', 'em_contato', 'qualificado', 'descartado', 'custom_ab12cd34',
  ])
  assertStringIncludes(mover.function.description, '"custom_ab12cd34" = Proposta enviada (em andamento)')
  assertEquals(mover.function.parameters.required, ['status', 'motivo', 'confianca'])
  assertEquals(mover.function.parameters.properties.confianca.type, 'number')
  assertEquals(mover.function.parameters.additionalProperties, false)
})

Deno.test('buildToolsForStage - enum de campo do editar_lead é a allowlist fixa', () => {
  const editar = buildToolsForStage({ ...DEFAULT_STAGE_RULE }, STAGES).find(t => t.function.name === 'editar_lead')
  assert(editar)
  assertEquals(editar.function.parameters.properties.campo.enum, ['name', 'email', 'phone', 'city', 'category'])
})

Deno.test('buildToolsForStage - registrar_nota só exige "nota"; confianca/pontos_fortes/pontos_atencao são opcionais', () => {
  const nota = buildToolsForStage({ ...DEFAULT_STAGE_RULE }, STAGES).find(t => t.function.name === 'registrar_nota')
  assert(nota)
  assertEquals(nota.function.parameters.required, ['nota'])
  assertEquals(nota.function.parameters.properties.confianca.type, 'number')
  assertEquals(nota.function.parameters.properties.pontos_fortes.type, 'array')
  assertEquals(nota.function.parameters.properties.pontos_fortes.items, { type: 'string' })
})

Deno.test('isAiOriginTag - reconhece sufixo -ia e as exceções fixas do modo clássico (achado HIGH da review Task 22 -- decisão do dono: restringir remover_tag)', () => {
  assert(isAiOriginTag('qualificado-ia'))
  assert(isAiOriginTag('descartado-ia'))
  assert(isAiOriginTag('bot-detectado'))
  assert(isAiOriginTag('lead-suspeito-ia'))
  assert(!isAiOriginTag('vip'))
  assert(!isAiOriginTag('não-contatar'))
})

Deno.test('buildToolsForStage - remover_tag menciona a restrição de origem na descrição', () => {
  const remover = buildToolsForStage({ ...DEFAULT_STAGE_RULE }, STAGES).find(t => t.function.name === 'remover_tag')
  assert(remover)
  assertStringIncludes(remover.function.description, 'aplicadas pela própria IA')
})

Deno.test('isAiEditableLeadField - aceita só a allowlist', () => {
  assert(isAiEditableLeadField('city'))
  // 'notes' NÃO é editável pela IA (decisão do dono, revisão pré-execução):
  // deixar o modelo substituir as observações inteiras do lead por engano
  // é risco de perda de dado sem benefício -- registrar_nota já cobre isso.
  assert(!isAiEditableLeadField('notes'))
  assert(!isAiEditableLeadField('status'))
  assert(!isAiEditableLeadField('org_id'))
  assert(!isAiEditableLeadField('tags'))
})

Deno.test('isStageKind - reconhece só os 4 kinds conhecidos', () => {
  assert(isStageKind('ganho'))
  assert(!isStageKind('outro'))
  assert(!isStageKind(null))
})

Deno.test('sanitizeStageLabel - remove quebra de linha/aspas e corta em 40 chars', () => {
  assertEquals(sanitizeStageLabel('Proposta\n"enviada"'), 'Proposta enviada')
  assertEquals(sanitizeStageLabel('x'.repeat(60)).length, 40)
  assertEquals(sanitizeStageLabel('   '), 'Sem nome')
})
