import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { nextMonthStartSaoPauloIso, onLeadStatusChanged, processFollowupDue } from './pipeline-followup-handlers.ts'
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

Deno.test('onLeadStatusChanged - achado HIGH 2026-10-02: estágio CUSTOMIZADO com kind=perda nunca cria regra nem agenda', async () => {
  const rule = makeRule({ status: 'custom_perdido_concorrente' })
  const { client, calls } = makeFakeSupabase({
    pipeline_followup_rules: { data: [rule], error: null },
    pipeline_stages: { data: { kind: 'perda' }, error: null },
  })
  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'em_contato', newStatus: 'custom_perdido_concorrente' }, () => Promise.resolve(true))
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

Deno.test('onLeadStatusChanged - Fix 1: volumeLimitCheck=false pula o envio immediate de 1 regra mas continua processando as outras regras do loop', async () => {
  const ruleA = makeRule({ id: 'rule-a', trigger_type: 'immediate' })
  const ruleB = makeRule({ id: 'rule-b', trigger_type: 'inactivity', delay_hours: 24 })
  const { client, calls } = makeFakeSupabase({ pipeline_followup_rules: { data: [ruleA, ruleB], error: null } })
  const sentTo: string[] = []
  const sendImmediate = (r: { id: string }) => { sentTo.push(r.id); return Promise.resolve(true) }
  const volumeLimitCheck = () => Promise.resolve(false) // teto já estourado

  await onLeadStatusChanged(client, { orgId: 'org-1', leadId: 'lead-1', oldStatus: 'novo', newStatus: 'em_contato' }, sendImmediate, volumeLimitCheck)

  assertEquals(sentTo, []) // rule-a (immediate) pulada pelo teto -- sendImmediate nunca chamado
  const sentInserts = calls.inserts.filter(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'sent')
  assertEquals(sentInserts.length, 0) // nenhuma auditoria 'sent' pra regra pulada
  const pendingInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'pending')
  assert(pendingInsert) // rule-b (inactivity) continua processada normalmente -- loop não abortou
  assertEquals(pendingInsert.row.rule_id, 'rule-b')
})

Deno.test('nextMonthStartSaoPauloIso - 1º dia do mês seguinte, meia-noite SP (03:00 UTC)', () => {
  const result = nextMonthStartSaoPauloIso(new Date('2026-10-01T14:00:00.000Z'))
  assertEquals(result, '2026-11-01T03:00:00.000Z')
})

Deno.test('nextMonthStartSaoPauloIso - vira o ano corretamente (dezembro -> janeiro)', () => {
  const result = nextMonthStartSaoPauloIso(new Date('2026-12-15T10:00:00.000Z'))
  assertEquals(result, '2027-01-01T03:00:00.000Z')
})

function makeFakeSupabaseForProcessing(opts: {
  schedule?: ReturnType<typeof makeSchedule>
  rule?: ReturnType<typeof makeRule>
  lead?: ReturnType<typeof makeLead>
  inboundSince?: unknown[]
  volumeCount?: number
  // deno-lint-ignore no-explicit-any
  rpcs?: Record<string, { data: unknown; error: any }>
} = {}) {
  const schedule = opts.schedule ?? makeSchedule()
  const rule = opts.rule ?? makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: null, max_attempts: 1 })
  const lead = opts.lead ?? makeLead()
  const { client, calls } = makeFakeSupabase({
    pipeline_followup_schedule: { data: schedule, error: null },
    pipeline_followup_rules: { data: rule, error: null },
    leads: { data: lead, error: null },
    whatsapp_messages: { data: opts.inboundSince ?? [], error: null },
  }, opts.rpcs ?? {})
  return { client, calls, schedule, rule, lead }
}

Deno.test('processFollowupDue - envia, sem repeat_interval_hours vira exhausted', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing()
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'exhausted')
  // Fix 3: a reivindicação atômica (lease) é o 1º update registrado -- o
  // resultado final (exhausted/rescheduled/cancelled) é sempre o ÚLTIMO.
  const scheduleUpdates = calls.updates.filter(u => u.table === 'pipeline_followup_schedule')
  const claimUpdate = scheduleUpdates[0]
  assert(new Date(claimUpdate.values.scheduled_for as string).getTime() > Date.now()) // lease no futuro
  const finalUpdate = scheduleUpdates.at(-1)
  assert(finalUpdate)
  assertEquals(finalUpdate.values.status, 'exhausted')
  // Fix 1: auditoria 'sent' inserida mesmo no caminho exhausted -- é o que
  // faz o teto de volume mensal enxergar envios do caminho inactivity.
  const auditInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'sent')
  assert(auditInsert)
  assertEquals(auditInsert.row.rule_id, 'rule-1')
})

