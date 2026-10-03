// Menor privilégio (revisão independente 2026-10-03): escopos "vizinhos" (groups:read, smartlists:read, forms:read, campaigns:read,
// webhooks:manage) não podem virar caminho de exportação de leads. Rotas que devolvem lead (ou id de lead) EM MASSA exigem TAMBÉM
// o escopo `leads:read` no token, e eventos de webhook com dados de pessoas só são assinados/lidos por token com `leads:read`.
// Hoje a API ainda não tem clientes: é o momento barato de apertar o contrato (depois seria uma quebra).
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/leads-read-scope.test.ts

import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { allRoutes } from './index.ts'
import { ApiError, type RouteDef } from '../types.ts'
import { makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'

const ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const EP = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

function route(method: string, path: string): RouteDef {
  const found = allRoutes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`rota não encontrada: ${method} ${path}`)
  return found
}

// rota -> escopo "vizinho" que o gateway já exigiu; sem `leads:read` junto, o handler tem de recusar
const BULK_WITH_NEIGHBOR_SCOPE: Array<[string, string, string]> = [
  ['GET', '/groups/:id/members', 'groups:read'],
  ['GET', '/smart-lists/:id/leads', 'smartlists:read'],
  ['GET', '/forms/:id/submissions', 'forms:read'],
  ['GET', '/campaigns/:id/recipients', 'campaigns:read'],
]

Deno.test('rotas que listam leads em massa: escopo vizinho SEM leads:read => 403 insufficient_scope e nenhuma consulta', async () => {
  for (const [method, path, neighbor] of BULK_WITH_NEIGHBOR_SCOPE) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, scopes: [neighbor], canExportLeads: true, params: { id: ID } })
    const err = await assertRejects(() => route(method, path).handler(ctx), ApiError, undefined, `${method} ${path}`)
    assertEquals([err.status, err.code], [403, 'insufficient_scope'], `${method} ${path}`)
    assert(err.message.includes('leads:read'), `${method} ${path}: a mensagem diz qual escopo falta`)
    assertEquals(fake.calls.length, 0, `${method} ${path}: não pode consultar o banco antes de recusar`)
  }
})

Deno.test('a permissão "Exportar leads" continua sendo checada ANTES do escopo (mensagem de permissão não muda)', async () => {
  const { ctx } = makeTestContext({ scopes: ['groups:read'], canExportLeads: false, params: { id: ID } })
  const err = await assertRejects(() => route('GET', '/groups/:id/members').handler(ctx), ApiError)
  assertEquals([err.status, err.code], [403, 'forbidden'])
})

// ─── webhooks: PII só para token com leads:read ──────────────────────────────

const WEB_URL = 'https://hooks.zapier.com/catch/1/abc'

Deno.test('POST /webhooks/endpoints: evento com dados de pessoas exige leads:read no token; campaign.completed não', async () => {
  for (const events of [['lead.created'], ['campaign.completed', 'message.received'], ['form.submitted']]) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, scopes: ['webhooks:manage'], body: { name: 'x', url: WEB_URL, events } })
    const err = await assertRejects(() => route('POST', '/webhooks/endpoints').handler(ctx), ApiError, undefined, events.join())
    assertEquals([err.status, err.code], [403, 'insufficient_scope'], events.join())
    assertEquals(fake.rpcCalls.length, 0, 'recusa ANTES de chamar a RPC')
  }
  // só contagens: webhooks:manage basta
  const ok = makeFakeSb({ rpc: { api_webhook_create: { data: { id: EP, name: 'x' } } } })
  const res = await route('POST', '/webhooks/endpoints').handler(
    makeTestContext({ fake: ok, scopes: ['webhooks:manage'], body: { name: 'x', url: WEB_URL, events: ['campaign.completed'] } }).ctx,
  )
  assertEquals(res.status, 201)
  // com leads:read tudo liberado
  const full = makeFakeSb({ rpc: { api_webhook_create: { data: { id: EP, name: 'x' } } } })
  const res2 = await route('POST', '/webhooks/endpoints').handler(
    makeTestContext({ fake: full, scopes: ['webhooks:manage', 'leads:read'], body: { name: 'x', url: WEB_URL, events: ['lead.created'] } }).ctx,
  )
  assertEquals(res2.status, 201)
})

