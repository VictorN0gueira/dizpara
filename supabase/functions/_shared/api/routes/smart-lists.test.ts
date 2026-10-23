// Testes das rotas de smart lists da API pública.

import { assert, assertEquals, assertRejects, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { MAX_FAVORITE_IDS, parseSmartListRules, smartListRoutes } from './smart-lists.ts'
import { ApiError, type RouteDef } from '../types.ts'
import { LEAD_SELECT } from '../lead-fields.ts'
import { encodeCursor } from '../http.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  type FakeSb,
  hasFilter,
  makeFakeSb,
  makeTestContext,
  type RecordedCall,
  TEST_ORG,
  TEST_USER,
} from '../test-utils.ts'

const LIST_ID = '66666666-6666-4666-8666-666666666666'
const LEAD_A = '77777777-7777-4777-8777-777777777771'
const LEAD_B = '77777777-7777-4777-8777-777777777772'
const LEAD_C = '77777777-7777-4777-8777-777777777773'
const NIL_UUID = '00000000-0000-0000-0000-000000000000'

// `method` default GET: todas as rotas de leitura (as únicas até a Task 2) são GET,
// então os ~24 testes já existentes continuam chamando `findRoute(path)` sem o 2º
// argumento. A rota POST (mesmo path '/smart-lists' da listagem) precisa dele.
function findRoute(path: string, method = 'GET'): RouteDef {
  const route = smartListRoutes.find((r) => r.path === path && r.method === method)
  if (!route) throw new Error(`rota ${method} ${path} não encontrada`)
  return route
}

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  return (await assertRejects(() => promise, ApiError)) as ApiError
}

const listRow = (filters: unknown, over: Record<string, unknown> = {}) => ({
  id: LIST_ID,
  name: 'Quentes de SP',
  color: '#3B82F6',
  filters,
  created_by: TEST_USER,
  created_at: '2026-10-01T12:00:00.000Z',
  updated_at: '2026-10-01T12:00:00.000Z',
  ...over,
})

const rulesOf = (...rules: Array<{ field: string; op: string; value: string }>) => ({ operator: 'AND', rules })

const leadRow = (id: string, createdAt: string) => ({ id, name: 'Lead', created_at: createdAt })

async function statusOf(promise: Promise<unknown>): Promise<number> {
  const err = await assertRejects(() => promise, ApiError)
  return (err as ApiError).status
}

function opsNamed(call: RecordedCall, op: string): unknown[][] {
  return call.ops.filter((o) => o.op === op).map((o) => o.args)
}

/**
 * O fake do framework não devolve `count`. Este wrapper responde `count` só nas
 * consultas `leads` com `head: true` e grava a cadeia no mesmo `calls` do fake.
 */
function withLeadCount(base: FakeSb, count: number): FakeSb {
  const sb = {
    rpc: base.sb.rpc,
    from: (table: string) => {
      if (table !== 'leads') return base.sb.from(table)
      const record: RecordedCall = { table, ops: [] }
      base.calls.push(record)
      // deno-lint-ignore no-explicit-any
      const proxy: any = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
              Promise.resolve({ data: null, count, error: null }).then(resolve, reject)
          }
          return (...args: unknown[]) => {
            record.ops.push({ op: prop, args })
            return proxy
          }
        },
      })
      return proxy
    },
  }
  return { sb, calls: base.calls, rpcCalls: base.rpcCalls }
}

function leadsFake(filters: unknown, leads: unknown[] = [], extraTables: Record<string, Array<{ data: unknown }>> = {}) {
  return makeFakeSb({ tables: { smart_lists: [{ data: listRow(filters) }], leads: [{ data: leads }], ...extraTables } })
}

// ─── declaração ──────────────────────────────────────────────────────────────

Deno.test('smart-lists: 3 rotas GET (smartlists:read/read/none) + POST (smartlists:write/write/optional) + PATCH/DELETE (smartlists:write/write/none)', () => {
  assertEquals(smartListRoutes.map((r) => `${r.method} ${r.path}`), [
    'GET /smart-lists',
    'GET /smart-lists/:id',
    'GET /smart-lists/:id/leads',
    'POST /smart-lists',
    'PATCH /smart-lists/:id',
    'DELETE /smart-lists/:id',
  ])
  for (const route of smartListRoutes) {
    if (route.method === 'GET') {
      assertEquals(route.scope, 'smartlists:read')
      assertEquals(route.rateClass, 'read')
      assertEquals(route.idempotency, 'none')
    } else {
      assertEquals(route.scope, 'smartlists:write')
      assertEquals(route.rateClass, 'write')
      assertEquals(route.idempotency, route.method === 'POST' ? 'optional' : 'none')
    }
  }
})

// ─── GET /smart-lists ────────────────────────────────────────────────────────

