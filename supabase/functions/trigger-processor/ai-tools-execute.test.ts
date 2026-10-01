import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { executeAiToolCalls, runToolModeResponse } from './ai-tools-execute.ts'
import { TEST_STAGES, makeCtx, makeFakeSupabase, makeLead } from './ai-tools-test-fakes.ts'

Deno.test('executeAiToolCalls - registrar_nota roda sempre por último e enxerga a movimentação da mesma resposta', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const result = await executeAiToolCalls(client, makeLead(), [
    { id: '1', name: 'registrar_nota', args: { nota: 'Perguntou o preço' } },
    { id: '2', name: 'mover_estagio_pipeline', args: { status: 'qualificado', motivo: 'Perguntou o preço', confianca: 0.9 } },
    { id: '3', name: 'aplicar_tag', args: { tag: 'qualificado-ia' } },
  ], ctx)
  assertEquals(result.toolsCalled, ['mover_estagio_pipeline', 'aplicar_tag', 'registrar_nota'])
  assert(result.outcomes.every(o => o.ok))
  const noteCall = calls.rpcs.find(r => r.fn === 'append_lead_ai_note_atomic')
  assert(noteCall)
  const entry = noteCall.args.p_entry as Record<string, unknown>
  assertEquals(entry.altera_pipeline, true)
  assertEquals(entry.sentimento, 'positivo')
})

Deno.test('executeAiToolCalls - falha de uma tool não interrompe as outras e vira só log de servidor', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const result = await executeAiToolCalls(client, makeLead(), [
    { id: '1', name: 'editar_lead', args: { campo: 'status', valor: 'vendido' } },
    { id: '2', name: 'aplicar_tag', args: { tag: 'quente' } },
  ], ctx)
  assertEquals(result.outcomes.map(o => [o.name, o.ok, o.logical]), [
    ['editar_lead', false, true],
    ['aplicar_tag', true, false],
  ])
  const errLog = calls.inserts.find(i => i.table === 'platform_error_log')
  assert(errLog)
  assertEquals(errLog.row.severity, 'warning')
  assertEquals(errLog.row.function_name, 'trigger-processor')
  const context = errLog.row.error_context as Record<string, unknown>
  assertEquals(context.tool, 'editar_lead')
  assertEquals(context.logical, true)
  assertEquals(context.arg_keys, ['campo', 'valor'])
  // Falha nunca vira nota visível no lead (spec) ...
  assertEquals(calls.rpcs.filter(r => r.fn === 'append_lead_ai_note_atomic').length, 0)
  // ... e o VALOR do argumento (possível dado pessoal) não vai pro log.
  assert(!JSON.stringify(errLog.row).includes('vendido'))
})

Deno.test('executeAiToolCalls - erro transitório esgota 3 retries (4 tentativas) e segue', async () => {
  const transient = { data: null, error: { message: 'connection reset', code: '' } }
  const { client, calls } = makeFakeSupabase({ rpc: { add_lead_tag_atomic: [transient, transient, transient, transient] } })
  const { ctx, sleeps } = makeCtx()
  const result = await executeAiToolCalls(client, makeLead(), [{ id: '1', name: 'aplicar_tag', args: { tag: 'quente' } }], ctx)
  assertEquals(calls.rpcs.length, 4)
  assertEquals(sleeps, [300, 800, 1500])
  assertEquals(result.outcomes, [{ name: 'aplicar_tag', ok: false, logical: false, error: 'connection reset' }])
})

Deno.test('executeAiToolCalls - lista vazia não toca no banco', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const result = await executeAiToolCalls(client, makeLead(), [], ctx)
  assertEquals(result, { toolsCalled: [], outcomes: [] })
  assertEquals(calls, { updates: [], rpcs: [], inserts: [] })
})

Deno.test('runToolModeResponse - descarta tool não oferecida e loga o custo com tools_called', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const response = {
    choices: [{
      message: {
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'aplicar_tag', arguments: '{"tag":"quente"}' } },
          { id: 'c2', type: 'function', function: { name: 'editar_lead', arguments: '{"campo":"city","valor":"Campinas"}' } },
        ],
      },
    }],
    usage: { prompt_tokens: 1200, completion_tokens: 60 },
  }
  const result = await runToolModeResponse(
    client, makeLead(), response,
    { offeredToolNames: ['aplicar_tag'], activeStages: TEST_STAGES },
    ctx.onStatusChanged, ctx.retry,
  )
  assertEquals(result.toolsCalled, ['aplicar_tag'])
  // editar_lead não foi oferecida (can_edit_lead=false) -> nunca executa
  assertEquals(calls.updates.length, 0)
  const usage = calls.inserts.find(i => i.table === 'ai_usage_log')
  assert(usage)
  assertEquals(usage.row.tools_called, ['aplicar_tag'])
  assertEquals(usage.row.usage_site, 'trigger_processor_ai_qualify')
  assertEquals(usage.row.model, 'gpt-4o')
  assertEquals(usage.row.input_tokens, 1200)
  assertEquals(usage.row.output_tokens, 60)
})

Deno.test('runToolModeResponse - resposta só com texto loga custo com tools_called vazio', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const result = await runToolModeResponse(
    client, makeLead(),
    { choices: [{ message: { content: '{"classification":"neutro"}' } }], usage: { prompt_tokens: 900, completion_tokens: 12 } },
    { offeredToolNames: ['aplicar_tag'], activeStages: TEST_STAGES },
    ctx.onStatusChanged, ctx.retry,
  )
  assertEquals(result.toolsCalled, [])
  const usage = calls.inserts.find(i => i.table === 'ai_usage_log')
  assert(usage)
  assertEquals(usage.row.tools_called, [])
})
