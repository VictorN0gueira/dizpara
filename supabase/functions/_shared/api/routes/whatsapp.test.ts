// Testes das rotas somente-leitura de WhatsApp (conexões e templates). Foco: nada
// sensível sai (colunas whitelistadas, handles da Meta removidos de `components`) e
// toda query é isolada por org.
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/whatsapp.test.ts

import { assert, assertEquals, assertFalse } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { whatsappRoutes } from './whatsapp.ts'
import { compileRoutes } from '../router.ts'
import { API_SCOPES, ApiError, type ApiResult, type RouteDef } from '../types.ts'
import { callsOn, everyCallScopedToOrg, hasFilter, makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_INSTANCE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function route(method: string, path: string): RouteDef {
  const found = whatsappRoutes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`rota não encontrada: ${method} ${path}`)
  return found
}

async function apiError(run: () => Promise<ApiResult>): Promise<ApiError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof ApiError) return e
    throw e
  }
  throw new Error('esperava ApiError')
}

function selectedColumns(fake: ReturnType<typeof makeFakeSb>, table: string): string[] {
  const call = callsOn(fake, table)[0]
  return String(call.ops.find((o) => o.op === 'select')?.args[0]).split(',')
}

Deno.test('rotas: compilam, escopos válidos (whatsapp:read / templates:read), todas GET read', () => {
  compileRoutes(whatsappRoutes)
  assertEquals(whatsappRoutes.length, 4)
  for (const r of whatsappRoutes) {
    assert((API_SCOPES as readonly string[]).includes(r.scope as string))
    assertEquals([r.method, r.rateClass, r.idempotency], ['GET', 'read', 'none'])
  }
  assertEquals(route('GET', '/whatsapp/instances').scope, 'whatsapp:read')
  assertEquals(route('GET', '/templates/:id').scope, 'templates:read')
})

// ─── conexões ────────────────────────────────────────────────────────────────

const FORBIDDEN_INSTANCE_COLUMNS = [
  'evolution_key', 'evolution_url', 'evolution_vault_id', 'meta_access_token', 'meta_token_vault_id',
  'meta_token_expires_at', 'meta_register_pin', 'webhook_secret', 'webhook_registered', 'qr_code',
  'waba_id', 'phone_number_id', 'waba_health', 'waba_currency', 'org_id', '*',
]

Deno.test('GET /whatsapp/instances: whitelist sem credenciais/ids da Meta; filtra por org; sem paginação por cursor', async () => {
  const rows = [
    { id: ID, instance_name: 'prospeccao-josiane', display_name: null, provider: 'evolution', status: 'connected', phone_number: '5511999990000' },
    { id: OTHER_INSTANCE, instance_name: 'meta-1303584199506876', display_name: null, provider: 'meta_official', status: 'connected', quality_rating: 'GREEN' },
  ]
  const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: rows }] } })
  const { ctx } = makeTestContext({ fake, path: '/whatsapp/instances' })
  const res = await route('GET', '/whatsapp/instances').handler(ctx)
  const items = res.data as Array<Record<string, unknown>>

  assertEquals(items.map((i) => i.name), ['prospeccao-josiane', null])
  assertFalse(items.some((i) => 'instance_name' in i || 'display_name' in i), 'instance_name/display_name só alimentam `name`')
  assertEquals(res.meta?.has_more, false)
  assert(hasFilter(callsOn(fake, 'whatsapp_instances')[0], 'eq', 'org_id', TEST_ORG))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  const columns = selectedColumns(fake, 'whatsapp_instances')
  for (const forbidden of FORBIDDEN_INSTANCE_COLUMNS) assertFalse(columns.includes(forbidden), `coluna proibida: ${forbidden}`)
  for (const wanted of ['id', 'provider', 'status', 'quality_rating', 'messaging_limit_tier', 'risk_profile']) assert(columns.includes(wanted), wanted)
})

Deno.test('GET /whatsapp/instances: apelido (display_name) vence; no Meta o instance_name nunca vaza', async () => {
  const rows = [
    { id: ID, instance_name: 'meta-1303584199506876', display_name: 'Loja Centro', provider: 'meta_official' },
    { id: OTHER_INSTANCE, instance_name: 'zap-vendas', display_name: 'Comercial', provider: 'evolution' },
  ]
  const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: rows }] } })
  const { ctx } = makeTestContext({ fake })
  const res = await route('GET', '/whatsapp/instances').handler(ctx)
  assertEquals((res.data as Array<{ name: string }>).map((i) => i.name), ['Loja Centro', 'Comercial'])
  assertFalse(JSON.stringify(res.data).includes('1303584199506876'))
})

Deno.test('GET /whatsapp/instances: filtros provider/status viram eq; valor inválido -> 400', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({ fake, query: 'provider=meta_official&status=connected' })
  await route('GET', '/whatsapp/instances').handler(ctx)
  const [call] = callsOn(fake, 'whatsapp_instances')
  assert(hasFilter(call, 'eq', 'provider', 'meta_official') && hasFilter(call, 'eq', 'status', 'connected'))
  for (const query of ['provider=baileys', 'status=on']) {
    const { ctx: bad } = makeTestContext({ query })
    assertEquals((await apiError(() => route('GET', '/whatsapp/instances').handler(bad))).status, 400, query)
  }
})

