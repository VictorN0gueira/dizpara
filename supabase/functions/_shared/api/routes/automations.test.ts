// Testes das rotas somente-leitura de automações CLÁSSICAS (tabela `triggers`).
// Foco: isolação por org, whitelist exata de colunas (sem `org_id` nem
// `scheduled_claimed_at`), paginação por cursor e que `is_system = true` NUNCA é
// filtrado pelo GET (lista ou detalhe) -- só PATCH/DELETE (Tasks 5/6) bloqueiam.
//
// Rodar: deno test --allow-env --allow-read --allow-net _shared/api/routes/automations.test.ts

import { assert, assertEquals, assertInstanceOf } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { automationRoutes } from './automations.ts'
import { compileRoutes } from '../router.ts'
import { decodeCursor, encodeCursor } from '../http.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  hasFilter,
  makeFakeSb,
  makeTestContext,
  TEST_ORG,
  type FakeSb,
  type FakeSbScript,
  type TestContextOptions,
} from '../test-utils.ts'
import { ApiError, type RouteDef } from '../types.ts'

const AUTOMATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function leadId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function route(method: string, path: string): RouteDef {
  const found = automationRoutes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`rota ${method} ${path} não existe`)
  return found
}

function run(method: string, path: string, opts: TestContextOptions & { script?: FakeSbScript } = {}) {
  const def = route(method, path)
  const fake = opts.fake ?? makeFakeSb(opts.script)
  const made = makeTestContext({ ...opts, fake, method, path })
  return { def, ...made }
}

async function expectApiError(promise: Promise<unknown>, status: number, code: string): Promise<ApiError> {
  try {
    await promise
  } catch (e) {
    assertInstanceOf(e, ApiError)
    assertEquals([e.status, e.code], [status, code])
    return e
  }
  throw new Error(`esperava ApiError ${status}/${code}, mas a chamada terminou sem erro`)
}

function assertIsolated(fake: FakeSb): void {
  assert(everyCallScopedToOrg(fake, TEST_ORG), 'toda query deve filtrar por org_id')
}

// As 16 colunas exatas que a whitelist expõe, NA ORDEM que TRIGGER_COLUMNS declara
// (espelha `DbTrigger` menos `org_id`). Igualdade de ordem/conjunto (não só
// presença/ausência isolada) pega tanto um vazamento de `org_id`/`scheduled_claimed_at`
// quanto uma coluna nova esquecida neste teste -- mesmo idioma de
// email-configs.test.ts's EXPECTED_COLUMNS.
const EXPECTED_COLUMNS = [
  'id', 'name', 'event_type', 'conditions', 'action_type', 'action_payload',
  'actions', 'enabled', 'is_system', 'is_seed_default', 'paused_by_admin',
  'last_run_at', 'run_count', 'created_by', 'created_at', 'updated_at',
]

function selectedColumns(fake: FakeSb, table: string): string[] {
  const call = callsOn(fake, table)[0]
  return String(call.ops.find((o) => o.op === 'select')?.args[0]).split(',')
}

function automationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: AUTOMATION_ID,
    name: 'Boas-vindas por WhatsApp',
    event_type: 'lead_created',
    conditions: { tag_contains: '' },
    action_type: 'send_whatsapp',
    action_payload: { instance_id: 'inst-1', message: 'Olá!' },
    actions: [{ action_type: 'send_whatsapp', action_payload: { instance_id: 'inst-1', message: 'Olá!' } }],
    enabled: true,
    is_system: false,
    is_seed_default: false,
    paused_by_admin: false,
    last_run_at: null,
    run_count: 0,
    created_by: '22222222-2222-4222-8222-222222222222',
    created_at: '2026-10-01T09:00:00+00:00',
    updated_at: '2026-10-01T09:00:00+00:00',
    ...overrides,
  }
}

// ─── declaração das rotas ────────────────────────────────────────────────────

Deno.test('rotas: escopo automations:read, read/none, 2 rotas, e o roteador compila', () => {
  assertEquals(compileRoutes(automationRoutes).length, automationRoutes.length)
  const table = automationRoutes.map((r) => `${r.method} ${r.path} | ${r.scope} | ${r.rateClass} | ${r.idempotency}`)
  assertEquals(table, [
    'GET /automations | automations:read | read | none',
    'GET /automations/:id | automations:read | read | none',
  ])
})

// ─── GET /automations ────────────────────────────────────────────────────────

Deno.test('GET /automations: lista da org, colunas EXATAS (sem org_id nem scheduled_claimed_at)', async () => {
  const rows = [automationRow(), automationRow({ id: leadId(9), name: 'Outra automação' })]
  const { def, ctx, fake } = run('GET', '/automations', { script: { tables: { triggers: [{ data: rows }] } } })

  const res = await def.handler(ctx)
  const items = res.data as Array<Record<string, unknown>>

  assertEquals(items.length, 2)
  assertEquals(res.meta?.has_more, false)
  assert(!('org_id' in items[0]) && !('scheduled_claimed_at' in items[0]))

  const [call] = callsOn(fake, 'triggers')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assertEquals(selectedColumns(fake, 'triggers'), EXPECTED_COLUMNS)
  assertIsolated(fake)
})

