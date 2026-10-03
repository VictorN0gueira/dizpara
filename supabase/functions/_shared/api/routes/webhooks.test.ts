// Testes das rotas de webhook da API pública. Foco: o detalhe de uma entrega devolve
// SÓ colunas conhecidas (allow-list) -- a RPC devolve a linha inteira, e qualquer
// coluna interna de hoje (org_id, claimed_at) ou de amanhã não pode vazar pela API.
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/webhooks.test.ts

import { assertEquals, assertFalse, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { redactDeliveryForNonExporter, webhookRoutes } from './webhooks.ts'
import { ApiError, type RouteDef } from '../types.ts'
import { callsOn, makeFakeSb, makeTestContext, TEST_ORG, TEST_TOKEN, TEST_USER } from '../test-utils.ts'

const DELIVERY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const ENDPOINT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

function route(method: string, path: string): RouteDef {
  const found = webhookRoutes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`rota não encontrada: ${method} ${path}`)
  return found
}

Deno.test('GET /webhooks/deliveries/:id: só colunas públicas + payload; org_id, claimed_at e colunas futuras não saem', async () => {
  const row = {
    id: DELIVERY, endpoint_id: ENDPOINT, event_type: 'lead.created', status: 'delivered', attempts: 1,
    max_attempts: 6, next_retry_at: '2026-10-02T12:00:00+00:00', last_attempt_at: '2026-10-02T12:00:01+00:00',
    response_code: 200, response_snippet: 'ok', last_error: null, created_at: '2026-10-02T12:00:00+00:00',
    delivered_at: '2026-10-02T12:00:01+00:00', payload: { id: 'evt_1', event: 'lead.created' },
    org_id: TEST_ORG, claimed_at: '2026-10-02T12:00:00+00:00', coluna_interna_futura: 'segredo',
  }
  const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: row } } })
  const { ctx } = makeTestContext({ fake, params: { id: DELIVERY } })

  const res = await route('GET', '/webhooks/deliveries/:id').handler(ctx)
  const data = res.data as Record<string, unknown>

  assertEquals(data.payload, { id: 'evt_1', event: 'lead.created' })
  assertEquals(data.status, 'delivered')
  assertFalse('org_id' in data)
  assertFalse('claimed_at' in data)
  assertFalse('coluna_interna_futura' in data)
  assertEquals(fake.rpcCalls[0].args, { p_org_id: TEST_ORG, p_delivery_id: DELIVERY })
})

// ─── payload/eco de eventos com dados de pessoas só pra quem exporta leads (migration 580) ───

const PII_ROW = {
  id: DELIVERY, endpoint_id: ENDPOINT, event_type: 'lead.created', status: 'delivered', attempts: 1,
  max_attempts: 6, next_retry_at: null, last_attempt_at: null, response_code: 200,
  response_snippet: 'eco: Maria 5581999990000', last_error: null, created_at: '2026-10-02T12:00:00+00:00',
  delivered_at: null, payload: { id: 'evt_1', data: { lead: { name: 'Maria', phone: '5581999990000' } } },
}

Deno.test('redactDeliveryForNonExporter: sem permissão oculta payload e eco de PII; com permissão ou evento de contagem não mexe', () => {
  const redacted = redactDeliveryForNonExporter({ ...PII_ROW }, false)
  assertEquals(redacted.payload, { redacted: true, reason: 'Exige a permissão de exportar leads.' })
  assertEquals(redacted.response_snippet, null)
  assertEquals(redacted.event_type, 'lead.created')
  assertEquals(JSON.stringify(redacted).includes('5581999990000'), false, 'nenhum dado do lead pode sobrar')

  assertEquals(redactDeliveryForNonExporter({ ...PII_ROW }, true), PII_ROW)
  for (const event_type of ['campaign.completed', 'webhook.ping']) {
    const row = { ...PII_ROW, event_type }
    assertEquals(redactDeliveryForNonExporter(row, false), row, event_type)
  }
  // listagem não traz `payload`: só o eco é limpo e a chave não é inventada
  const { payload: _omitted, ...listRow } = PII_ROW
  const listed = redactDeliveryForNonExporter(listRow, false)
  assertEquals(listed.response_snippet, null)
  assertFalse('payload' in listed)
})