Deno.test('GET /smart-lists: lista escopada por org, só colunas explícitas, ordem keyset', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: [listRow(rulesOf())] }] } })
  const { ctx } = makeTestContext({ fake, path: '/smart-lists' })

  const res = await findRoute('/smart-lists').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals((res.data as unknown[]).length, 1)
  assertEquals(res.meta?.has_more, false)
  const [call] = callsOn(fake, 'smart_lists')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assertEquals(opsNamed(call, 'select')[0][0], 'id,name,color,filters,created_by,created_at,updated_at')
  assertEquals(opsNamed(call, 'order'), [['created_at', { ascending: false }], ['id', { ascending: false }]])
  assertEquals(opsNamed(call, 'limit'), [[51]])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /smart-lists: limit+1 linhas vira has_more com next_cursor e cursor entra como filtro keyset', async () => {
  const rows = [
    listRow(rulesOf(), { id: LEAD_A, created_at: '2026-10-03T00:00:00.000Z' }),
    listRow(rulesOf(), { id: LEAD_B, created_at: '2026-10-02T00:00:00.000Z' }),
  ]
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: rows }, { data: [] }] } })
  const first = makeTestContext({ fake, path: '/smart-lists', query: 'limit=1' })

  const res = await findRoute('/smart-lists').handler(first.ctx)
  assertEquals((res.data as unknown[]).length, 1)
  assertEquals(res.meta?.has_more, true)
  assertEquals(res.meta?.next_cursor, encodeCursor('2026-10-03T00:00:00.000Z', LEAD_A))

  const second = makeTestContext({ fake, path: '/smart-lists', query: `limit=1&cursor=${res.meta?.next_cursor}` })
  await findRoute('/smart-lists').handler(second.ctx)
  const secondCall = callsOn(fake, 'smart_lists')[1]
  assertEquals(opsNamed(secondCall, 'or').length, 1)
  assertEquals(String(opsNamed(secondCall, 'or')[0][0]).startsWith('created_at.lt.2026-10-03T00:00:00.000Z'), true)
})

Deno.test('GET /smart-lists: limit e cursor inválidos -> 400 sem tocar o banco', async () => {
  for (const query of ['limit=0', 'limit=9999', 'limit=abc', 'cursor=lixo']) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, query })
    assertEquals(await statusOf(findRoute('/smart-lists').handler(ctx)), 400, query)
    assertEquals(fake.calls.length, 0)
  }
})

// ─── GET /smart-lists/:id ────────────────────────────────────────────────────

