import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { execAplicarTag, execEditarLead, execMoverEstagio, execRegistrarNota, execRemoverTag } from './ai-tools-executors.ts'
import { AiToolDbError, AiToolLogicalError } from './ai-tools-retry.ts'
import { makeCtx, makeFakeSupabase, makeLead } from './ai-tools-test-fakes.ts'

Deno.test('execMoverEstagio - move pra estágio de sistema, notifica e cascateia lead_status_changed', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx, statusEvents } = makeCtx()
  const lead = makeLead()
  const moved = await execMoverEstagio(client, lead, { status: 'qualificado', motivo: 'Perguntou o preço', confianca: 0.9 }, ctx)
  assertEquals(moved?.status, 'qualificado')
  assertEquals(calls.updates, [{ status: 'qualificado' }])
  assertEquals(lead.status, 'qualificado')
  assertEquals(statusEvents, [['em_contato', 'qualificado']])
  const notif = calls.inserts.find(i => i.table === 'notifications')
  assert(notif)
  assertEquals(notif.row.body, 'Perguntou o preço')
  assertEquals(notif.row.type, 'success')
  assertEquals(notif.row.link, '/pipeline')
})

Deno.test('execMoverEstagio - estágio customizado ativo passa pelo isAllowedLeadStatus', async () => {
  const { client, calls } = makeFakeSupabase({ customStageActive: true })
  const { ctx } = makeCtx()
  const moved = await execMoverEstagio(client, makeLead(), { status: 'custom_ab12cd34', motivo: 'Pediu proposta', confianca: 0.9 }, ctx)
  assertEquals(moved?.label, 'Proposta enviada')
  assertEquals(calls.updates, [{ status: 'custom_ab12cd34' }])
})

Deno.test('execMoverEstagio - estágio fora dos oferecidos é erro lógico, sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'vendido', motivo: 'x', confianca: 0.9 }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - estágio customizado excluído depois do prompt é erro lógico, sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase({ customStageActive: false })
  const { ctx } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'custom_ab12cd34', motivo: 'x', confianca: 0.9 }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - status ausente é erro lógico', async () => {
  const { client } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execMoverEstagio(client, makeLead(), { motivo: 'x', confianca: 0.9 }, ctx), AiToolLogicalError)
})

Deno.test('execMoverEstagio - confianca ausente é erro lógico, sem UPDATE (achado HIGH da review Task 22, decisão do dono: gate de confiança)', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x' }, ctx), AiToolLogicalError)
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - confianca abaixo do threshold (0.85) é erro lógico, sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x', confianca: 0.84 }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - confianca exatamente no threshold (0.85) é aceita', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x', confianca: 0.85 }, ctx)
  assertEquals(calls.updates.length, 1)
})

Deno.test('execMoverEstagio - lead já no estágio (UPDATE no-op) não notifica nem cascateia', async () => {
  const { client, calls } = makeFakeSupabase({ leadUpdates: [{ data: null, error: null }] })
  const { ctx, statusEvents } = makeCtx()
  const lead = makeLead()
  const moved = await execMoverEstagio(client, lead, { status: 'qualificado', motivo: 'x', confianca: 0.9 }, ctx)
  assertEquals(moved, null)
  assertEquals(lead.status, 'em_contato')
  assertEquals(statusEvents.length, 0)
  assertEquals(calls.inserts.length, 0)
})

Deno.test('execMoverEstagio - check_violation do banco é lógico: 1 tentativa só', async () => {
  const { client, calls } = makeFakeSupabase({
    leadUpdates: [{ data: null, error: { message: 'status de lead inválido', code: '23514' } }],
  })
  const { ctx, sleeps } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x', confianca: 0.9 }, ctx),
    AiToolDbError,
  )
  assertEquals(calls.updates.length, 1)
  assertEquals(sleeps, [])
})

Deno.test('execMoverEstagio - erro transitório ao reverificar estágio customizado é retentado, não vira erro lógico permanente (achado HIGH da review Task 22)', async () => {
  const transient = { data: null, error: { message: 'connection reset', code: '' } }
  const { client, calls } = makeFakeSupabase({
    pipelineStageChecks: [transient, transient, { data: { status: 'custom_ab12cd34' }, error: null }],
  })
  const { ctx, sleeps } = makeCtx()
  const moved = await execMoverEstagio(client, makeLead(), { status: 'custom_ab12cd34', motivo: 'x', confianca: 0.9 }, ctx)
  assertEquals(moved?.status, 'custom_ab12cd34')
  assertEquals(sleeps, [300, 800])
  assertEquals(calls.updates.length, 1)
})