Deno.test('GET /webhooks/deliveries/:id: dono do token SEM can_export_leads não lê o payload nem o eco de lead.created', async () => {
  const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: PII_ROW } } })
  const { ctx } = makeTestContext({ fake, params: { id: DELIVERY }, canExportLeads: false })
  const data = (await route('GET', '/webhooks/deliveries/:id').handler(ctx)).data as Record<string, unknown>
  assertEquals(data.payload, { redacted: true, reason: 'Exige a permissão de exportar leads.' })
  assertEquals(data.response_snippet, null)
  assertEquals(JSON.stringify(data).includes('5581999990000'), false)
  assertEquals(data.status, 'delivered') // os metadados continuam úteis pra depurar
})

Deno.test('GET /webhooks/deliveries/:id: com can_export_leads o payload completo sai', async () => {
  const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: PII_ROW } } })
  const { ctx } = makeTestContext({ fake, params: { id: DELIVERY }, canExportLeads: true })
  const data = (await route('GET', '/webhooks/deliveries/:id').handler(ctx)).data as Record<string, unknown>
  assertEquals(data.payload, PII_ROW.payload)
  assertEquals(data.response_snippet, PII_ROW.response_snippet)
})

Deno.test('GET /webhooks/endpoints/:id/deliveries: sem can_export_leads o eco do receptor some das entregas de PII e fica nas de contagem', async () => {
  const { payload: _omitted, ...pii } = PII_ROW
  const counts = { ...pii, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', event_type: 'campaign.completed', response_snippet: 'ok' }
  const fake = makeFakeSb({ tables: { api_webhook_endpoints: [{ data: { id: ENDPOINT } }], api_webhook_deliveries: [{ data: [pii, counts] }] } })
  const { ctx } = makeTestContext({ fake, params: { id: ENDPOINT }, canExportLeads: false })
  const items = (await route('GET', '/webhooks/endpoints/:id/deliveries').handler(ctx)).data as Array<Record<string, unknown>>
  assertEquals(items.map((i) => [i.event_type, i.response_snippet]), [['lead.created', null], ['campaign.completed', 'ok']])
})

const EP = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const PRIVATE_URLS = [
  'https://10.0.0.5/hook', 'https://[::1]/hook', 'https://[::]/hook', 'https://100.64.0.1/hook',
  'https://169.254.170.2/hook', 'https://localhost/hook', 'https://servidor/hook', 'https://db.internal/hook',
]

Deno.test('POST /webhooks/endpoints: URL de host privado/interno -> 400 na criação, sem tocar no banco; domínio público passa', async () => {
  for (const url of PRIVATE_URLS) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, body: { name: 'x', url, events: ['lead.created'] } })
    const err = await assertRejects(() => route('POST', '/webhooks/endpoints').handler(ctx), ApiError)
    assertEquals(err.status, 400, url)
    assertEquals(fake.rpcCalls.length, 0, `não pode chamar a RPC para ${url}`)
  }
  const fake = makeFakeSb({ rpc: { api_webhook_create: { data: { id: EP, name: 'x' } } } })
  const { ctx } = makeTestContext({ fake, body: { name: 'x', url: 'https://hooks.zapier.com/catch/1/abc', events: ['lead.created'] } })
  const res = await route('POST', '/webhooks/endpoints').handler(ctx)
  assertEquals(res.status, 201)
  assertEquals(fake.rpcCalls.length, 1)
})

// ─── LGPD: o detalhe de uma entrega não devolve dados de um lead JÁ EXCLUÍDO (QA 2026-10-03) ───────────────
// Apagar/anonimizar um lead não limpa as entregas que o citam (ficam 7/30 dias no histórico); o detalhe
// devolvia nome, e-mail e telefone de quem já tinha sido excluído.