Deno.test('GET /smart-lists/:id: devolve a lista com lead_count e filtra tudo por org', async () => {
  const filters = rulesOf({ field: 'status', op: 'eq', value: 'novo' }, { field: 'tags', op: 'contains', value: 'vip' })
  const base = makeFakeSb({ tables: { smart_lists: [{ data: listRow(filters) }] } })
  const fake = withLeadCount(base, 7)
  const { ctx } = makeTestContext({ fake, path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

  const res = await findRoute('/smart-lists/:id').handler(ctx)

  assertEquals(res.status, 200)
  const data = res.data as Record<string, unknown>
  assertEquals(data.id, LIST_ID)
  assertEquals(data.lead_count, 7)
  assertEquals(data.filters, filters)
  assertEquals('org_id' in data, false)
  const [listCall] = callsOn(fake, 'smart_lists')
  assert(hasFilter(listCall, 'eq', 'id', LIST_ID))
  assert(hasFilter(listCall, 'eq', 'org_id', TEST_ORG))
  const [countCall] = callsOn(fake, 'leads')
  assertEquals(opsNamed(countCall, 'select')[0], ['id', { count: 'exact', head: true }])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /smart-lists/:id: lista sem regras tem lead_count 0 e nem consulta leads', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  const res = await findRoute('/smart-lists/:id').handler(ctx)

  assertEquals((res.data as Record<string, unknown>).lead_count, 0)
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('GET /smart-lists/:id: regra que a API não avalia não derruba a leitura -- lead_count fica null', async () => {
  const fake = makeFakeSb({
    tables: { smart_lists: [{ data: listRow(rulesOf({ field: 'campo_novo', op: 'eq', value: 'x' })) }] },
  })
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  const res = await findRoute('/smart-lists/:id').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals((res.data as Record<string, unknown>).lead_count, null)
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('GET /smart-lists/:id e /leads: id de outra org/inexistente -> 404; id malformado -> 400 sem consulta', async () => {
  for (const path of ['/smart-lists/:id', '/smart-lists/:id/leads']) {
    const missing = makeFakeSb({ tables: { smart_lists: [{ data: null }] } })
    const a = makeTestContext({ fake: missing, params: { id: LIST_ID } })
    assertEquals(await statusOf(findRoute(path).handler(a.ctx)), 404, path)
    assert(hasFilter(callsOn(missing, 'smart_lists')[0], 'eq', 'org_id', TEST_ORG))
    assertEquals(callsOn(missing, 'leads').length, 0)

    const malformed = makeFakeSb()
    const b = makeTestContext({ fake: malformed, params: { id: 'nao-e-uuid' } })
    assertEquals(await statusOf(findRoute(path).handler(b.ctx)), 400, path)
    assertEquals(malformed.calls.length, 0)
  }
})

// ─── GET /smart-lists/:id/leads ──────────────────────────────────────────────

Deno.test('GET /smart-lists/:id/leads: dono do token SEM can_export_leads -> 403 forbidden e NENHUMA consulta', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID }, canExportLeads: false })
  const error = await assertRejects(() => findRoute('/smart-lists/:id/leads').handler(ctx), ApiError)
  assertEquals([error.status, error.code], [403, 'forbidden'])
  assertEquals((error.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(fake.calls.length, 0)
})

Deno.test('GET /smart-lists/:id/leads: aplica recorte da UI + regras, colunas de LEAD_SELECT e paginação keyset', async () => {
  const filters = rulesOf(
    { field: 'status', op: 'eq', value: 'novo' },
    { field: 'lead_score', op: 'gte', value: '50' },
    { field: 'city', op: 'contains', value: 'São Paulo' },
  )
  const fake = leadsFake(filters, [leadRow(LEAD_A, '2026-10-03T00:00:00.000Z')])
  const { ctx } = makeTestContext({ fake, path: `/smart-lists/${LIST_ID}/leads`, params: { id: LIST_ID } })

  const res = await findRoute('/smart-lists/:id/leads').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals((res.data as unknown[]).length, 1)
  assertEquals(res.meta?.has_more, false)
  const [call] = callsOn(fake, 'leads')
  assertEquals(opsNamed(call, 'select')[0][0], LEAD_SELECT)
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'neq', 'status', 'descartado'))
  assertEquals(opsNamed(call, 'or'), [['radar_status.is.null,radar_status.eq.aceito']])
  // LGPD (QA 2026-10-03): lead anonimizado não entra na lista, como já não entra em GET /leads
  assert(hasFilter(call, 'is', 'lgpd_erased_at', null))
  assert(hasFilter(call, 'eq', 'status', 'novo'))
  assert(hasFilter(call, 'gte', 'lead_score', 50))
  assert(hasFilter(call, 'ilike', 'city', '%São Paulo%'))
  assertEquals(opsNamed(call, 'order'), [['created_at', { ascending: false }], ['id', { ascending: false }]])
  assertEquals(opsNamed(call, 'limit'), [[51]])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /smart-lists/:id/leads: página cheia devolve next_cursor; cursor volta como filtro keyset', async () => {
  const rows = [
    leadRow(LEAD_A, '2026-10-03T00:00:00.000Z'),
    leadRow(LEAD_B, '2026-10-02T00:00:00.000Z'),
    leadRow(LEAD_C, '2026-10-01T00:00:00.000Z'),
  ]
  const fake = makeFakeSb({
    tables: {
      smart_lists: [{ data: listRow(rulesOf({ field: 'status', op: 'eq', value: 'novo' })) }, { data: listRow(rulesOf({ field: 'status', op: 'eq', value: 'novo' })) }],
      leads: [{ data: rows }, { data: [] }],
    },
  })
  const first = makeTestContext({ fake, params: { id: LIST_ID }, query: 'limit=2' })
  const res = await findRoute('/smart-lists/:id/leads').handler(first.ctx)

  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  assertEquals(res.meta?.next_cursor, encodeCursor('2026-10-02T00:00:00.000Z', LEAD_B))

  const second = makeTestContext({ fake, params: { id: LIST_ID }, query: `limit=2&cursor=${res.meta?.next_cursor}` })
  await findRoute('/smart-lists/:id/leads').handler(second.ctx)
  const secondLeadsCall = callsOn(fake, 'leads')[1]
  const ors = opsNamed(secondLeadsCall, 'or').map((a) => String(a[0]))
  assertEquals(ors.length, 2)
  assertEquals(ors[1].startsWith('created_at.lt.2026-10-02T00:00:00.000Z'), true)
})

Deno.test('GET /smart-lists/:id/leads: lista sem regras devolve vazio e NÃO consulta leads (fail-closed)', async () => {
  const fake = leadsFake(rulesOf(), [leadRow(LEAD_A, '2026-10-03T00:00:00.000Z')])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  const res = await findRoute('/smart-lists/:id/leads').handler(ctx)

  assertEquals(res.data, [])
  assertEquals(res.meta?.has_more, false)
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('GET /smart-lists/:id/leads: regra inválida/desconhecida -> 422 e nenhum lead é consultado', async () => {
  const bad = [
    rulesOf({ field: 'campo_novo', op: 'eq', value: 'x' }),
    rulesOf({ field: 'status', op: 'regex', value: 'x' }),
    rulesOf({ field: 'lead_score', op: 'gte', value: 'abc' }),
    rulesOf({ field: 'has_email', op: 'eq', value: 'talvez' }),
    rulesOf({ field: 'city', op: 'contains', value: '   ' }),
    rulesOf({ field: 'city', op: 'contains', value: 'a\u0000b' }),
    rulesOf({ field: 'city', op: 'contains', value: 'x'.repeat(201) }),
    { operator: 'OR', rules: [{ field: 'status', op: 'eq', value: 'novo' }] },
    { operator: 'AND', rules: 'status=novo' },
    { operator: 'AND', rules: Array.from({ length: 21 }, () => ({ field: 'status', op: 'eq', value: 'novo' })) },
    rulesOf(null as unknown as { field: string; op: string; value: string }),
    null,
  ]
  for (const filters of bad) {
    const fake = leadsFake(filters)
    const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })
    assertEquals(await statusOf(findRoute('/smart-lists/:id/leads').handler(ctx)), 422, JSON.stringify(filters))
    assertEquals(callsOn(fake, 'leads').length, 0)
  }
})

Deno.test('GET /smart-lists/:id/leads: valor com sintaxe de filtro vai como VALOR tipado, nunca interpolado em or()', async () => {
  const evil = 'novo,org_id.neq.x),or(id.gt.0'
  const fake = leadsFake(rulesOf({ field: 'status', op: 'eq', value: evil }), [])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  await findRoute('/smart-lists/:id/leads').handler(ctx)

  const [call] = callsOn(fake, 'leads')
  assert(hasFilter(call, 'eq', 'status', evil))
  assertEquals(opsNamed(call, 'or'), [['radar_status.is.null,radar_status.eq.aceito']]) // nenhum or() com dado do cliente
})

Deno.test('GET /smart-lists/:id/leads: tags usam literal de array com aspas escapadas (vírgula, chave e aspa não quebram)', async () => {
  const filters = rulesOf(
    { field: 'tags', op: 'contains', value: 'a,b}"c\\d' },
    { field: 'tags', op: 'not_contains', value: 'vip' },
  )
  const fake = leadsFake(filters, [])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  await findRoute('/smart-lists/:id/leads').handler(ctx)

  const [call] = callsOn(fake, 'leads')
  assertEquals(opsNamed(call, 'filter'), [['tags', 'cs', '{"a,b}\\"c\\\\d"}']])
  assertEquals(opsNamed(call, 'not'), [['tags', 'cs', '{"vip"}']])
})

Deno.test('GET /smart-lists/:id/leads: curingas de LIKE no valor viram literais (cidade/estado)', async () => {
  const filters = rulesOf(
    { field: 'city', op: 'contains', value: '50%_off' },
    { field: 'state', op: 'eq', value: 'SP' },
  )
  const fake = leadsFake(filters, [])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  await findRoute('/smart-lists/:id/leads').handler(ctx)

  const [call] = callsOn(fake, 'leads')
  assertEquals(opsNamed(call, 'ilike'), [['city', '%50\\%\\_off%'], ['state', 'SP']])
})

Deno.test('GET /smart-lists/:id/leads: campos booleanos, score <=, status neq e source', async () => {
  const filters = rulesOf(
    { field: 'has_email', op: 'eq', value: 'true' },
    { field: 'has_phone', op: 'eq', value: 'false' },
    { field: 'unsubscribed_email', op: 'eq', value: 'false' },
    { field: 'unsubscribed_whatsapp', op: 'eq', value: 'true' },
    { field: 'lead_score', op: 'lte', value: '80' },
    { field: 'status', op: 'neq', value: 'qualificado' },
    { field: 'source', op: 'eq', value: 'csv' },
  )
  const fake = leadsFake(filters, [])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  await findRoute('/smart-lists/:id/leads').handler(ctx)

  const [call] = callsOn(fake, 'leads')
  assert(hasFilter(call, 'not', 'email', 'is', null))
  assert(hasFilter(call, 'is', 'phone', null))
  assert(hasFilter(call, 'eq', 'unsubscribed_email', false))
  assert(hasFilter(call, 'eq', 'unsubscribed_whatsapp', true))
  assert(hasFilter(call, 'lte', 'lead_score', 80))
  assert(hasFilter(call, 'neq', 'status', 'qualificado'))
  assert(hasFilter(call, 'eq', 'source', 'csv'))
})

Deno.test('GET /smart-lists/:id/leads: is_favorite usa os favoritos do DONO DO TOKEN e só UUIDs válidos', async () => {
  const fake = leadsFake(
    rulesOf({ field: 'is_favorite', op: 'eq', value: 'true' }),
    [],
    { lead_favorites: [{ data: [{ lead_id: LEAD_A }, { lead_id: 'x,or(1=1)' }, { lead_id: LEAD_B }] }] },
  )
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  await findRoute('/smart-lists/:id/leads').handler(ctx)

  const [favCall] = callsOn(fake, 'lead_favorites')
  assert(hasFilter(favCall, 'eq', 'user_id', TEST_USER))
  assertEquals(opsNamed(favCall, 'select')[0][0], 'lead_id')
  const [call] = callsOn(fake, 'leads')
  assertEquals(opsNamed(call, 'in'), [['id', [LEAD_A, LEAD_B]]])
  // lead_favorites não tem org_id: o escopo é por usuário; todo o resto continua por org.
  assert(everyCallScopedToOrg(fake, TEST_ORG, ['lead_favorites']))
})

Deno.test('GET /smart-lists/:id/leads: is_favorite=false exclui favoritos; sem favoritos usa UUID nulo (casa todos)', async () => {
  const withFavs = leadsFake(
    rulesOf({ field: 'is_favorite', op: 'eq', value: 'false' }),
    [],
    { lead_favorites: [{ data: [{ lead_id: LEAD_A }, { lead_id: LEAD_B }] }] },
  )
  await findRoute('/smart-lists/:id/leads').handler(makeTestContext({ fake: withFavs, params: { id: LIST_ID } }).ctx)
  assertEquals(opsNamed(callsOn(withFavs, 'leads')[0], 'not').filter((a) => a[0] === 'id'), [['id', 'in', `(${LEAD_A},${LEAD_B})`]])

  const noFavs = leadsFake(
    rulesOf({ field: 'is_favorite', op: 'eq', value: 'false' }),
    [],
    { lead_favorites: [{ data: [] }] },
  )
  await findRoute('/smart-lists/:id/leads').handler(makeTestContext({ fake: noFavs, params: { id: LIST_ID } }).ctx)
  assertEquals(opsNamed(callsOn(noFavs, 'leads')[0], 'not').filter((a) => a[0] === 'id'), [['id', 'in', `(${NIL_UUID})`]])
})

Deno.test('GET /smart-lists/:id/leads: favoritos demais para a API avaliar -> 422 sem consultar leads', async () => {
  const many = Array.from({ length: MAX_FAVORITE_IDS + 1 }, () => ({ lead_id: LEAD_A }))
  const fake = leadsFake(rulesOf({ field: 'is_favorite', op: 'eq', value: 'true' }), [], { lead_favorites: [{ data: many }] })
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  assertEquals(await statusOf(findRoute('/smart-lists/:id/leads').handler(ctx)), 422)
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('GET /smart-lists/:id/leads: sem regra is_favorite nem consulta lead_favorites', async () => {
  const fake = leadsFake(rulesOf({ field: 'status', op: 'eq', value: 'novo' }), [])
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })
  await findRoute('/smart-lists/:id/leads').handler(ctx)
  assertEquals(callsOn(fake, 'lead_favorites').length, 0)
})

Deno.test('GET /smart-lists/:id/leads: erro de banco vira ApiError sem vazar detalhe', async () => {
  const fake = makeFakeSb({
    tables: {
      smart_lists: [{ data: listRow(rulesOf({ field: 'status', op: 'eq', value: 'novo' })) }],
      leads: [{ error: { code: 'XX000', message: 'column "secret_col" of relation "leads"' } }],
    },
  })
  const { ctx } = makeTestContext({ fake, params: { id: LIST_ID } })

  const err = await assertRejects(() => findRoute('/smart-lists/:id/leads').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 500)
  assertEquals((err as ApiError).message.includes('secret_col'), false)
})

// ─── POST /smart-lists ───────────────────────────────────────────────────────

Deno.test('POST /smart-lists: org no plano básico -> 402 plan_limit_reached antes de tocar o banco', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    plan: 'basico',
    body: { name: 'Teste', filters: rulesOf() },
  })

  const err = await errorOf(findRoute('/smart-lists', 'POST').handler(ctx))

  assertEquals([err.status, err.code], [402, 'plan_limit_reached'])
  assertEquals(fake.calls.length, 0)
})

