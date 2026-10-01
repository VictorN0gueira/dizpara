import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { loadActiveStages, loadStageRule, prepareAiToolMode } from './ai-tools-context.ts'
import { DEFAULT_STAGE_RULE, DEFAULT_SYSTEM_STAGES } from './ai-tools-schema.ts'

type Result = { data: unknown; error: { message: string } | null }

// deno-lint-ignore no-explicit-any
function fakeSupabase(tables: Record<string, Result>): any {
  return {
    from(table: string) {
      const result = tables[table] ?? { data: null, error: null }
      // deno-lint-ignore no-explicit-any
      const chain: any = {}
      chain.select = () => chain
      chain.eq = () => chain
      chain.is = () => chain
      chain.order = () => Promise.resolve(result)
      chain.maybeSingle = () => Promise.resolve(result)
      return chain
    },
  }
}

const LEAD = { org_id: 'org-1', status: 'em_contato' }
const STAGE_ROWS = [
  { status: 'novo', label: 'Novo', kind: 'entrada', position: 0 },
  { status: 'em_contato', label: 'Em Contato', kind: 'em_andamento', position: 1 },
  { status: 'qualificado', label: 'Qualificado', kind: 'ganho', position: 2 },
  { status: 'descartado', label: 'Descartado', kind: 'perda', position: 3 },
  { status: 'custom_ab12cd34', label: 'Proposta\nenviada', kind: 'em_andamento', position: 4 },
]
const ON = { data: { ai_pipeline_tools_enabled: true }, error: null }

Deno.test('prepareAiToolMode - toggle desligado mantém o modo clássico', async () => {
  const supabase = fakeSupabase({ organizations: { data: { ai_pipeline_tools_enabled: false }, error: null } })
  assertEquals(await prepareAiToolMode(supabase, LEAD), { mode: 'classic' })
})

Deno.test('prepareAiToolMode - org não encontrada mantém o modo clássico', async () => {
  const supabase = fakeSupabase({ organizations: { data: null, error: null } })
  assertEquals(await prepareAiToolMode(supabase, LEAD), { mode: 'classic' })
})

Deno.test('prepareAiToolMode - falha ao ler o toggle é fail-closed (skip, nunca clássico)', async () => {
  const supabase = fakeSupabase({ organizations: { data: null, error: { message: 'timeout' } } })
  const result = await prepareAiToolMode(supabase, LEAD)
  assertEquals(result.mode, 'skip')
})

Deno.test('prepareAiToolMode - toggle ligado sem regra salva usa o default (5 tools)', async () => {
  const supabase = fakeSupabase({
    organizations: ON,
    ai_pipeline_stage_rules: { data: null, error: null },
    pipeline_stages: { data: STAGE_ROWS, error: null },
  })
  const result = await prepareAiToolMode(supabase, LEAD)
  assert(result.mode === 'tools')
  assertEquals(result.offeredToolNames, ['mover_estagio_pipeline', 'aplicar_tag', 'remover_tag', 'registrar_nota', 'editar_lead'])
  assertEquals(result.rule, { ...DEFAULT_STAGE_RULE })
  assertEquals(result.activeStages[4].label, 'Proposta enviada')
})

Deno.test('prepareAiToolMode - regra com can_edit_lead=false não oferece editar_lead', async () => {
  const supabase = fakeSupabase({
    organizations: ON,
    ai_pipeline_stage_rules: {
      data: { instructions: 'Mova pra proposta', can_move_stage: true, can_tag: true, can_edit_lead: false, can_add_note: true },
      error: null,
    },
    pipeline_stages: { data: STAGE_ROWS, error: null },
  })
  const result = await prepareAiToolMode(supabase, LEAD)
  assert(result.mode === 'tools')
  assert(!result.offeredToolNames.includes('editar_lead'))
  assertEquals(result.rule.instructions, 'Mova pra proposta')
})

Deno.test('prepareAiToolMode - estágio com as 4 capacidades desligadas vira skip (sem gastar cota)', async () => {
  const supabase = fakeSupabase({
    organizations: ON,
    ai_pipeline_stage_rules: {
      data: { instructions: null, can_move_stage: false, can_tag: false, can_edit_lead: false, can_add_note: false },
      error: null,
    },
    pipeline_stages: { data: STAGE_ROWS, error: null },
  })
  const result = await prepareAiToolMode(supabase, LEAD)
  assert(result.mode === 'skip')
  assert(result.reason.includes('em_contato'))
})

Deno.test('prepareAiToolMode - falha ao ler a regra do estágio é fail-closed (skip)', async () => {
  const supabase = fakeSupabase({
    organizations: ON,
    ai_pipeline_stage_rules: { data: null, error: { message: 'connection reset' } },
  })
  assertEquals((await prepareAiToolMode(supabase, LEAD)).mode, 'skip')
})

Deno.test('prepareAiToolMode - falha ao listar estágios ativos é fail-closed (skip, achado HIGH da review Task 22)', async () => {
  const supabase = fakeSupabase({
    organizations: ON,
    ai_pipeline_stage_rules: { data: null, error: null },
    pipeline_stages: { data: null, error: { message: 'connection reset' } },
  })
  const result = await prepareAiToolMode(supabase, LEAD)
  assertEquals(result.mode, 'skip')
})

Deno.test('loadActiveStages - lista vazia (org sem estágio customizado) cai nos 4 estágios de sistema', async () => {
  const vazio = await loadActiveStages(fakeSupabase({ pipeline_stages: { data: [], error: null } }), 'org-1')
  assertEquals(vazio, DEFAULT_SYSTEM_STAGES.map(s => ({ ...s })))
})

Deno.test('loadActiveStages - erro de consulta devolve null (fail-closed, achado HIGH da review Task 22 -- antes caía incorretamente no mesmo fallback de "lista vazia")', async () => {
  const comErro = await loadActiveStages(fakeSupabase({ pipeline_stages: { data: null, error: { message: 'x' } } }), 'org-1')
  assertEquals(comErro, null)
})

Deno.test('loadActiveStages - kind desconhecido vira null', async () => {
  const stages = await loadActiveStages(fakeSupabase({
    pipeline_stages: { data: [{ status: 'custom_x', label: 'X', kind: 'qualquer', position: 0 }], error: null },
  }), 'org-1')
  assertEquals(stages, [{ status: 'custom_x', label: 'X', kind: null }])
})

Deno.test('loadStageRule - linha salva com flags não-booleanas trata como desligado', async () => {
  const rule = await loadStageRule(fakeSupabase({
    ai_pipeline_stage_rules: { data: { instructions: 5, can_move_stage: 'sim', can_tag: true, can_edit_lead: null, can_add_note: true }, error: null },
  }), 'org-1', 'em_contato')
  assertEquals(rule, { instructions: null, can_move_stage: false, can_tag: true, can_edit_lead: false, can_add_note: true })
})