const LEAD_ID = '77777777-7777-4777-8777-777777777777'
const LEAD_DELIVERY = {
  ...PII_ROW,
  payload: { id: 'evt_1', data: { lead: { id: LEAD_ID, name: 'Maria', phone: '5581999990000' } } },
  response_snippet: 'eco: Maria',
}
const GONE = { redacted: true, reason: 'O lead deste evento foi excluído.' }

Deno.test('GET /webhooks/deliveries/:id: lead do evento já excluído/anonimizado => payload e eco redigidos', async () => {
  for (const leadRows of [[], null]) {
    const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: LEAD_DELIVERY } }, tables: { leads: [{ data: leadRows }] } })
    const { ctx } = makeTestContext({ fake, params: { id: DELIVERY } })
    const data = (await route('GET', '/webhooks/deliveries/:id').handler(ctx)).data as Record<string, unknown>
    assertEquals(data.payload, GONE)
    assertEquals(data.response_snippet, null)
    assertEquals(JSON.stringify(data).includes('5581999990000'), false)
    assertEquals(data.event_type, 'lead.created') // metadados da entrega continuam visíveis
  }
})

Deno.test('GET /webhooks/deliveries/:id: lead existente ou evento sem lead => payload intacto (só consulta leads quando o payload cita um)', async () => {
  const alive = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: LEAD_DELIVERY } }, tables: { leads: [{ data: [{ id: LEAD_ID }] }] } })
  const a = (await route('GET', '/webhooks/deliveries/:id').handler(makeTestContext({ fake: alive, params: { id: DELIVERY } }).ctx)).data as Record<string, unknown>
  assertEquals(a.payload, LEAD_DELIVERY.payload)
  // a consulta é escopada pela ORG do token e ignora lead anonimizado
  const q = callsOn(alive, 'leads')[0]
  assertEquals(q.ops.some((o) => o.op === 'eq' && o.args[0] === 'org_id' && o.args[1] === TEST_ORG), true)
  assertEquals(q.ops.some((o) => o.op === 'is' && o.args[0] === 'lgpd_erased_at'), true)

  const ping = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: { ...PII_ROW, event_type: 'webhook.ping', payload: { id: 'evt_p', data: { message: 'x' } } } } } })
  const p = (await route('GET', '/webhooks/deliveries/:id').handler(makeTestContext({ fake: ping, params: { id: DELIVERY } }).ctx)).data as Record<string, unknown>
  assertEquals((p.payload as { id: string }).id, 'evt_p')
  assertEquals(callsOn(ping, 'leads').length, 0, 'webhook.ping não consulta leads')

  // id que não é UUID (payload adulterado) nunca vai para a consulta
  const bad = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: { ...LEAD_DELIVERY, payload: { data: { lead: { id: "x'; DROP" } } } } } } })
  await route('GET', '/webhooks/deliveries/:id').handler(makeTestContext({ fake: bad, params: { id: DELIVERY } }).ctx)
  assertEquals(callsOn(bad, 'leads').length, 0)
})

// ─── revisão independente 2026-10-03: a redação vale para QUALQUER evento que cite um lead, e para a listagem ───