Deno.test('POST /smart-lists: corpo mínimo -> defaults de cor/filtros, lead_count 0 sem consultar leads, audita', async () => {
  const fake = makeFakeSb({
    tables: { smart_lists: [{ data: listRow(rulesOf()) }] }, // name/color default já batem com os defaults do handler
  })
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    body: { name: 'Quentes de SP' },
  })

  const res = await findRoute('/smart-lists', 'POST').handler(ctx)

  assertEquals(res.status, 201)
  const data = res.data as Record<string, unknown>
  assertEquals(data.id, LIST_ID)
  assertEquals(data.lead_count, 0)
  assertEquals('org_id' in data, false)
  const [call] = callsOn(fake, 'smart_lists')
  assertEquals(opsNamed(call, 'insert')[0][0], {
    org_id: TEST_ORG,
    created_by: TEST_USER,
    name: 'Quentes de SP',
    color: '#3B82F6',
    filters: { operator: 'AND', rules: [] },
  })
  assertEquals(audits, [{ action: 'smart_list_created', entityName: 'Quentes de SP', metadata: { smart_list_id: LIST_ID } }])
  // 0 regras -> nem a contagem de lead_count toca a tabela leads (mesma otimização do GET /smart-lists/:id).
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('POST /smart-lists: filtros são NORMALIZADOS antes do insert (operator adicionado, valor numérico cru vira string) -- nunca o corpo cru do cliente; lead_count é calculado (não 0 fixo)', async () => {
  // Cliente manda sem `operator` e com um `value` numérico cru -- `parseSmartListRules`
  // aceita isso (parseRule converte pra string), mas o que tem que ser GRAVADO é o
  // resultado normalizado, nunca o corpo bruto: um `value` numérico persistido quebraria
  // `escapeLike` (`v.replace(...)`) na UI (SmartLists.tsx) ao reabrir a lista.
  const rawFilters = { rules: [{ field: 'lead_score', op: 'gte', value: 70 }] }
  const normalizedFilters = rulesOf({ field: 'lead_score', op: 'gte', value: '70' })
  const base = makeFakeSb({
    tables: { smart_lists: [{ data: listRow(normalizedFilters, { name: 'Quentes', color: '#EF4444' }) }] },
  })
  const fake = withLeadCount(base, 3)
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    body: { name: 'Quentes', color: '#EF4444', filters: rawFilters },
  })

  const res = await findRoute('/smart-lists', 'POST').handler(ctx)

  assertEquals(res.status, 201)
  const data = res.data as Record<string, unknown>
  assertEquals(data.lead_count, 3)
  assertEquals(data.filters, normalizedFilters)
  const [call] = callsOn(fake, 'smart_lists')
  assertEquals(opsNamed(call, 'insert')[0][0], {
    org_id: TEST_ORG,
    created_by: TEST_USER,
    name: 'Quentes',
    color: '#EF4444',
    filters: normalizedFilters,
  })
  assertEquals(audits, [{ action: 'smart_list_created', entityName: 'Quentes', metadata: { smart_list_id: LIST_ID } }])
})