Deno.test('execMoverEstagio - erro transitório é retentado e cascateia uma vez só', async () => {
  const transient = { data: null, error: { message: 'fetch failed', code: '' } }
  const { client, calls } = makeFakeSupabase({
    leadUpdates: [transient, transient, { data: { id: 'lead-1' }, error: null }],
  })
  const { ctx, statusEvents, sleeps } = makeCtx()
  const moved = await execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x', confianca: 0.9 }, ctx)
  assertEquals(moved?.status, 'qualificado')
  assertEquals(calls.updates.length, 3)
  assertEquals(sleeps, [300, 800])
  assertEquals(statusEvents.length, 1)
})

Deno.test('execMoverEstagio - falha ao notificar não derruba a tool, mas vira platform_error_log (achado LOW da review Task 22 -- antes só console.warn, invisível em /admin/sistema)', async () => {
  const { client, calls } = makeFakeSupabase()
  const originalFrom = client.from.bind(client)
  // deno-lint-ignore no-explicit-any
  client.from = (table: string) => {
    if (table === 'notifications') return { insert: () => Promise.resolve({ error: { message: 'insert falhou' } }) }
    return originalFrom(table)
  }
  const { ctx, statusEvents } = makeCtx()
  const lead = makeLead()
  const moved = await execMoverEstagio(client, lead, { status: 'qualificado', motivo: 'x', confianca: 0.9 }, ctx)
  assertEquals(moved?.status, 'qualificado')
  assertEquals(statusEvents.length, 1)
  const errLog = calls.inserts.find(i => i.table === 'platform_error_log')
  assert(errLog)
  assertEquals(errLog.row.severity, 'warning')
})

Deno.test('execMoverEstagio - sem motivo usa texto padrão na notificação', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execMoverEstagio(client, makeLead(), { status: 'descartado', confianca: 0.9 }, ctx)
  const notif = calls.inserts.find(i => i.table === 'notifications')
  assert(notif)
  assertEquals(notif.row.body, 'Movido pela IA qualificadora a partir da conversa no WhatsApp.')
  assertEquals(notif.row.type, 'info')
})

Deno.test('execAplicarTag - chama add_lead_tag_atomic com tag aparada e sincroniza lead.tags', async () => {
  const { client, calls } = makeFakeSupabase({
    rpc: { add_lead_tag_atomic: [{ data: { tags: ['qualificado-ia'], changed: true }, error: null }] },
  })
  const { ctx } = makeCtx()
  const lead = makeLead()
  await execAplicarTag(client, lead, { tag: '  qualificado-ia ' }, ctx)
  assertEquals(calls.rpcs, [
    { fn: 'add_lead_tag_atomic', args: { p_lead_id: 'lead-1', p_org_id: 'org-1', p_tag: 'qualificado-ia' } },
  ])
  assertEquals(lead.tags, ['qualificado-ia'])
})

Deno.test('execAplicarTag - changed=false (lead não encontrado/org mismatch) não sobrescreve lead.tags em memória com o fallback vazio da RPC (achado MEDIUM da review Task 22)', async () => {
  const { client } = makeFakeSupabase({
    rpc: { add_lead_tag_atomic: [{ data: { tags: [], changed: false }, error: null }] },
  })
  const { ctx } = makeCtx()
  const lead = makeLead({ tags: ['frio', 'quente'] })
  await execAplicarTag(client, lead, { tag: 'novo' }, ctx)
  assertEquals(lead.tags, ['frio', 'quente'])
})

Deno.test('execAplicarTag - tag acima de 50 caracteres é erro lógico, sem RPC', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execAplicarTag(client, makeLead(), { tag: 'x'.repeat(51) }, ctx), AiToolLogicalError)
  assertEquals(calls.rpcs.length, 0)
})

Deno.test('execAplicarTag - tag vazia é erro lógico', async () => {
  const { client } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execAplicarTag(client, makeLead(), { tag: '   ' }, ctx), AiToolLogicalError)
})

