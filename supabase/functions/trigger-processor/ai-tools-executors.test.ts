import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { execMoverEstagio } from './ai-tools-executors.ts'
import { AiToolDbError, AiToolLogicalError } from './ai-tools-retry.ts'
import { makeCtx, makeFakeSupabase, makeLead } from './ai-tools-test-fakes.ts'

Deno.test('execMoverEstagio - move pra estágio de sistema, notifica e cascateia lead_status_changed', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx, statusEvents } = makeCtx()
  const lead = makeLead()
  const moved = await execMoverEstagio(client, lead, { status: 'qualificado', motivo: 'Perguntou o preço' }, ctx)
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
  const moved = await execMoverEstagio(client, makeLead(), { status: 'custom_ab12cd34', motivo: 'Pediu proposta' }, ctx)
  assertEquals(moved?.label, 'Proposta enviada')
  assertEquals(calls.updates, [{ status: 'custom_ab12cd34' }])
})

Deno.test('execMoverEstagio - estágio fora dos oferecidos é erro lógico, sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'vendido', motivo: 'x' }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - estágio customizado excluído depois do prompt é erro lógico, sem UPDATE', async () => {
  const { client, calls } = makeFakeSupabase({ customStageActive: false })
  const { ctx } = makeCtx()
  await assertRejects(
    () => execMoverEstagio(client, makeLead(), { status: 'custom_ab12cd34', motivo: 'x' }, ctx),
    AiToolLogicalError,
  )
  assertEquals(calls.updates.length, 0)
})

Deno.test('execMoverEstagio - status ausente é erro lógico', async () => {
  const { client } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await assertRejects(() => execMoverEstagio(client, makeLead(), { motivo: 'x' }, ctx), AiToolLogicalError)
})

Deno.test('execMoverEstagio - lead já no estágio (UPDATE no-op) não notifica nem cascateia', async () => {
  const { client, calls } = makeFakeSupabase({ leadUpdates: [{ data: null, error: null }] })
  const { ctx, statusEvents } = makeCtx()
  const lead = makeLead()
  const moved = await execMoverEstagio(client, lead, { status: 'qualificado', motivo: 'x' }, ctx)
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
    () => execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x' }, ctx),
    AiToolDbError,
  )
  assertEquals(calls.updates.length, 1)
  assertEquals(sleeps, [])
})

Deno.test('execMoverEstagio - erro transitório é retentado e cascateia uma vez só', async () => {
  const transient = { data: null, error: { message: 'fetch failed', code: '' } }
  const { client, calls } = makeFakeSupabase({
    leadUpdates: [transient, transient, { data: { id: 'lead-1' }, error: null }],
  })
  const { ctx, statusEvents, sleeps } = makeCtx()
  const moved = await execMoverEstagio(client, makeLead(), { status: 'qualificado', motivo: 'x' }, ctx)
  assertEquals(moved?.status, 'qualificado')
  assertEquals(calls.updates.length, 3)
  assertEquals(sleeps, [300, 800])
  assertEquals(statusEvents.length, 1)
})

Deno.test('execMoverEstagio - sem motivo usa texto padrão na notificação', async () => {
  const { client, calls } = makeFakeSupabase()
  const { ctx } = makeCtx()
  await execMoverEstagio(client, makeLead(), { status: 'descartado' }, ctx)
  const notif = calls.inserts.find(i => i.table === 'notifications')
  assert(notif)
  assertEquals(notif.row.body, 'Movido pela IA qualificadora a partir da conversa no WhatsApp.')
  assertEquals(notif.row.type, 'info')
})