Deno.test('POST /smart-lists: falha ao contar leads DEPOIS do insert (não só a 422 que countMatchingLeads já trata) nunca vira 5xx -- lead_count fica null', async () => {
  // O insert já comitou quando a contagem roda -- uma falha aqui (ex.: timeout de DB)
  // NUNCA pode derrubar a resposta: devolveria erro pra uma lista que já existe e, como
  // só 2xx guarda a Idempotency-Key, um retry criaria uma segunda lista duplicada.
  const filters = rulesOf({ field: 'status', op: 'eq', value: 'novo' })
  const fake = makeFakeSb({
    tables: {
      smart_lists: [{ data: listRow(filters, { name: 'Quentes', color: '#EF4444' }) }],
      leads: [{ error: { code: 'XX000', message: 'statement timeout' } }],
    },
  })
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    body: { name: 'Quentes', color: '#EF4444', filters },
  })

  const res = await findRoute('/smart-lists', 'POST').handler(ctx)

  assertEquals(res.status, 201)
  assertEquals((res.data as Record<string, unknown>).lead_count, null)
  // A criação em si foi auditada normalmente -- só a contagem pós-insert falhou.
  assertEquals(audits, [{ action: 'smart_list_created', entityName: 'Quentes', metadata: { smart_list_id: LIST_ID } }])
})