Deno.test('processFollowupDue - envia e reagenda quando repeat_interval_hours permite mais tentativas', async () => {
  const rule = makeRule({ trigger_type: 'inactivity', delay_hours: 24, repeat_interval_hours: 48, max_attempts: 3 })
  const { client, calls } = makeFakeSupabaseForProcessing({ rule, schedule: makeSchedule({ attempts_sent: 0 }) })
  const result = await processFollowupDue(client, 'sched-1', { send: () => Promise.resolve(true) })
  assertEquals(result, 'rescheduled')
  const finalUpdate = calls.updates.filter(u => u.table === 'pipeline_followup_schedule').at(-1)
  assert(finalUpdate)
  assertEquals(finalUpdate.values.status, 'pending')
  assertEquals(finalUpdate.values.attempts_sent, 1)
  // Fix 1: auditoria 'sent' inserida mesmo no caminho rescheduled.
  const auditInsert = calls.inserts.find(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'sent')
  assert(auditInsert)
})

Deno.test('processFollowupDue - lead mudou de estágio desde o agendamento: cancela, não envia', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ lead: makeLead({ status: 'qualificado' }) })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', { send: () => { sendCalled = true; return Promise.resolve(true) } })
  assertEquals(result, 'cancelled')
  assertEquals(sendCalled, false)
  const finalUpdate = calls.updates.filter(u => u.table === 'pipeline_followup_schedule').at(-1)
  assertEquals(finalUpdate?.values.status, 'cancelled')
  // sem envio real, não deve haver auditoria 'sent'.
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule' && i.row.status === 'sent').length, 0)
})

Deno.test('processFollowupDue - Fix 3: schedule já reivindicado por outra invocação concorrente (lease): retorna cancelled sem reprocessar', async () => {
  // Simula "0 linhas reivindicadas" -- outra invocação já pegou esta
  // schedule_id (ou ela deixou de ser pending/vencida) entre o cron
  // selecionar e este processamento rodar.
  const { client, calls } = makeFakeSupabase({ pipeline_followup_schedule: { data: null, error: null } })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', { send: () => { sendCalled = true; return Promise.resolve(true) } })
  assertEquals(result, 'cancelled')
  assertEquals(sendCalled, false)
  assertEquals(calls.inserts.length, 0)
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

Deno.test('processFollowupDue - achado HIGH H3 2026-10-02: org sem assinatura ativa pula o envio sem consumir tentativa', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({
    rpcs: { check_subscription_active: { data: 'org_suspended', error: null } },
  })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', {
    send: () => { sendCalled = true; return Promise.resolve(true) },
  })
  assertEquals(result, 'skipped_no_subscription')
  assertEquals(sendCalled, false)
  // Só a reivindicação (lease) deve ter escrito -- sem auditoria 'sent',
  // sem reagendamento/esgotamento (a linha mantém o lease, reavaliada
  // naturalmente pelo próximo tick do cron).
  const scheduleUpdates = calls.updates.filter(u => u.table === 'pipeline_followup_schedule')
  assertEquals(scheduleUpdates.length, 1)
})

Deno.test('processFollowupDue - teto de volume mensal estourado: pula o envio, empurra scheduled_for pro próximo mês (Fix 2)', async () => {
  const { client, calls } = makeFakeSupabaseForProcessing({ volumeCount: 999999 })
  let sendCalled = false
  const result = await processFollowupDue(client, 'sched-1', {
    send: () => { sendCalled = true; return Promise.resolve(true) },
    volumeLimitCheck: () => Promise.resolve(false), // já no teto
  } as never)
  assertEquals(result, 'skipped_volume_limit')
  assertEquals(sendCalled, false)
  // Fix 3: a reivindicação (lease) é a 1ª escrita; Fix 2: o empurrão pro
  // próximo mês é a 2ª -- nenhuma outra escrita deve acontecer (nem envio,
  // nem auditoria 'sent', nem cancelamento).
  const scheduleUpdates = calls.updates.filter(u => u.table === 'pipeline_followup_schedule')
  assertEquals(scheduleUpdates.length, 2)
  const pushUpdate = scheduleUpdates[1]
  assert(pushUpdate.values.scheduled_for)
  const pushedDate = new Date(pushUpdate.values.scheduled_for as string)
  // Empurrado bem além do lease de 15min do Fix 3 -- confirma que é o
  // empurrão de "próximo mês", não só o lease sobrando.
  assert(pushedDate.getTime() > Date.now() + 24 * 60 * 60 * 1000)
  assertEquals(calls.inserts.filter(i => i.table === 'pipeline_followup_schedule').length, 0)
})