Deno.test('GET /webhooks/deliveries/:id: message.received, form.submitted e lead.* de lead excluído são redigidos (não só lead.created)', async () => {
  for (const event_type of ['message.received', 'form.submitted', 'lead.updated', 'lead.status_changed']) {
    const row = {
      ...LEAD_DELIVERY,
      event_type,
      payload: { id: 'evt', data: { lead: { id: LEAD_ID, name: 'Maria' }, message: { phone: '5581999990000', body: 'oi' }, answers: { x: 'y' } } },
    }
    const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: row } }, tables: { leads: [{ data: [] }] } })
    const data = (await route('GET', '/webhooks/deliveries/:id').handler(makeTestContext({ fake, params: { id: DELIVERY } }).ctx)).data as Record<string, unknown>
    assertEquals(data.payload, GONE, event_type)
    assertEquals(data.response_snippet, null, event_type)
    assertEquals(JSON.stringify(data).includes('5581999990000'), false, event_type)
  }
  // mensagem de número sem lead (data.lead nulo): nada a conferir, nenhuma consulta a leads
  const orphan = { ...LEAD_DELIVERY, event_type: 'message.received', payload: { id: 'evt', data: { lead: null, message: { phone: '5581', body: 'oi' } } } }
  const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: orphan } } })
  const data = (await route('GET', '/webhooks/deliveries/:id').handler(makeTestContext({ fake, params: { id: DELIVERY } }).ctx)).data as Record<string, unknown>
  assertEquals(data.payload, orphan.payload)
  assertEquals(callsOn(fake, 'leads').length, 0)
})

const LIVE_LEAD = '88888888-8888-4888-8888-888888888888'
const { payload: _listPayload, ...LIST_BASE } = PII_ROW

Deno.test('GET /webhooks/endpoints/:id/deliveries: eco de lead excluído/anonimizado é limpo, o de lead vivo fica, lead_ref nunca sai', async () => {
  const rows = [
    { ...LIST_BASE, id: 'cccccccc-cccc-4ccc-8ccc-ccccccccc001', lead_ref: LIVE_LEAD, response_snippet: 'eco vivo' },
    { ...LIST_BASE, id: 'cccccccc-cccc-4ccc-8ccc-ccccccccc002', lead_ref: LEAD_ID, response_snippet: 'eco Maria 5581999990000' },
    { ...LIST_BASE, id: 'cccccccc-cccc-4ccc-8ccc-ccccccccc003', lead_ref: null, response_snippet: 'sem lead' },
    { ...LIST_BASE, id: 'cccccccc-cccc-4ccc-8ccc-ccccccccc004', event_type: 'message.received', lead_ref: LEAD_ID, response_snippet: 'eco msg' },
  ]
  const fake = makeFakeSb({
    tables: { api_webhook_endpoints: [{ data: { id: ENDPOINT } }], api_webhook_deliveries: [{ data: rows }], leads: [{ data: [{ id: LIVE_LEAD }] }] },
  })
  const { ctx } = makeTestContext({ fake, params: { id: ENDPOINT }, canExportLeads: true })
  const items = (await route('GET', '/webhooks/endpoints/:id/deliveries').handler(ctx)).data as Array<Record<string, unknown>>

  assertEquals(items.map((i) => i.response_snippet), ['eco vivo', null, 'sem lead', null])
  assertEquals(items.some((i) => 'lead_ref' in i), false, 'o id interno do lead não faz parte do contrato')
  assertEquals(JSON.stringify(items).includes('5581999990000'), false)
  // a seleção pede o id do lead por JSON path (sem trazer o payload) e a busca de leads é escopada pela org
  const select = callsOn(fake, 'api_webhook_deliveries')[0].ops.find((o) => o.op === 'select')?.args[0] as string
  assertEquals(select.includes('lead_ref:payload->data->lead->>id'), true)
  assertEquals(select.split(',').includes('payload'), false)
  const [leads] = callsOn(fake, 'leads')
  assertEquals(leads.ops.some((o) => o.op === 'eq' && o.args[0] === 'org_id' && o.args[1] === TEST_ORG), true)
  assertEquals(leads.ops.some((o) => o.op === 'is' && o.args[0] === 'lgpd_erased_at'), true)
  assertEquals(leads.ops.some((o) => o.op === 'in' && o.args[0] === 'id'), true)
})