Deno.test('POST /smart-lists: validação estrita -> 400 (campo desconhecido, nome, cor, filtros não-objeto) e nada é tocado', async () => {
  const invalidBodies: Array<Record<string, unknown>> = [
    { name: 'Lista', org_id: TEST_ORG },
    { name: 'Lista', created_by: TEST_USER },
    {},
    { name: 'A' },
    { name: 'x'.repeat(51) },
    { name: 'Lista', color: 'azul' },
    { name: 'Lista', color: '#fff' },
    { name: 'Lista', filters: 'status=novo' },
    { name: 'Lista', filters: null },
  ]
  for (const body of invalidBodies) {
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({ fake, method: 'POST', path: '/smart-lists', body })
    const err = await errorOf(findRoute('/smart-lists', 'POST').handler(ctx))
    assertEquals(err.code, 'invalid_request', JSON.stringify(body))
    assertEquals(fake.calls.length, 0, `não pode tocar o banco com corpo inválido: ${JSON.stringify(body)}`)
  }
})

Deno.test('POST /smart-lists: filtros que a API não avalia -> 422 (mesmo erro de parseSmartListRules) e NADA é inserido', async () => {
  const fake = makeFakeSb()
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    body: { name: 'Quentes', filters: rulesOf({ field: 'campo_novo', op: 'eq', value: 'x' }) },
  })

  assertEquals(await statusOf(findRoute('/smart-lists', 'POST').handler(ctx)), 422)
  assertEquals(fake.calls.length, 0)
  assertEquals(audits.length, 0)
})

Deno.test('POST /smart-lists com filters array bruto retorna 400', async () => {
  // `s.json()` rejeita o array antes de chegar em parseSmartListRules (validate.ts:256),
  // então o erro é 400 invalid_request e não 422.
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({
    fake,
    method: 'POST',
    path: '/smart-lists',
    body: { name: 'Lista', filters: [] },
  })

  const err = await errorOf(findRoute('/smart-lists', 'POST').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
  assertEquals(fake.calls.length, 0)
})

// ─── PATCH /smart-lists/:id ──────────────────────────────────────────────────

Deno.test('PATCH /smart-lists/:id: só name -> 200, filters da linha não muda, audita', async () => {
  const filters = rulesOf({ field: 'status', op: 'eq', value: 'novo' })
  const fake = makeFakeSb({
    tables: {
      smart_lists: [
        { data: listRow(filters) }, // loadSmartList (antes de escrever)
        { data: null }, // resposta do próprio update() -- só o erro importa aqui
        { data: listRow(filters, { name: 'Outro nome' }) }, // loadSmartList (depois de escrever)
      ],
    },
  })
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: { name: 'Outro nome' },
  })

  const res = await findRoute('/smart-lists/:id', 'PATCH').handler(ctx)

  assertEquals(res.status, 200)
  const data = res.data as Record<string, unknown>
  assertEquals(data.name, 'Outro nome')
  assertEquals(data.filters, filters) // regra não enviada no PATCH -> não muda

  const calls = callsOn(fake, 'smart_lists')
  assertEquals(calls.length, 3)
  const patch = opsNamed(calls[1], 'update')[0][0] as Record<string, unknown>
  assertEquals(patch.name, 'Outro nome')
  // `updated_at` tem que ir no update -- a UI grava isso em toda edição
  // (SmartLists.tsx:474) e o card/editor exibem essa coluna.
  assert(typeof patch.updated_at === 'string')
  assertEquals(Object.keys(patch).sort(), ['name', 'updated_at'])
  assert(hasFilter(calls[1], 'eq', 'id', LIST_ID))
  assert(hasFilter(calls[1], 'eq', 'org_id', TEST_ORG))
  assertEquals(audits, [{
    action: 'smart_list_updated',
    entityName: 'Outro nome',
    // `changed` reflete os campos que o CLIENTE enviou, não inclui `updated_at`
    // (que é implícito em toda edição, não uma "mudança" relatada por quem chamou).
    metadata: { smart_list_id: LIST_ID, changed: ['name'] },
  }])
})