Deno.test('GET /automations: pagina por keyset (limit+1 -> next_cursor) e aplica o cursor recebido', async () => {
  const rows = [
    automationRow({ id: leadId(1), created_at: '2026-10-03T00:00:00+00:00' }),
    automationRow({ id: leadId(2), created_at: '2026-10-02T00:00:00+00:00' }),
    automationRow({ id: leadId(3), created_at: '2026-10-01T00:00:00+00:00' }),
  ]
  const first = run('GET', '/automations', { query: 'limit=2', script: { tables: { triggers: [{ data: rows }] } } })
  const res = await first.def.handler(first.ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  assertEquals(decodeCursor(String(res.meta?.next_cursor)), { createdAt: '2026-10-02T00:00:00+00:00', id: leadId(2) })

  const cursor = encodeCursor('2026-10-02T00:00:00+00:00', leadId(2))
  const next = run('GET', '/automations', { query: `limit=2&cursor=${cursor}`, script: { tables: { triggers: [{ data: [] }] } } })
  const nextRes = await next.def.handler(next.ctx)
  assertEquals(nextRes.meta?.has_more, false)
  const orOp = callsOn(next.fake, 'triggers')[0].ops.find((o) => o.op === 'or')
  assertEquals(orOp?.args[0], `created_at.lt.2026-10-02T00:00:00+00:00,and(created_at.eq.2026-10-02T00:00:00+00:00,id.lt.${leadId(2)})`)
})

Deno.test('GET /automations: org sem automação -> lista vazia', async () => {
  const { def, ctx } = run('GET', '/automations', { script: { tables: { triggers: [{ data: [] }] } } })
  const res = await def.handler(ctx)
  assertEquals(res.data, [])
  assertEquals(res.meta?.has_more, false)
})

Deno.test('GET /automations: automação is_system=true NÃO é filtrada da lista', async () => {
  const rows = [automationRow({ is_system: true, is_seed_default: true, name: 'Qualificador de IA (sistema)' })]
  const { def, ctx } = run('GET', '/automations', { script: { tables: { triggers: [{ data: rows }] } } })
  const res = await def.handler(ctx)
  const items = res.data as Array<Record<string, unknown>>
  assertEquals(items.length, 1)
  assertEquals(items[0].is_system, true)
})

Deno.test('GET /automations: parâmetros inválidos -> 400', async () => {
  for (const query of ['limit=0', 'limit=999', 'cursor=lixo']) {
    const { def, ctx } = run('GET', '/automations', { query })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
  }
})

// ─── GET /automations/:id ────────────────────────────────────────────────────

Deno.test('GET /automations/:id: devolve a automação completa (conditions/action_type/action_payload/actions)', async () => {
  const { def, ctx, fake } = run('GET', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const res = await def.handler(ctx)
  const data = res.data as Record<string, unknown>

  assertEquals(data.id, AUTOMATION_ID)
  assertEquals(data.event_type, 'lead_created')
  assertEquals(data.conditions, { tag_contains: '' })
  assertEquals(data.action_type, 'send_whatsapp')
  assertEquals(data.action_payload, { instance_id: 'inst-1', message: 'Olá!' })
  assertEquals(data.actions, [{ action_type: 'send_whatsapp', action_payload: { instance_id: 'inst-1', message: 'Olá!' } }])
  assert(!('org_id' in data) && !('scheduled_claimed_at' in data))

  const [call] = callsOn(fake, 'triggers')
  assert(hasFilter(call, 'eq', 'id', AUTOMATION_ID))
  assertEquals(selectedColumns(fake, 'triggers'), EXPECTED_COLUMNS)
  assertIsolated(fake)
})

Deno.test('GET /automations/:id: automação is_system=true É retornada normalmente (GET não filtra, só PATCH/DELETE bloqueiam)', async () => {
  const { def, ctx } = run('GET', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: automationRow({ is_system: true, is_seed_default: true }) }] } },
  })
  const res = await def.handler(ctx)
  const data = res.data as Record<string, unknown>
  assertEquals(data.is_system, true)
  assertEquals(data.is_seed_default, true)
})

Deno.test('GET /automations/:id: automação de outra org/inexistente -> 404', async () => {
  const { def, ctx, fake } = run('GET', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: null }] } },
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
  assert(hasFilter(callsOn(fake, 'triggers')[0], 'eq', 'org_id', TEST_ORG))
})

Deno.test('GET /automations/:id: id malformado -> 400, zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('GET', '/automations/:id', { params: { id: 'nao-e-uuid' } })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(fake.calls.length, 0)
})