Deno.test('execRemoverTag - chama remove_lead_tag_atomic e sincroniza lead.tags (tag de origem-IA)', async () => {
  const { client, calls } = makeFakeSupabase({
    rpc: { remove_lead_tag_atomic: [{ data: { tags: [], changed: true }, error: null }] },
  })
  const { ctx } = makeCtx()
  const lead = makeLead({ tags: ['bot-detectado'] })
  await execRemoverTag(client, lead, { tag: 'bot-detectado' }, ctx)
  assertEquals(calls.rpcs[0].fn, 'remove_lead_tag_atomic')
  assertEquals(calls.rpcs[0].args.p_tag, 'bot-detectado')
  assertEquals(lead.tags, [])
})

Deno.test('execRemoverTag - tag que não é de origem-IA é erro lógico, sem RPC (achado HIGH da review Task 22, decisão do dono: restringir escopo)', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execRemoverTag(client, makeLead({ tags: ['vip'] }), { tag: 'vip' }, ctx), AiToolLogicalError)
  assertEquals(calls.rpcs.length, 0)
})

Deno.test('execRemoverTag - changed=false não sobrescreve lead.tags em memória com o fallback vazio da RPC (achado MEDIUM da review Task 22)', async () => {
  const { client } = makeFakeSupabase({
    rpc: { remove_lead_tag_atomic: [{ data: { tags: [], changed: false }, error: null }] },
  })
  const { ctx } = makeCtx()
  const lead = makeLead({ tags: ['bot-detectado', 'frio'] })
  await execRemoverTag(client, lead, { tag: 'bot-detectado' }, ctx)
  assertEquals(lead.tags, ['bot-detectado', 'frio'])
})

Deno.test('execRegistrarNota - sem confianca grava nota simples (sem pontos_fortes/atencao)', async () => {
  const { client, calls } = makeFakeSupabase({ rpc: { append_lead_ai_note_atomic: [{ data: [], error: null }] } })
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'Pediu orçamento pra 3 lojas' }, ctx, null)
  assertEquals(calls.rpcs[0].fn, 'append_lead_ai_note_atomic')
  const entry = calls.rpcs[0].args.p_entry as Record<string, unknown>
  assertEquals(entry.origem, 'gatilho')
  assertEquals(entry.classificacao, 'anotação')
  assertEquals(entry.sentimento, 'neutro')
  assertEquals(entry.confianca, null)
  assertEquals(entry.pontos_fortes, [])
  assertEquals(entry.pontos_atencao, [])
  assertEquals(entry.recomendacao, 'Pediu orçamento pra 3 lojas')
  assertEquals(entry.altera_pipeline, false)
  assertEquals(entry.texto_legado, null)
  assert(typeof entry.data === 'string' && entry.data.endsWith('-03:00'))
})

Deno.test('execRegistrarNota - com confianca grava qualificação de perfil rica (via buildAiNoteEntry)', async () => {
  const { client, calls } = makeFakeSupabase({ rpc: { append_lead_ai_note_atomic: [{ data: [], error: null }] } })
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), {
    nota: 'Lead promissor, já avaliou preços',
    confianca: 0.8,
    pontos_fortes: ['Avaliação Google: 5 (10 avaliações)', 'Sem site cadastrado — pode precisar do serviço'],
    pontos_atencao: ['x'.repeat(10), 1, null, 'y'.repeat(10)],
  }, ctx, null)
  const entry = calls.rpcs[0].args.p_entry as Record<string, unknown>
  assertEquals(entry.confianca, 0.8)
  assertEquals(entry.pontos_fortes, ['Avaliação Google: 5 (10 avaliações)', 'Sem site cadastrado — pode precisar do serviço'])
  // Mesma sanitização de buildAiNoteEntry: item não-string descartado, teto de 3.
  assertEquals(entry.pontos_atencao, ['x'.repeat(10), 'y'.repeat(10)])
  assertEquals(entry.recomendacao, 'Lead promissor, já avaliou preços')
  assertEquals(entry.classificacao, 'Qualificação da IA')
})