Deno.test('PATCH /smart-lists/:id: filtros são NORMALIZADOS antes do update (operator adicionado, valor numérico cru vira string) -- nunca o corpo cru do cliente', async () => {
  const oldFilters = rulesOf({ field: 'status', op: 'eq', value: 'novo' })
  // Cliente manda sem `operator` e com um `value` numérico cru -- mesmo cenário do
  // POST: o que é GRAVADO tem que ser o resultado normalizado, nunca o corpo bruto.
  const rawFilters = { rules: [{ field: 'lead_score', op: 'gte', value: 70 }] }
  const normalizedFilters = rulesOf({ field: 'lead_score', op: 'gte', value: '70' })
  const fake = makeFakeSb({
    tables: {
      smart_lists: [
        { data: listRow(oldFilters) },
        { data: null },
        { data: listRow(normalizedFilters) },
      ],
    },
  })
  const { ctx } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: { filters: rawFilters },
  })

  const res = await findRoute('/smart-lists/:id', 'PATCH').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals((res.data as Record<string, unknown>).filters, normalizedFilters)
  const calls = callsOn(fake, 'smart_lists')
  const patch = opsNamed(calls[1], 'update')[0][0] as Record<string, unknown>
  assertEquals(patch.filters, normalizedFilters)
  assert(typeof patch.updated_at === 'string')
  assertEquals(Object.keys(patch).sort(), ['filters', 'updated_at'])
})

Deno.test('PATCH /smart-lists/:id: filtros que a API não avalia -> 422 e o update não acontece', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
  const { ctx, audits } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: { filters: rulesOf({ field: 'campo_novo', op: 'eq', value: 'x' }) },
  })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx)), 422)
  assertEquals(callsOn(fake, 'smart_lists').length, 1) // só o load -- nenhum update
  assertEquals(audits.length, 0)
})

Deno.test('PATCH /smart-lists/:id com filters array bruto retorna 400', async () => {
  // Mesmo caminho do POST: `s.json()` recusa o array antes de parseSmartListRules.
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
  const { ctx } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: { filters: [1, 2, 3] },
  })

  const err = await errorOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
  assertEquals(callsOn(fake, 'smart_lists').length, 1) // só o load -- nenhum update
})

Deno.test('PATCH /smart-lists/:id: outra org/inexistente -> 404 sem tocar o update', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: null }] } })
  const { ctx } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: { name: 'Outro nome' },
  })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx)), 404)
  assertEquals(callsOn(fake, 'smart_lists').length, 1)
})

Deno.test('PATCH /smart-lists/:id: org no plano básico -> 402 plan_limit_reached, sem update', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
  const { ctx } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    plan: 'basico',
    body: { name: 'Outro nome' },
  })

  const err = await errorOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx))

  assertEquals([err.status, err.code], [402, 'plan_limit_reached'])
  assertEquals(callsOn(fake, 'smart_lists').length, 1) // só o load (loadSmartList) -- nada escrito
})

Deno.test('PATCH /smart-lists/:id: corpo vazio -> 400 invalid_request (mesma mensagem de groups.ts), sem update', async () => {
  const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
  const { ctx } = makeTestContext({
    fake,
    method: 'PATCH',
    path: `/smart-lists/${LIST_ID}`,
    params: { id: LIST_ID },
    body: {},
  })

  const err = await errorOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx))

  assertEquals(err.code, 'invalid_request')
  assertEquals(err.message, 'Envie ao menos um campo para alterar.')
  assertEquals(callsOn(fake, 'smart_lists').length, 1)
})

Deno.test('PATCH /smart-lists/:id: validação estrita -> 400 (campo desconhecido, nome curto, cor inválida, filtros não-objeto) sem update', async () => {
  const invalidBodies: Array<Record<string, unknown>> = [
    { org_id: TEST_ORG },
    { created_by: TEST_USER },
    { name: 'A' },
    { name: 'x'.repeat(51) },
    { color: 'azul' },
    { color: '#fff' },
    { filters: 'status=novo' },
    { filters: null },
  ]
  for (const body of invalidBodies) {
    const fake = makeFakeSb({ tables: { smart_lists: [{ data: listRow(rulesOf()) }] } })
    const { ctx } = makeTestContext({
      fake,
      method: 'PATCH',
      path: `/smart-lists/${LIST_ID}`,
      params: { id: LIST_ID },
      body,
    })
    const err = await errorOf(findRoute('/smart-lists/:id', 'PATCH').handler(ctx))
    assertEquals(err.code, 'invalid_request', JSON.stringify(body))
    assertEquals(callsOn(fake, 'smart_lists').length, 1, `não pode fazer update com corpo inválido: ${JSON.stringify(body)}`)
  }
})