Deno.test('GET /webhooks/endpoints/:id/deliveries: 120 leads distintos viram 3 consultas (lotes de 50), sem estourar a URL; ref que não é UUID é ignorada', async () => {
  const ids = Array.from({ length: 120 }, (_, n) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`)
  const rows = [
    ...ids.map((lead_ref, n) => ({ ...LIST_BASE, id: `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`, lead_ref, response_snippet: `eco ${n}` })),
    { ...LIST_BASE, id: 'cccccccc-cccc-4ccc-8ccc-ffffffffffff', lead_ref: "x'; DROP TABLE leads", response_snippet: 'adulterada' },
  ]
  const fake = makeFakeSb({
    tables: {
      api_webhook_endpoints: [{ data: { id: ENDPOINT } }],
      api_webhook_deliveries: [{ data: rows }],
      leads: [{ data: ids.slice(0, 50).map((id) => ({ id })) }, { data: [] }, { data: [] }],
    },
  })
  const { ctx } = makeTestContext({ fake, params: { id: ENDPOINT }, query: 'limit=200', canExportLeads: true })
  const items = (await route('GET', '/webhooks/endpoints/:id/deliveries').handler(ctx)).data as Array<Record<string, unknown>>

  const leadCalls = callsOn(fake, 'leads')
  assertEquals(leadCalls.length, 3)
  for (const call of leadCalls) {
    const inList = call.ops.find((o) => o.op === 'in')?.args[1] as string[]
    assertEquals(inList.length <= 50, true)
    assertEquals(inList.every((v) => /^[0-9a-f-]{36}$/.test(v)), true, 'só UUID válido vira filtro')
  }
  assertEquals(items.slice(0, 50).every((i) => String(i.response_snippet).startsWith('eco ')), true) // vivos: eco intacto
  assertEquals(items.slice(50, 120).every((i) => i.response_snippet === null), true) // sumiram: eco limpo
  assertEquals(items[120].response_snippet, 'adulterada') // ref inválida não é consultada nem muda nada
})

// ─── auditoria "via API" (migration 583) ─────────────────────────────────────────
// QA ao vivo 2026-10-03: as 4 ações de gestão (criar, alterar, girar segredo, apagar) gravavam o log de
// atividades SEM via/token_id/request_id (0 de 91 eventos), então a tela não mostrava "via API" e o admin
// não descobria qual token agiu. O log é gravado DENTRO das RPCs (a tela usa as mesmas): o handler passa
// o contexto do token e a RPC o acrescenta ao metadata.
const AUDIT_CTX = { p_token_id: TEST_TOKEN, p_request_id: 'req_test' }

Deno.test('rotas de gestão de endpoint passam token_id e request_id para a RPC que grava a auditoria', async () => {
  const cases: Array<{ method: string; path: string; rpc: string; body?: Record<string, unknown>; data: unknown }> = [
    { method: 'POST', path: '/webhooks/endpoints', rpc: 'api_webhook_create',
      body: { name: 'x', url: 'https://hooks.zapier.com/catch/1/abc', events: ['lead.created'] }, data: { id: EP, name: 'x' } },
    { method: 'PATCH', path: '/webhooks/endpoints/:id', rpc: 'api_webhook_update', body: { name: 'novo' }, data: null },
    { method: 'DELETE', path: '/webhooks/endpoints/:id', rpc: 'api_webhook_delete', data: null },
    { method: 'POST', path: '/webhooks/endpoints/:id/rotate-secret', rpc: 'api_webhook_rotate_secret', data: { id: EP, secret: 'whsec_x' } },
  ]
  for (const c of cases) {
    const fake = makeFakeSb({ rpc: { [c.rpc]: { data: c.data }, api_webhook_list: { data: [{ id: EP }] } } })
    const { ctx } = makeTestContext({ fake, params: { id: EP }, body: c.body })
    await route(c.method, c.path).handler(ctx)
    const call = fake.rpcCalls.find((r) => r.name === c.rpc)
    assertEquals(call?.args.p_token_id, AUDIT_CTX.p_token_id, `${c.rpc}: p_token_id`)
    assertEquals(call?.args.p_request_id, AUDIT_CTX.p_request_id, `${c.rpc}: p_request_id`)
    // o resto dos argumentos continua igual (org e ator explícitos)
    assertEquals(call?.args.p_org_id, TEST_ORG, c.rpc)
    assertEquals(call?.args.p_actor_id, TEST_USER, c.rpc)
  }
})

// ─── cadastro: domínio que RESOLVE para IP interno é recusado (mesma regra do despacho) ───────────────────────
// QA ao vivo 2026-10-03: `127.0.0.1.nip.io` era aceito (201) e TODA entrega esgotava na hora: o endpoint nascia
// morto sem aviso. O despacho segue sendo a defesa (DNS pode mudar depois); o cadastro só avisa cedo.

async function withDns<T>(table: Record<string, string[]>, fn: () => Promise<T>): Promise<T> {
  const original = Deno.resolveDns
  // deno-lint-ignore no-explicit-any
  ;(Deno as any).resolveDns = (host: string, type: string) => Promise.resolve(type === 'A' ? (table[host] ?? []) : [])
  try {
    return await fn()
  } finally {
    // deno-lint-ignore no-explicit-any
    ;(Deno as any).resolveDns = original
  }
}

Deno.test('POST/PATCH endpoint: domínio que resolve para IP interno -> 400 sem chamar a RPC; público ou sem DNS -> aceito', async () => {
  await withDns({ '127.0.0.1.nip.io': ['127.0.0.1'], 'interno.cliente.com': ['10.0.0.5'], 'ok.cliente.com': ['93.184.216.34'] }, async () => {
    for (const url of ['https://127.0.0.1.nip.io/hook', 'https://interno.cliente.com/hook']) {
      const post = makeFakeSb()
      const c1 = makeTestContext({ fake: post, body: { name: 'x', url, events: ['lead.created'] } })
      const e1 = await assertRejects(() => route('POST', '/webhooks/endpoints').handler(c1.ctx), ApiError)
      assertEquals(e1.status, 400, url)
      assertEquals(post.rpcCalls.length, 0, `POST não pode chamar a RPC para ${url}`)

      const patch = makeFakeSb()
      const c2 = makeTestContext({ fake: patch, params: { id: EP }, body: { url } })
      const e2 = await assertRejects(() => route('PATCH', '/webhooks/endpoints/:id').handler(c2.ctx), ApiError)
      assertEquals(e2.status, 400, url)
      assertEquals(patch.rpcCalls.length, 0, `PATCH não pode chamar a RPC para ${url}`)
    }
    // público resolvido e domínio SEM registro DNS (pode ser configurado depois) são aceitos
    for (const url of ['https://ok.cliente.com/hook', 'https://ainda-sem-dns.cliente.com/hook']) {
      const fake = makeFakeSb({ rpc: { api_webhook_create: { data: { id: EP, name: 'x' } } } })
      const { ctx } = makeTestContext({ fake, body: { name: 'x', url, events: ['lead.created'] } })
      assertEquals((await route('POST', '/webhooks/endpoints').handler(ctx)).status, 201, url)
      assertEquals(fake.rpcCalls.length, 1, url)
    }
    // PATCH sem url não consulta DNS nem muda de comportamento
    const noUrl = makeFakeSb({ rpc: { api_webhook_update: { data: null }, api_webhook_list: { data: [{ id: EP }] } } })
    await route('PATCH', '/webhooks/endpoints/:id').handler(makeTestContext({ fake: noUrl, params: { id: EP }, body: { name: 'novo' } }).ctx)
    assertEquals(noUrl.rpcCalls.some((r) => r.name === 'api_webhook_update'), true)
  })
})

Deno.test('PATCH /webhooks/endpoints/:id: trocar a URL por host privado/interno -> 400', async () => {
  for (const url of PRIVATE_URLS) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, params: { id: EP }, body: { url } })
    const err = await assertRejects(() => route('PATCH', '/webhooks/endpoints/:id').handler(ctx), ApiError)
    assertEquals(err.status, 400, url)
    assertEquals(fake.rpcCalls.length, 0, `não pode chamar a RPC para ${url}`)
  }
})
