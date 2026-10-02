import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { onLeadStatusChanged, processFollowupDue } from './pipeline-followup-handlers.ts'
import { makeFakeSupabase, makeLead, makeRule, makeSchedule } from './pipeline-followup-test-fakes.ts'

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

function makeFakeSupabaseForProcessing(opts: {
  schedule?: ReturnType<typeof makeSchedule>
  rule?: ReturnType<typeof makeRule>
  lead?: ReturnType<typeof makeLead>
  inboundSince?: unknown[]
  volumeCount?: number
} = {}) {
  const schedule = opts.schedule ?? makeSchedule()
  const rule = opts.rule ?? makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: null, max_attempts: 1 })
  const lead = opts.lead ?? makeLead()
  const { client, calls } = makeFakeSupabase({
    pipeline_followup_schedule: { data: schedule, error: null },
    pipeline_followup_rules: { data: rule, error: null },
    leads: { data: lead, error: null },
    whatsapp_messages: { data: opts.inboundSince ?? [], error: null },
  })
  return { client, calls, schedule, rule, lead }
}

Deno.test('processFollowupDue - envia, sem repeat_interval_hours vira exhausted', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing()
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'exhausted')
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assert(update)
  assertEquals(update.values.status, 'exhausted')
})

Deno.test('processFollowupDue - envia e reagenda quando repeat_interval_hours permite mais tentativas', async () => {
  const rule = makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: 48, max_attempts: 3 })
  const { client, calls } = makeFakeSupabaseForProcessing({ rule, schedule: makeSchedule({ attempts_sent: 0 }) })
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'rescheduled')
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assert(update)
  assertEquals(update.values.status, 'pending')
  assertEquals(update.values.attempts_sent, 1)
})

Deno.test('processFollowupDue - lead mudou de estágio desde o agendamento: cancela, não envia', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ lead: makeLead({ status: 'qualificado' }) })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', { send: () => { sendCalled = true; return Promise.resolve(true) } })
  assertEquals(result, 'cancelled')
  assertEquals(sendCalled, false)
  const update = calls.updates.find(u => u.table === 'pipeline_followup_schedule')
  assertEquals(update?.values.status, 'cancelled')
})

Deno.test('processFollowupDue - lead não encontrado (excluído): cancela silenciosamente, não é erro (achado do Review Focus)', async () => {
  const { client } = makeFakeSupabaseForProcessing({ lead: undefined as unknown as ReturnType<typeof makeLead> })
  const client2 = client // reaproveita o client, mas sobrescreve a resposta de 'leads' pra simular "não encontrado"
  const originalFrom = client2.from.bind(client2)
  // deno-lint-ignore no-explicit-any
  client2.from = (table: string) => table === 'leads' ? { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) } : originalFrom(table)
  const result = await processFollowupDue(client2, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'cancelled')
})

Deno.test('processFollowupDue - teto de volume mensal estourado: pula o envio, mantém pending', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ volumeCount: 999999 })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', {
    send: () => { sendCalled = true; return Promise.resolve(true) },
    volumeLimitCheck: () => Promise.resolve(false), // já no teto
  } as never)
  assertEquals(result, 'skipped_volume_limit')
  assertEquals(sendCalled, false)
  assertEquals(calls.updates.filter(u => u.table === 'pipeline_followup_schedule').length, 0)
})