Deno.test('GET /whatsapp/instances/:id: detalhe da org; outra org/inexistente -> 404; id malformado -> 400', async () => {
  const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: { id: ID, instance_name: 'zap', display_name: null, provider: 'evolution', status: 'connected' } }] } })
  const { ctx } = makeTestContext({ fake, params: { id: ID } })
  const res = await route('GET', '/whatsapp/instances/:id').handler(ctx)
  assertEquals((res.data as { name: string }).name, 'zap')
  const [call] = callsOn(fake, 'whatsapp_instances')
  assert(hasFilter(call, 'eq', 'id', ID) && hasFilter(call, 'eq', 'org_id', TEST_ORG))

  const missing = makeFakeSb({ tables: { whatsapp_instances: [{ data: null }] } })
  const { ctx: c2 } = makeTestContext({ fake: missing, params: { id: ID } })
  assertEquals((await apiError(() => route('GET', '/whatsapp/instances/:id').handler(c2))).status, 404)
  const { ctx: c3 } = makeTestContext({ params: { id: '1; drop table' } })
  assertEquals((await apiError(() => route('GET', '/whatsapp/instances/:id').handler(c3))).status, 400)
})

// ─── templates ───────────────────────────────────────────────────────────────

const HANDLE = '4:aGVhZGVyLTE3OTA2ODI2NDA1NTQucG5n:aW1hZ2UvcG5n:ARa7ogkJ_assinatura-da-meta'

function richComponents() {
  return [
    { type: 'HEADER', format: 'IMAGE', example: { header_handle: [HANDLE] } },
    { type: 'BODY', text: 'Olá {{1}}', example: { body_text: [['Maria']] } },
    {
      type: 'CAROUSEL',
      cards: [{ components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: [HANDLE] } }, { type: 'BODY', text: 'Oferta' }] }],
    },
  ]
}

Deno.test('GET /templates/:id: remove header_handle da Meta (header e cards), mantém exemplos de variável; colunas sem meta_template_id/media_assets', async () => {
  const components = richComponents()
  const fake = makeFakeSb({ tables: { whatsapp_templates: [{ data: { id: ID, name: 'promo', status: 'approved', components } }] } })
  const { ctx } = makeTestContext({ fake, params: { id: ID } })
  const res = await route('GET', '/templates/:id').handler(ctx)
  const data = res.data as { components: Array<Record<string, unknown>> }

  const serialized = JSON.stringify(data)
  assertFalse(serialized.includes('header_handle'))
  assertFalse(serialized.includes(HANDLE))
  assertEquals(data.components[0], { type: 'HEADER', format: 'IMAGE' }, 'example que só tinha o handle é descartado')
  assertEquals(data.components[1].example, { body_text: [['Maria']] })
  // a entrada original não é mutada (imutabilidade)
  assert(JSON.stringify(components).includes(HANDLE))

  const columns = selectedColumns(fake, 'whatsapp_templates')
  for (const forbidden of ['meta_template_id', 'media_assets', 'org_id', '*']) assertFalse(columns.includes(forbidden), forbidden)
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /templates/:id: outra org/inexistente -> 404; id malformado -> 400', async () => {
  const fake = makeFakeSb({ tables: { whatsapp_templates: [{ data: null }] } })
  const { ctx } = makeTestContext({ fake, params: { id: ID } })
  assertEquals((await apiError(() => route('GET', '/templates/:id').handler(ctx))).status, 404)
  assert(hasFilter(callsOn(fake, 'whatsapp_templates')[0], 'eq', 'org_id', TEST_ORG))
  const { ctx: bad } = makeTestContext({ params: { id: 'abc' } })
  assertEquals((await apiError(() => route('GET', '/templates/:id').handler(bad))).status, 400)
})

Deno.test('GET /templates: filtros status/category/instance_id (AND com org), paginação keyset, handles removidos na lista', async () => {
  const rows = [
    { id: 'a0000000-0000-4000-8000-000000000003', created_at: '2026-10-03T10:00:00.000Z', components: richComponents() },
    { id: 'a0000000-0000-4000-8000-000000000002', created_at: '2026-10-02T10:00:00.000Z', components: [] },
  ]
  const fake = makeFakeSb({ tables: { whatsapp_templates: [{ data: rows }] } })
  const { ctx } = makeTestContext({ fake, query: `status=approved&category=MARKETING&instance_id=${OTHER_INSTANCE}&limit=1` })
  const res = await route('GET', '/templates').handler(ctx)
  assertEquals((res.data as unknown[]).length, 1)
  assertEquals(res.meta?.has_more, true)
  assertFalse(JSON.stringify(res.data).includes('header_handle'))
  const [call] = callsOn(fake, 'whatsapp_templates')
  for (const [col, val] of [['org_id', TEST_ORG], ['status', 'approved'], ['category', 'MARKETING'], ['instance_id', OTHER_INSTANCE]]) {
    assert(hasFilter(call, 'eq', col, val), col)
  }
  assert(hasFilter(call, 'limit', 2))
})

Deno.test('GET /templates: filtros inválidos, limit e cursor forjado -> 400', async () => {
  for (const query of ['status=aprovado', 'category=SPAM', 'instance_id=xyz', 'limit=500', 'cursor=lixo']) {
    const { ctx } = makeTestContext({ query })
    assertEquals((await apiError(() => route('GET', '/templates').handler(ctx))).status, 400, query)
  }
})
