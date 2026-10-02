import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { onLeadStatusChanged } from './pipeline-followup-handlers.ts'
import { makeFakeSupabase, makeRule } from './pipeline-followup-test-fakes.ts'

Deno.test('onLeadStatusChanged - regra immediate pro novo estágio chama sendImmediate e registra sent pra contar no volume', async () => {
  const rule = makeRule({ trigger_type: 'immediate' })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  let sendImmediateCalledWith: unknown = null
  const sendImmediate = (r: unknown) => { sendImmediateCalledWith = r; return Promise.resolve(true) }

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate)

  assertEquals(sendImmediateCalledWith, rule)
  const sentInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule')
  assert(sentInsert)
  assertEquals(sentInsert.row.status, 'sent')
  assertEquals(sentInsert.row.rule_id, 'rule-1')
  assertEquals(sentInsert.row.lead_id, 'lead-1')
})

Deno.test('onLeadStatusChanged - regra inactivity pro novo estágio agenda scheduled_for no futuro, sem chamar sendImmediate', async () => {
  const rule = makeRule({ trigger_type: 'inactivity', delay_hours: 48 })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  let sendImmediateCalled = false
  const sendImmediate = () => { sendImmediateCalled = true; return Promise.resolve(true) }

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate)

  assertEquals(sendImmediateCalled, false)
  const pendingInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule')
  assert(pendingInsert)
  assertEquals(pendingInsert.row.status, 'pending')
  const scheduledFor = pendingInsert.row.scheduled_for as Date
  assert(scheduledFor.getTime() > Date.now())
})

Deno.test('onLeadStatusChanged - estágio terminal (descartado) nunca cria regra nem agenda, mesmo com regra configurada', async () => {
  const rule = makeRule({ status: 'descartado' })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [rule], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'em_contato', newStatus: 'descartado' }, () => Promise.resolve(true))
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule').length, 0)
})

Deno.test('onLeadStatusChanged - cancela agendamento pendente do ESTÁGIO ANTIGO ao sair dele', async () => {
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'em_contato', newStatus: 'qualificado' }, () => Promise.resolve(true))
  const cancelUpdate = calls.updates.find(u => u.table === 'pipeline_followup_schedule' && u.values.status === 'cancelled')
  assert(cancelUpdate)
  assertEquals(cancelUpdate.match.lead_id, 'lead-1')
})

Deno.test('onLeadStatusChanged - nenhuma regra pro novo estágio não insere nada', async () => {
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [], error: null } })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'qualificado' }, () => Promise.resolve(true))
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule').length, 0)
})

Deno.test('onLeadStatusChanged - 2 regras ativas no MESMO estágio disparam independentemente (immediate + immediate)', async () => {
  const ruleA = makeRule({ id: 'rule-a', trigger_type: 'immediate' })
  const ruleB = makeRule({ id: 'rule-b', trigger_type: 'immediate' })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [ruleA, ruleB], error: null } })
  const sentTo: string[] = []
  const sendImmediate = (r: { id: string }) => { sentTo.push(r.id); return Promise.resolve(true) }

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate)

  assertEquals(sentTo.sort(), ['rule-a', 'rule-b'])
  const sentInserts = calls.inserts.filter(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'sent')
  assertEquals(sentInserts.length, 2)
  assertEquals(sentInserts.map(i => i.row.rule_id).sort(), ['rule-a', 'rule-b'])
})