Deno.test('execRegistrarNota - com confianca E movedTo usa o label do estágio como classificacao e o sentimento do kind do estágio (achado HIGH da review Task 22 -- antes ficava sempre "neutro")', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'Fechou', confianca: 0.95 }, ctx, { status: 'qualificado', label: 'Qualificado', kind: 'ganho' })
  const entry = calls.rpcs[0].args.p_entry as Record<string, unknown>
  assertEquals(entry.classificacao, 'Qualificado')
  assertEquals(entry.altera_pipeline, true)
  assertEquals(entry.sentimento, 'positivo')
})

Deno.test('execRegistrarNota - com confianca E movedTo pra estágio de perda grava sentimento negativo', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'Pediu pra sair', confianca: 0.9 }, ctx, { status: 'descartado', label: 'Descartado', kind: 'perda' })
  assertEquals((calls.rpcs[0].args.p_entry as Record<string, unknown>).sentimento, 'negativo')
})

Deno.test('execRegistrarNota - confianca fora de 0..1 é tratada como ausente (nota simples)', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'x', confianca: 1.5 }, ctx, null)
  assertEquals((calls.rpcs[0].args.p_entry as Record<string, unknown>).confianca, null)
})

Deno.test('execRegistrarNota - nota depois de mover pra estágio de ganho marca altera_pipeline e sentimento positivo', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'Quer fechar' }, ctx, { status: 'qualificado', label: 'Qualificado', kind: 'ganho' })
  const entry = calls.rpcs[0].args.p_entry as Record<string, unknown>
  assertEquals(entry.altera_pipeline, true)
  assertEquals(entry.sentimento, 'positivo')
  assertEquals(entry.classificacao, 'Qualificado')
})

Deno.test('execRegistrarNota - nota depois de mover pra estágio de perda tem sentimento negativo', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'Pediu pra sair' }, ctx, { status: 'descartado', label: 'Descartado', kind: 'perda' })
  assertEquals((calls.rpcs[0].args.p_entry as Record<string, unknown>).sentimento, 'negativo')
})

Deno.test('execRegistrarNota - nota acima de 500 caracteres é truncada, não rejeitada', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execRegistrarNota(client, makeLead(), { nota: 'y'.repeat(700) }, ctx, null)
  assertEquals(((calls.rpcs[0].args.p_entry as Record<string, unknown>).recomendacao as string).length, 500)
})

Deno.test('execEditarLead - campo da allowlist faz UPDATE escopado e sincroniza o lead', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  const lead = makeLead()
  await execEditarLead(client, lead, { campo: 'city', valor: ' Campinas ' }, ctx)
  assertEquals(calls.updates, [{ city: 'Campinas' }])
  assertEquals(lead.city, 'Campinas')
})

Deno.test('execEditarLead - campo fora da allowlist (status) é rejeitado sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(
    () => execEditarLead(client, makeLead(), { campo: 'status', valor: 'vendido' }, ctx),
    AiToolLogicalError,
    'Campo não permitido para atualização direta',
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execEditarLead - campo fora da allowlist (org_id) é rejeitado sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(
    () => execEditarLead(client, makeLead(), { campo: 'org_id', valor: 'outra-org' }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execEditarLead - e-mail em formato inválido é erro lógico', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execEditarLead(client, makeLead(), { campo: 'email', valor: 'sem-arroba' }, ctx), AiToolLogicalError)
  assertEquals(calls.updates.length, 0)
})

Deno.test('execEditarLead - telefone com menos de 8 dígitos é erro lógico', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execEditarLead(client, makeLead(), { campo: 'phone', valor: '1234-56' }, ctx), AiToolLogicalError)
  assertEquals(calls.updates.length, 0)
})

Deno.test('execEditarLead - valor acima do teto é rejeitado, não truncado', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execEditarLead(client, makeLead(), { campo: 'name', valor: 'n'.repeat(201) }, ctx), AiToolLogicalError)
  assertEquals(calls.updates.length, 0)
})

Deno.test('execEditarLead - lead não encontrado na org (UPDATE sem linha) é erro lógico', async () => {
  const { client } = makeFakeSupabase({ leadUpdates: [{ data: null, error: null }] })
  const { ctx } = makeCtx()
  await assertRejects(() => execEditarLead(client, makeLead(), { campo: 'city', valor: 'Campinas' }, ctx), AiToolLogicalError)
})