// ─── DELETE /smart-lists/:id ─────────────────────────────────────────────────

// `smart_lists` roteirizado com 2 respostas FIFO: a 1ª para `loadSmartList` (carga),
// a 2ª para o próprio `delete().select('id')`. `extra` pode sobrescrever qualquer
// tabela (ex.: fazer o load falhar com `{ smart_lists: [{ data: null }] }`).
function deleteScript(role: string | null, extra: Record<string, Array<{ data?: unknown; error?: { code?: string; message?: string } }>> = {}) {
  return {
    tables: {
      profiles: role === null ? [{ data: null }] : [{ data: { role } }],
      smart_lists: [{ data: listRow(rulesOf()) }, { data: [{ id: LIST_ID }] }],
      ...extra,
    },
  }
}

Deno.test('DELETE /smart-lists/:id: owner/admin exclui e audita', async () => {
  for (const role of ['owner', 'admin']) {
    const fake = makeFakeSb(deleteScript(role))
    const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

    const res = await findRoute('/smart-lists/:id', 'DELETE').handler(ctx)

    assertEquals(res.status, 200)
    assertEquals(res.data, { id: LIST_ID, deleted: true })
    const calls = callsOn(fake, 'smart_lists')
    assertEquals(calls.length, 2, role)
    assert(calls[1].ops.some((o) => o.op === 'delete'), role)
    assert(hasFilter(calls[1], 'eq', 'id', LIST_ID), role)
    assert(hasFilter(calls[1], 'eq', 'org_id', TEST_ORG), role)
    assertEquals(audits, [{ action: 'smart_list_deleted', entityName: 'Quentes de SP', metadata: { smart_list_id: LIST_ID } }], role)
  }
})

// Paridade com a policy PERMISSIVE `smart_lists_delete_admin` (migration 146): o
// gateway escreve como service_role (RLS não vale) e `smartlists:write` é concedido
// a qualquer papel (can_access_smart_lists é true por padrão pra member também,
// migration 366) -- então a checagem de papel é refeita no handler.
Deno.test('DELETE /smart-lists/:id: membro comum -> 403 e nada é apagado', async () => {
  const fake = makeFakeSb(deleteScript('member'))
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'DELETE').handler(ctx)), 403)
  assertEquals(callsOn(fake, 'smart_lists').filter((c) => c.ops.some((o) => o.op === 'delete')).length, 0)
  assertEquals(audits.length, 0)
})

Deno.test('DELETE /smart-lists/:id: dono do token sem perfil na org -> 403', async () => {
  const fake = makeFakeSb(deleteScript(null))
  const { ctx } = makeTestContext({ fake, method: 'DELETE', path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'DELETE').handler(ctx)), 403)
})

Deno.test('DELETE /smart-lists/:id: outra org/inexistente -> 404 (nem chega a checar o papel)', async () => {
  const fake = makeFakeSb(deleteScript('owner', { smart_lists: [{ data: null }] }))
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'DELETE').handler(ctx)), 404)
  assertEquals(audits.length, 0)
  assertEquals(callsOn(fake, 'profiles').length, 0, 'carrega a lista ANTES do papel -- 404 não distingue de "sem permissão"')
})

Deno.test('DELETE /smart-lists/:id: corrida (o DELETE não afeta nenhuma linha) -> 404', async () => {
  const fake = makeFakeSb(deleteScript('owner', { smart_lists: [{ data: listRow(rulesOf()) }, { data: [] }] }))
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', path: `/smart-lists/${LIST_ID}`, params: { id: LIST_ID } })

  assertEquals(await statusOf(findRoute('/smart-lists/:id', 'DELETE').handler(ctx)), 404)
  assertEquals(audits.length, 0)
})

// ─── parseSmartListRules (unidade) ───────────────────────────────────────────

Deno.test('parseSmartListRules: aceita valor numérico cru e filters sem operator', () => {
  const rules = parseSmartListRules({ rules: [{ field: 'lead_score', op: 'gte', value: 70 }] })
  assertEquals(rules, [{ field: 'lead_score', op: 'gte', value: '70' }])
})

Deno.test('parseSmartListRules: erro 422 indica só o nº da regra, sem eco do conteúdo', () => {
  const err = assertThrows(
    () => parseSmartListRules(rulesOf({ field: 'status', op: 'eq', value: 'novo' }, { field: 'city', op: 'zzz', value: 'segredo-do-cliente' })),
    ApiError,
  ) as ApiError
  assertEquals(err.status, 422)
  assertEquals(err.details, { rule: 2 })
  assertEquals(JSON.stringify(err).includes('segredo-do-cliente'), false)
})