Deno.test('PATCH /webhooks/endpoints/:id: sem leads:read não troca a URL nem assina evento com dados de pessoas; pausar/renomear passa', async () => {
  for (const body of [{ url: WEB_URL }, { events: ['lead.updated'] }, { url: WEB_URL, events: ['campaign.completed'] }]) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, scopes: ['webhooks:manage'], params: { id: EP }, body })
    const err = await assertRejects(() => route('PATCH', '/webhooks/endpoints/:id').handler(ctx), ApiError, undefined, JSON.stringify(body))
    assertEquals([err.status, err.code], [403, 'insufficient_scope'], JSON.stringify(body))
    assertEquals(fake.rpcCalls.length, 0)
  }
  for (const body of [{ status: 'paused' }, { name: 'novo nome' }, { events: ['campaign.completed'] }]) {
    const fake = makeFakeSb({ rpc: { api_webhook_update: { data: null }, api_webhook_list: { data: [{ id: EP }] } } })
    const { ctx } = makeTestContext({ fake, scopes: ['webhooks:manage'], params: { id: EP }, body })
    const res = await route('PATCH', '/webhooks/endpoints/:id').handler(ctx)
    assertEquals(res.status, 200, JSON.stringify(body))
  }
})

const PII_DELIVERY = {
  id: ID, endpoint_id: EP, event_type: 'lead.created', status: 'delivered', attempts: 1, max_attempts: 6, next_retry_at: null,
  last_attempt_at: null, response_code: 200, response_snippet: 'eco: Maria', last_error: null, created_at: '2026-10-02T12:00:00+00:00',
  delivered_at: null, payload: { id: 'evt_1', data: { lead: { name: 'Maria', phone: '5581999990000' } } },
}

Deno.test('GET /webhooks/deliveries/:id: sem leads:read o payload e o eco de eventos com dados de pessoas saem redigidos, mesmo com can_export_leads', async () => {
  const fake = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: PII_DELIVERY } } })
  const { ctx } = makeTestContext({ fake, scopes: ['webhooks:manage'], params: { id: ID }, canExportLeads: true })
  const data = (await route('GET', '/webhooks/deliveries/:id').handler(ctx)).data as Record<string, unknown>
  assertEquals(data.payload, { redacted: true, reason: 'Exige a permissão de exportar leads.' })
  assertEquals(data.response_snippet, null)
  assertEquals(JSON.stringify(data).includes('5581999990000'), false)
  assertEquals(data.status, 'delivered') // metadados continuam úteis

  const withScope = makeFakeSb({ rpc: { api_webhook_get_delivery: { data: PII_DELIVERY } } })
  const ok = makeTestContext({ fake: withScope, scopes: ['webhooks:manage', 'leads:read'], params: { id: ID }, canExportLeads: true }).ctx
  const full = (await route('GET', '/webhooks/deliveries/:id').handler(ok)).data as Record<string, unknown>
  // com o escopo a regra é a de sempre: payload inteiro (a fixture não cita id de lead, então não há redação de lead excluído)
  assertEquals(full.payload, PII_DELIVERY.payload)
  assertEquals(full.response_snippet, 'eco: Maria')
})

Deno.test('POST /webhooks/deliveries/:id/redeliver: evento com dados de pessoas sem leads:read => 403 antes da RPC', async () => {
  const fake = makeFakeSb({ tables: { api_webhook_deliveries: [{ data: { event_type: 'form.submitted' } }] } })
  const { ctx } = makeTestContext({ fake, scopes: ['webhooks:manage'], params: { id: ID } })
  const err = await assertRejects(() => route('POST', '/webhooks/deliveries/:id/redeliver').handler(ctx), ApiError)
  assertEquals([err.status, err.code], [403, 'insufficient_scope'])
  assertEquals(fake.rpcCalls.length, 0)
  // a consulta do tipo de evento é escopada pela org do token
  const q = fake.calls[0]
  assert(q.ops.some((o) => o.op === 'eq' && o.args[0] === 'org_id' && o.args[1] === TEST_ORG))

  // campaign.completed não precisa de leads:read
  const ok = makeFakeSb({ tables: { api_webhook_deliveries: [{ data: { event_type: 'campaign.completed' } }] }, rpc: { api_webhook_redeliver: { data: 'nova' } } })
  const res = await route('POST', '/webhooks/deliveries/:id/redeliver').handler(makeTestContext({ fake: ok, scopes: ['webhooks:manage'], params: { id: ID } }).ctx)
  assertEquals(res.status, 202)
})
