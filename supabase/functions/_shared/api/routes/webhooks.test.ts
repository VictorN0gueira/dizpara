// Testes das rotas de webhook da API pública. Foco: o detalhe de uma entrega devolve
// SÓ colunas conhecidas (allow-list) -- a RPC devolve a linha inteira, e qualquer
// coluna interna de hoje (org_id, claimed_at) ou de amanhã não pode vazar pela API.
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/webhooks.test.ts

import { assertEquals, assertFalse, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { webhookRoutes } from './webhooks.ts'
import { ApiError, type RouteDef } from '../types.ts'
import { makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'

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

Deno.test('PATCH /webhooks/endpoints/:id: trocar a URL por host privado/interno -> 400', async () => {
  for (const url of PRIVATE_URLS) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, params: { id: EP }, body: { url } })
    const err = await assertRejects(() => route('PATCH', '/webhooks/endpoints/:id').handler(ctx), ApiError)
    assertEquals(err.status, 400, url)
    assertEquals(fake.rpcCalls.length, 0, `não pode chamar a RPC para ${url}`)
  }
})
