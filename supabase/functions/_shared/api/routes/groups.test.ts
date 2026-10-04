// Testes das rotas de GRUPOS DE LEADS da API pública.
//
// Rodar com:
//   deno test --allow-env --allow-read _shared/api/routes/groups.test.ts

import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { decodeCursor, encodeCursor } from '../http.ts'
import { compileRoutes } from '../router.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  hasFilter,
  insertsCarryOrg,
  makeFakeSb,
  makeTestContext,
  TEST_ORG,
  type FakeSb,
  type FakeSbScript,
  type TestContextOptions,
} from '../test-utils.ts'
import { ApiError, type RouteDef } from '../types.ts'
import { GROUP_ICONS, groupRoutes, MAX_LEADS_PER_CALL } from './groups.ts'

const GROUP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ADDED_AT = '2026-10-01T10:00:00.123456+00:00'

function leadId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function route(method: string, path: string): RouteDef {
  const found = groupRoutes.find((r) => r.method === method && r.path === path)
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

function groupRow(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP_ID,
    name: 'Clientes VIP',
    description: null,
    color: '#09C0E0',
    icon: 'UsersThree',
    created_at: '2026-10-01T09:00:00+00:00',
    updated_at: '2026-10-01T09:00:00+00:00',
    lead_group_members: [{ count: 3 }],
    ...overrides,
  }
}

/** Intercepta o fetch que fireAutomationEvent usa e devolve as chamadas gravadas. */
async function withCapturedEvents<T>(fn: () => Promise<T>): Promise<{ result: T; events: Array<Record<string, unknown>>; headers: Headers[] }> {
  const originalFetch = globalThis.fetch
  const prevUrl = Deno.env.get('SUPABASE_URL')
  const prevToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
  Deno.env.set('SUPABASE_URL', 'https://supabase.test')
  Deno.env.set('INTERNAL_FUNCTION_TOKEN', 'internal-test-token')
  const events: Array<Record<string, unknown>> = []
  const headers: Headers[] = []
  globalThis.fetch = ((_input: Request | URL | string, init?: RequestInit) => {
    events.push(JSON.parse(String(init?.body ?? '{}')))
    headers.push(new Headers(init?.headers))
    return Promise.resolve(new Response('{}', { status: 200 }))
  }) as typeof fetch
  try {
    const result = await fn()
    return { result, events, headers }
  } finally {
    globalThis.fetch = originalFetch
    if (prevUrl === undefined) Deno.env.delete('SUPABASE_URL')
    else Deno.env.set('SUPABASE_URL', prevUrl)
    if (prevToken === undefined) Deno.env.delete('INTERNAL_FUNCTION_TOKEN')
    else Deno.env.set('INTERNAL_FUNCTION_TOKEN', prevToken)
  }
}

function assertIsolated(fake: FakeSb): void {
  assert(everyCallScopedToOrg(fake, TEST_ORG), 'toda query deve filtrar por org_id')
  assert(insertsCarryOrg(fake, TEST_ORG), 'todo insert/upsert deve carregar org_id')
}

// ─── declaração das rotas ────────────────────────────────────────────────────

Deno.test('rotas: escopos, classes e idempotência declarados como combinado', () => {
  const table = groupRoutes.map((r) => `${r.method} ${r.path} | ${r.scope} | ${r.rateClass} | ${r.idempotency}`)
  assertEquals(table, [
    'GET /groups | groups:read | read | none',
    'GET /groups/:id | groups:read | read | none',
    'POST /groups | groups:write | write | optional',
    'PATCH /groups/:id | groups:write | write | none',
    'DELETE /groups/:id | groups:write | write | none',
    'GET /groups/:id/members | groups:read | read | none',
    'POST /groups/:id/members | groups:write | write | optional',
    'DELETE /groups/:id/members/:lead_id | groups:write | write | none',
  ])
})

Deno.test('rotas: o roteador compila (sem path duplicado/malformado)', () => {
  assertEquals(compileRoutes(groupRoutes).length, groupRoutes.length)
})

Deno.test('ícones: GROUP_ICONS (API) == GROUP_ICONS de LeadGroups.tsx (UI)', async () => {
  const tsx = await Deno.readTextFile(new URL('../../../../../frontend/src/features/leads/LeadGroups.tsx', import.meta.url))
  const block = tsx.slice(tsx.indexOf('export const GROUP_ICONS'), tsx.indexOf('export const ICON_MAP'))
  const uiIcons = Array.from(block.matchAll(/name:\s*'([A-Za-z]+)'/g), (m) => m[1])
  assertEquals([...GROUP_ICONS].sort(), uiIcons.sort())
})

// ─── GET /groups ─────────────────────────────────────────────────────────────

Deno.test('GET /groups: lista com member_count numa query só (sem N+1) e sem org_id', async () => {
  const { def, ctx, fake } = run('GET', '/groups', {
    script: { tables: { lead_groups: [{ data: [groupRow(), groupRow({ id: leadId(9), lead_group_members: [{ count: 0 }] })] }] } },
  })
  const res = await def.handler(ctx)
  const items = res.data as Array<Record<string, unknown>>
  assertEquals(items.map((g) => g.member_count), [3, 0])
  assert(!('lead_group_members' in items[0]) && !('org_id' in items[0]))
  assertEquals(res.meta?.has_more, false)
  assertEquals(callsOn(fake, 'lead_groups').length, 1)
  assertEquals(callsOn(fake, 'lead_group_members').length, 0)
  assertStringIncludes(String(callsOn(fake, 'lead_groups')[0].ops.find((o) => o.op === 'select')?.args[0]), 'lead_group_members(count)')
  assertIsolated(fake)
})

Deno.test('GET /groups: pagina por keyset (limit+1 -> next_cursor) e aplica o cursor recebido', async () => {
  const rows = [
    groupRow({ id: leadId(1), created_at: '2026-10-03T00:00:00+00:00' }),
    groupRow({ id: leadId(2), created_at: '2026-10-02T00:00:00+00:00' }),
    groupRow({ id: leadId(3), created_at: '2026-10-01T00:00:00+00:00' }),
  ]
  const first = run('GET', '/groups', { query: 'limit=2', script: { tables: { lead_groups: [{ data: rows }] } } })
  const res = await first.def.handler(first.ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  assertEquals(decodeCursor(String(res.meta?.next_cursor)), { createdAt: '2026-10-02T00:00:00+00:00', id: leadId(2) })

  const cursor = encodeCursor('2026-10-02T00:00:00+00:00', leadId(2))
  const next = run('GET', '/groups', { query: `limit=2&cursor=${cursor}`, script: { tables: { lead_groups: [{ data: [] }] } } })
  await next.def.handler(next.ctx)
  const orOp = callsOn(next.fake, 'lead_groups')[0].ops.find((o) => o.op === 'or')
  assertStringIncludes(String(orOp?.args[0]), 'created_at.lt.2026-10-02T00:00:00+00:00')
})

Deno.test('GET /groups: busca q usa ilike só em name, com curingas escapados', async () => {
  const { def, ctx, fake } = run('GET', '/groups', { query: 'q=50%25_off', script: { tables: { lead_groups: [{ data: [] }] } } })
  await def.handler(ctx)
  const ilike = callsOn(fake, 'lead_groups')[0].ops.find((o) => o.op === 'ilike')
  assertEquals(ilike?.args, ['name', '%50\\%\\_off%'])
  assert(!callsOn(fake, 'lead_groups')[0].ops.some((o) => o.op === 'or'), 'texto do cliente nunca vai para .or()')
})

Deno.test('GET /groups: parâmetros inválidos -> 400', async () => {
  for (const query of ['limit=0', 'limit=999', 'cursor=lixo', `q=${'x'.repeat(101)}`]) {
    const { def, ctx } = run('GET', '/groups', { query })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
  }
})

// ─── GET /groups/:id ─────────────────────────────────────────────────────────

Deno.test('GET /groups/:id: devolve o grupo com member_count', async () => {
  const { def, ctx, fake } = run('GET', '/groups/:id', {
    params: { id: GROUP_ID },
    script: { tables: { lead_groups: [{ data: groupRow() }] } },
  })
  const res = await def.handler(ctx)
  assertEquals((res.data as Record<string, unknown>).member_count, 3)
  assert(hasFilter(callsOn(fake, 'lead_groups')[0], 'eq', 'id', GROUP_ID))
  assertIsolated(fake)
})

Deno.test('GET /groups/:id: grupo de outra org/inexistente -> 404; id malformado -> 400', async () => {
  const missing = run('GET', '/groups/:id', { params: { id: GROUP_ID }, script: { tables: { lead_groups: [{ data: null }] } } })
  await expectApiError(missing.def.handler(missing.ctx), 404, 'not_found')
  const bad = run('GET', '/groups/:id', { params: { id: 'nao-e-uuid' } })
  await expectApiError(bad.def.handler(bad.ctx), 400, 'invalid_request')
  assertEquals(bad.fake.calls.length, 0)
})

// ─── POST /groups ────────────────────────────────────────────────────────────

Deno.test('POST /groups: cria com org do token, defaults do banco e auditoria', async () => {
  const { def, ctx, fake, audits } = run('POST', '/groups', {
    body: { name: '  Restaurantes SP ' },
    script: { tables: { lead_groups: [{ data: groupRow({ name: 'Restaurantes SP', lead_group_members: undefined }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
  assertEquals((res.data as Record<string, unknown>).member_count, 0)
  const insert = callsOn(fake, 'lead_groups')[0].ops.find((o) => o.op === 'insert')
  assertEquals(insert?.args[0], { org_id: TEST_ORG, name: 'Restaurantes SP', description: null })
  assertEquals(audits, [{ action: 'group_created', entityName: 'Restaurantes SP', metadata: { group_id: GROUP_ID } }])
  assertIsolated(fake)
})

Deno.test('POST /groups: envia cor, ícone e descrição quando informados (descrição vazia vira null)', async () => {
  const withAll = run('POST', '/groups', {
    body: { name: 'VIP', description: 'Top 10', color: '#f43f5e', icon: 'Crown' },
    script: { tables: { lead_groups: [{ data: groupRow() }] } },
  })
  await withAll.def.handler(withAll.ctx)
  assertEquals(callsOn(withAll.fake, 'lead_groups')[0].ops.find((o) => o.op === 'insert')?.args[0], {
    org_id: TEST_ORG, name: 'VIP', description: 'Top 10', color: '#f43f5e', icon: 'Crown',
  })

  const emptyDesc = run('POST', '/groups', {
    body: { name: 'VIP', description: '' },
    script: { tables: { lead_groups: [{ data: groupRow() }] } },
  })
  await emptyDesc.def.handler(emptyDesc.ctx)
  const payload = callsOn(emptyDesc.fake, 'lead_groups')[0].ops.find((o) => o.op === 'insert')?.args[0] as Record<string, unknown>
  assertEquals(payload.description, null)
})

Deno.test('POST /groups: validação estrita -> 400 (campo desconhecido, nome, cor, ícone, descrição)', async () => {
  const invalidBodies: Array<Record<string, unknown>> = [
    { name: 'VIP', org_id: '99999999-9999-4999-8999-999999999999' },
    { name: 'VIP', created_by: TEST_ORG },
    {},
    { name: 'A' },
    { name: 'x'.repeat(51) },
    { name: 'VIP', color: 'vermelho' },
    { name: 'VIP', color: '#fff' },
    { name: 'VIP', icon: 'Banana' },
    { name: 'VIP', description: 'd'.repeat(201) },
  ]
  for (const body of invalidBodies) {
    const { def, ctx, fake } = run('POST', '/groups', { body })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(fake.calls.length, 0, `não pode tocar o banco com corpo inválido: ${JSON.stringify(body)}`)
  }
})

Deno.test('POST /groups: nome duplicado (23505) -> 409 com a mensagem da UI', async () => {
  const { def, ctx, audits } = run('POST', '/groups', {
    body: { name: 'VIP' },
    script: { tables: { lead_groups: [{ error: { code: '23505', message: 'duplicate key value violates unique constraint "lead_groups_org_lower_name_key"' } }] } },
  })
  const err = await expectApiError(def.handler(ctx), 409, 'conflict')
  assertEquals(err.message, 'Já existe um grupo com esse nome.')
  assertEquals(audits.length, 0)
})

// ─── PATCH /groups/:id ───────────────────────────────────────────────────────

Deno.test('PATCH /groups/:id: altera só o que veio e devolve o grupo atualizado', async () => {
  const { def, ctx, fake, audits } = run('PATCH', '/groups/:id', {
    params: { id: GROUP_ID },
    body: { name: 'Novo nome', color: '#10b981' },
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID } }, { data: groupRow({ name: 'Novo nome', color: '#10b981' }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals((res.data as Record<string, unknown>).name, 'Novo nome')
  const [update, reread] = callsOn(fake, 'lead_groups')
  assertEquals(update.ops.find((o) => o.op === 'update')?.args[0], { name: 'Novo nome', color: '#10b981' })
  assert(hasFilter(update, 'eq', 'org_id', TEST_ORG) && hasFilter(update, 'eq', 'id', GROUP_ID))
  assert(hasFilter(reread, 'eq', 'org_id', TEST_ORG))
  assertEquals(audits, [{ action: 'group_updated', entityName: 'Novo nome', metadata: { group_id: GROUP_ID, changed: ['name', 'color'] } }])
  assertIsolated(fake)
})

Deno.test('PATCH /groups/:id: description null/vazia limpa a descrição', async () => {
  for (const description of [null, '']) {
    const { def, ctx, fake } = run('PATCH', '/groups/:id', {
      params: { id: GROUP_ID },
      body: { description },
      script: { tables: { lead_groups: [{ data: { id: GROUP_ID } }, { data: groupRow() }] } },
    })
    await def.handler(ctx)
    assertEquals(callsOn(fake, 'lead_groups')[0].ops.find((o) => o.op === 'update')?.args[0], { description: null })
  }
})

Deno.test('PATCH /groups/:id: corpo vazio/campo desconhecido -> 400; outra org -> 404; nome repetido -> 409', async () => {
  for (const body of [{}, { org_id: TEST_ORG }, { member_count: 1 }, { name: 'A' }]) {
    const { def, ctx, fake } = run('PATCH', '/groups/:id', { params: { id: GROUP_ID }, body })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(fake.calls.length, 0)
  }
  const other = run('PATCH', '/groups/:id', {
    params: { id: GROUP_ID }, body: { name: 'Outro' }, script: { tables: { lead_groups: [{ data: null }] } },
  })
  await expectApiError(other.def.handler(other.ctx), 404, 'not_found')
  assertEquals(other.audits.length, 0)

  const dup = run('PATCH', '/groups/:id', {
    params: { id: GROUP_ID }, body: { name: 'Outro' }, script: { tables: { lead_groups: [{ error: { code: '23505', message: 'dup' } }] } },
  })
  await expectApiError(dup.def.handler(dup.ctx), 409, 'conflict')
})

// ─── DELETE /groups/:id ──────────────────────────────────────────────────────

function deleteScript(role: string, extra: FakeSbScript['tables'] = {}): FakeSbScript {
  return {
    tables: {
      profiles: [{ data: { role } }],
      lead_groups: [{ data: groupRow() }, { data: [{ id: GROUP_ID }] }],
      campaign_schedules: [{ data: [] }],
      ...extra,
    },
  }
}

Deno.test('DELETE /groups/:id: owner/admin exclui, informa vínculos desfeitos e audita', async () => {
  for (const role of ['owner', 'admin']) {
    const { def, ctx, fake, audits } = run('DELETE', '/groups/:id', { params: { id: GROUP_ID }, script: deleteScript(role) })
    const res = await def.handler(ctx)
    assertEquals(res.data, { id: GROUP_ID, deleted: true, members_unlinked: 3 })
    const del = callsOn(fake, 'lead_groups')[1]
    assert(del.ops.some((o) => o.op === 'delete'))
    assert(hasFilter(del, 'eq', 'org_id', TEST_ORG) && hasFilter(del, 'eq', 'id', GROUP_ID))
    assertEquals(audits, [{ action: 'group_deleted', entityName: 'Clientes VIP', metadata: { group_id: GROUP_ID, members_unlinked: 3 } }])
    assertIsolated(fake)
  }
})

Deno.test('DELETE /groups/:id: membro comum -> 403 e nada é apagado (paridade com a policy RESTRICTIVE)', async () => {
  const { def, ctx, fake, audits } = run('DELETE', '/groups/:id', { params: { id: GROUP_ID }, script: deleteScript('member') })
  await expectApiError(def.handler(ctx), 403, 'forbidden')
  assertEquals(callsOn(fake, 'lead_groups').length, 0)
  assertEquals(audits.length, 0)
  assert(hasFilter(callsOn(fake, 'profiles')[0], 'eq', 'org_id', TEST_ORG))
})

Deno.test('DELETE /groups/:id: dono do token sem perfil na org -> 403', async () => {
  const { def, ctx } = run('DELETE', '/groups/:id', {
    params: { id: GROUP_ID }, script: { tables: { profiles: [{ data: null }] } },
  })
  await expectApiError(def.handler(ctx), 403, 'forbidden')
})

Deno.test('DELETE /groups/:id: grupo de outra org/inexistente -> 404', async () => {
  const { def, ctx, audits } = run('DELETE', '/groups/:id', {
    params: { id: GROUP_ID }, script: deleteScript('owner', { lead_groups: [{ data: null }] }),
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
  assertEquals(audits.length, 0)
})

Deno.test('DELETE /groups/:id: grupo usado por campanha recorrente -> 409 (e não tenta apagar)', async () => {
  const { def, ctx, fake } = run('DELETE', '/groups/:id', {
    params: { id: GROUP_ID }, script: deleteScript('owner', { campaign_schedules: [{ data: [{ id: leadId(7) }] }] }),
  })
  const err = await expectApiError(def.handler(ctx), 409, 'conflict')
  assertEquals((err.details as Record<string, unknown>).reason, 'used_by_campaign_schedule')
  assertEquals(callsOn(fake, 'lead_groups').length, 1, 'só a leitura; nenhum DELETE')
  const sched = callsOn(fake, 'campaign_schedules')[0]
  assert(hasFilter(sched, 'eq', 'org_id', TEST_ORG) && hasFilter(sched, 'eq', 'audience_lead_group_id', GROUP_ID))
})

Deno.test('DELETE /groups/:id: recorrência criada no meio do caminho (23514 no DELETE) -> mesmo 409', async () => {
  const { def, ctx, audits } = run('DELETE', '/groups/:id', {
    params: { id: GROUP_ID },
    script: deleteScript('owner', {
      lead_groups: [{ data: groupRow() }, { error: { code: '23514', message: 'violates check constraint "campaign_schedules_audience_shape"' } }],
    }),
  })
  const err = await expectApiError(def.handler(ctx), 409, 'conflict')
  assert(!err.message.includes('campaign_schedules'), 'nome de tabela/constraint não vaza')
  assertEquals(audits.length, 0)
})

Deno.test('DELETE /groups/:id: o DELETE não afeta nenhuma linha (corrida) -> 404', async () => {
  const { def, ctx } = run('DELETE', '/groups/:id', {
    params: { id: GROUP_ID },
    script: deleteScript('owner', { lead_groups: [{ data: groupRow() }, { data: [] }] }),
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
})

// ─── GET /groups/:id/members ─────────────────────────────────────────────────

function memberRow(n: number, addedAt = ADDED_AT) {
  return { id: leadId(100 + n), lead_id: leadId(n), added_at: addedAt, leads: { id: leadId(n), name: `Lead ${n}` } }
}

Deno.test('GET /groups/:id/members: dono do token SEM can_export_leads -> 403 forbidden e NENHUMA consulta', async () => {
  const { def, ctx, fake } = run('GET', '/groups/:id/members', { params: { id: GROUP_ID }, canExportLeads: false })
  const error = await expectApiError(def.handler(ctx), 403, 'forbidden')
  assertEquals((error.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(fake.calls.length, 0)
})

Deno.test('GET /groups/:id/members: devolve leads (LEAD_SELECT) filtrando vínculo e lead pela org', async () => {
  const { def, ctx, fake } = run('GET', '/groups/:id/members', {
    params: { id: GROUP_ID },
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }], lead_group_members: [{ data: [memberRow(1), memberRow(2)] }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.data, [
    { lead_id: leadId(1), added_at: ADDED_AT, lead: { id: leadId(1), name: 'Lead 1' } },
    { lead_id: leadId(2), added_at: ADDED_AT, lead: { id: leadId(2), name: 'Lead 2' } },
  ])
  const members = callsOn(fake, 'lead_group_members')[0]
  assert(hasFilter(members, 'eq', 'org_id', TEST_ORG) && hasFilter(members, 'eq', 'group_id', GROUP_ID))
  assert(hasFilter(members, 'eq', 'leads.org_id', TEST_ORG))
  // LGPD (QA 2026-10-03): lead anonimizado não aparece como membro (GET /leads já o esconde)
  assert(hasFilter(members, 'is', 'leads.lgpd_erased_at', null))
  const select = String(members.ops.find((o) => o.op === 'select')?.args[0])
  assertStringIncludes(select, 'leads!inner(id,name,email')
  assert(!select.includes('ai_notes') && !select.includes('consent_ip'), 'colunas internas ficam de fora')
  assertIsolated(fake)
})

Deno.test('GET /groups/:id/members: keyset por added_at+id (cursor de ida e de volta)', async () => {
  const rows = [memberRow(1, '2026-10-03T00:00:00+00:00'), memberRow(2, '2026-10-02T00:00:00+00:00'), memberRow(3, '2026-10-01T00:00:00+00:00')]
  const first = run('GET', '/groups/:id/members', {
    params: { id: GROUP_ID }, query: 'limit=2',
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }], lead_group_members: [{ data: rows }] } },
  })
  const res = await first.def.handler(first.ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(decodeCursor(String(res.meta?.next_cursor)), { createdAt: '2026-10-02T00:00:00+00:00', id: leadId(102) })

  const next = run('GET', '/groups/:id/members', {
    params: { id: GROUP_ID }, query: `cursor=${res.meta?.next_cursor}`,
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }], lead_group_members: [{ data: [] }] } },
  })
  const last = await next.def.handler(next.ctx)
  assertEquals(last.meta?.has_more, false)
  const orOp = callsOn(next.fake, 'lead_group_members')[0].ops.find((o) => o.op === 'or')
  assertEquals(orOp?.args[0], `added_at.lt.2026-10-02T00:00:00+00:00,and(added_at.eq.2026-10-02T00:00:00+00:00,id.lt.${leadId(102)})`)
})

Deno.test('GET /groups/:id/members: grupo de outra org -> 404 sem consultar membros; cursor inválido -> 400', async () => {
  const other = run('GET', '/groups/:id/members', {
    params: { id: GROUP_ID }, script: { tables: { lead_groups: [{ data: null }] } },
  })
  await expectApiError(other.def.handler(other.ctx), 404, 'not_found')
  assertEquals(callsOn(other.fake, 'lead_group_members').length, 0)

  const bad = run('GET', '/groups/:id/members', { params: { id: GROUP_ID }, query: 'cursor=)(,lixo' })
  await expectApiError(bad.def.handler(bad.ctx), 400, 'invalid_request')
  assertEquals(bad.fake.calls.length, 0)
})

// ─── POST /groups/:id/members ────────────────────────────────────────────────

function addScript(opts: {
  leads: Array<{ id: string; radar_status?: string | null }>
  inserted: string[]
}): FakeSbScript {
  return {
    tables: {
      lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }],
      leads: [{ data: opts.leads.map((l) => ({ id: l.id, radar_status: l.radar_status ?? null })) }],
      lead_group_members: [{ data: opts.inserted.map((lead_id) => ({ lead_id })) }],
    },
  }
}

Deno.test('POST /groups/:id/members: insere só leads da org, dispara lead_in_group só p/ os NOVOS (RPC assíncrona) e audita', async () => {
  const ids = [leadId(1), leadId(2), leadId(3)]
  const { def, ctx, fake, audits } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID },
    body: { lead_ids: ids },
    script: addScript({ leads: ids.map((id) => ({ id })), inserted: [leadId(1), leadId(3)] }),
  })
  const { result, events } = await withCapturedEvents(() => def.handler(ctx))

  assertEquals(result.data, {
    group_id: GROUP_ID, requested: 3, added: 2, already_in_group: 1, added_lead_ids: [leadId(1), leadId(3)],
  })
  // validação de posse: consulta de leads filtrada pela org
  const leadsCall = callsOn(fake, 'leads')[0]
  assert(hasFilter(leadsCall, 'eq', 'org_id', TEST_ORG))
  assertEquals(leadsCall.ops.find((o) => o.op === 'in')?.args, ['id', ids])
  // upsert como a UI: org do token, onConflict + ignoreDuplicates
  const upsert = callsOn(fake, 'lead_group_members')[0].ops.find((o) => o.op === 'upsert')
  assertEquals(upsert?.args[0], ids.map((lead_id) => ({ group_id: GROUP_ID, lead_id, org_id: TEST_ORG })))
  assertEquals(upsert?.args[1], { onConflict: 'group_id,lead_id', ignoreDuplicates: true })
  // evento de automação (R4): UMA chamada de RPC assíncrona (net.http_post no banco, como o
  // trigger da UI) com os vínculos NOVOS e a org do token -- nenhuma chamada síncrona ao
  // trigger-processor (200 delas estourariam os 60 s do runtime e o retry perderia as automações)
  assertEquals(events, [])
  assertEquals(fake.rpcCalls, [{
    name: 'api_fire_lead_in_group',
    args: { p_org_id: TEST_ORG, p_group_id: GROUP_ID, p_lead_ids: [leadId(1), leadId(3)] },
  }])
  assertEquals(audits, [{
    action: 'group_member_added',
    entityName: 'VIP',
    metadata: { group_id: GROUP_ID, added_count: 2, lead_ids: [leadId(1), leadId(3)] },
  }])
  assertIsolated(fake)
})

Deno.test('POST /groups/:id/members: todos já estavam no grupo -> 0 eventos (nem a RPC) e nenhuma auditoria', async () => {
  const { def, ctx, audits, fake } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: [leadId(1)] },
    script: addScript({ leads: [{ id: leadId(1) }], inserted: [] }),
  })
  const { result, events } = await withCapturedEvents(() => def.handler(ctx))
  assertEquals((result.data as Record<string, unknown>).added, 0)
  assertEquals((result.data as Record<string, unknown>).already_in_group, 1)
  assertEquals(events.length, 0)
  assertEquals(fake.rpcCalls, [])
  assertEquals(audits.length, 0)
})

Deno.test('POST /groups/:id/members: lead de outra org/inexistente -> 404 com os ids em details e NADA é inserido', async () => {
  const { def, ctx, fake } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: [leadId(1), leadId(2)] },
    script: addScript({ leads: [{ id: leadId(1) }], inserted: [leadId(1)] }),
  })
  const { events } = await withCapturedEvents(async () => {
    const err = await expectApiError(def.handler(ctx), 404, 'not_found')
    assertEquals(err.details, { lead_ids: [leadId(2)] })
  })
  assertEquals(callsOn(fake, 'lead_group_members').length, 0)
  assertEquals(events.length, 0)
})

Deno.test('POST /groups/:id/members: a checagem de existência ignora lead anonimizado por LGPD (vira 404, como GET /leads/:id)', async () => {
  // o filtro vai NA CONSULTA: um lead com lgpd_erased_at não volta nas linhas, então cai no 404 tudo-ou-nada
  const { def, ctx, fake } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: [leadId(1)] },
    script: addScript({ leads: [], inserted: [] }),
  })
  await withCapturedEvents(async () => {
    const err = await expectApiError(def.handler(ctx), 404, 'not_found')
    assertEquals(err.details, { lead_ids: [leadId(1)] })
  })
  const check = callsOn(fake, 'leads')[0]
  assert(hasFilter(check, 'is', 'lgpd_erased_at', null))
  assertEquals(callsOn(fake, 'lead_group_members').length, 0)
})

Deno.test('POST /groups/:id/members: oportunidade do Radar não aceita -> 422 e NADA é inserido', async () => {
  for (const radar of ['pendente', 'arquivado']) {
    const { def, ctx, fake, audits } = run('POST', '/groups/:id/members', {
      params: { id: GROUP_ID }, body: { lead_ids: [leadId(1), leadId(2)] },
      script: addScript({ leads: [{ id: leadId(1) }, { id: leadId(2), radar_status: radar }], inserted: [] }),
    })
    const err = await expectApiError(def.handler(ctx), 422, 'unprocessable')
    assertEquals(err.details, { lead_ids: [leadId(2)], reason: 'radar_opportunity_not_accepted' })
    assertEquals(callsOn(fake, 'lead_group_members').length, 0)
    assertEquals(audits.length, 0)
  }
  // radar aceito entra normalmente
  const ok = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: [leadId(1)] },
    script: addScript({ leads: [{ id: leadId(1), radar_status: 'aceito' }], inserted: [leadId(1)] }),
  })
  const { result } = await withCapturedEvents(() => ok.def.handler(ok.ctx))
  assertEquals((result.data as Record<string, unknown>).added, 1)
})

Deno.test('POST /groups/:id/members: grupo de outra org -> 404 antes de tocar em leads', async () => {
  const { def, ctx, fake } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: [leadId(1)] },
    script: { tables: { lead_groups: [{ data: null }] } },
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
  assertEquals(callsOn(fake, 'leads').length, 0)
  assertEquals(callsOn(fake, 'lead_group_members').length, 0)
})

Deno.test('POST /groups/:id/members: validação -> 400 (vazio, > 200, não-UUID, campo desconhecido, group_id/org_id no corpo)', async () => {
  const tooMany = Array.from({ length: MAX_LEADS_PER_CALL + 1 }, (_, i) => leadId(i + 1))
  const invalidBodies: Array<Record<string, unknown>> = [
    {},
    { lead_ids: [] },
    { lead_ids: tooMany },
    { lead_ids: ['nao-e-uuid'] },
    { lead_ids: 'abc' },
    { lead_ids: [leadId(1)], org_id: TEST_ORG },
    { lead_ids: [leadId(1)], group_id: GROUP_ID },
  ]
  for (const body of invalidBodies) {
    const { def, ctx, fake } = run('POST', '/groups/:id/members', { params: { id: GROUP_ID }, body })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(fake.calls.length, 0)
  }
})

Deno.test('POST /groups/:id/members: normaliza ids (minúsculas, sem repetidos) e aceita o teto de 200 em consultas de até 100 ids', async () => {
  const dup = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID },
    body: { lead_ids: [leadId(1).toUpperCase(), leadId(1)] },
    script: addScript({ leads: [{ id: leadId(1) }], inserted: [leadId(1)] }),
  })
  const { result } = await withCapturedEvents(() => dup.def.handler(dup.ctx))
  assertEquals((result.data as Record<string, unknown>).requested, 1)

  const ids = Array.from({ length: MAX_LEADS_PER_CALL }, (_, i) => leadId(i + 1))
  const big = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: ids },
    script: {
      tables: {
        lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }],
        leads: [{ data: ids.slice(0, 100).map((id) => ({ id, radar_status: null })) }, { data: ids.slice(100).map((id) => ({ id, radar_status: null })) }],
        lead_group_members: [{ data: [] }],
      },
    },
  })
  const out = await withCapturedEvents(() => big.def.handler(big.ctx))
  assertEquals((out.result.data as Record<string, unknown>).requested, MAX_LEADS_PER_CALL)
  const leadCalls = callsOn(big.fake, 'leads')
  assertEquals(leadCalls.map((c) => (c.ops.find((o) => o.op === 'in')?.args[1] as string[]).length), [100, 100])
  assert(leadCalls.every((c) => hasFilter(c, 'eq', 'org_id', TEST_ORG)))
})

Deno.test('POST /groups/:id/members: 200 novos -> UMA chamada de RPC com os 200 (sem 200 fetches síncronos ao trigger-processor)', async () => {
  const ids = Array.from({ length: MAX_LEADS_PER_CALL }, (_, i) => leadId(i + 1))
  const { def, ctx, fake } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: ids },
    script: {
      tables: {
        lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }],
        leads: [{ data: ids.slice(0, 100).map((id) => ({ id })) }, { data: ids.slice(100).map((id) => ({ id })) }],
        lead_group_members: [{ data: ids.map((lead_id) => ({ lead_id })) }],
      },
    },
  })
  const { result, events } = await withCapturedEvents(() => def.handler(ctx))
  assertEquals((result.data as Record<string, unknown>).added, MAX_LEADS_PER_CALL)
  assertEquals(events.length, 0)
  assertEquals(fake.rpcCalls.length, 1)
  assertEquals(fake.rpcCalls[0].name, 'api_fire_lead_in_group')
  assertEquals((fake.rpcCalls[0].args.p_lead_ids as string[]).length, MAX_LEADS_PER_CALL)
})

Deno.test('POST /groups/:id/members: falha da RPC de eventos NÃO derruba a resposta (os vínculos já foram gravados) e é logada', async () => {
  const ids = [leadId(1)]
  const { def, ctx, audits } = run('POST', '/groups/:id/members', {
    params: { id: GROUP_ID }, body: { lead_ids: ids },
    script: {
      ...addScript({ leads: [{ id: leadId(1) }], inserted: [leadId(1)] }),
      rpc: { api_fire_lead_in_group: { error: { message: 'pg_net indisponível' } } },
    },
  })
  const warned: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => warned.push(args.map(String).join(' '))
  try {
    const { result } = await withCapturedEvents(() => def.handler(ctx))
    assertEquals((result.data as Record<string, unknown>).added, 1)
  } finally {
    console.warn = originalWarn
  }
  assertEquals(audits.length, 1)
  assert(warned.some((line) => line.includes('lead_in_group') && line.includes('pg_net indisponível')))
})

// ─── DELETE /groups/:id/members/:lead_id ─────────────────────────────────────

Deno.test('DELETE /groups/:id/members/:lead_id: remove o vínculo (escopado por org/grupo/lead) e audita', async () => {
  const { def, ctx, fake, audits } = run('DELETE', '/groups/:id/members/:lead_id', {
    params: { id: GROUP_ID, lead_id: leadId(1) },
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }], lead_group_members: [{ data: [{ id: MEMBER_ID }] }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.data, { id: leadId(1), deleted: true, group_id: GROUP_ID })
  const del = callsOn(fake, 'lead_group_members')[0]
  assert(del.ops.some((o) => o.op === 'delete'))
  assert(hasFilter(del, 'eq', 'org_id', TEST_ORG) && hasFilter(del, 'eq', 'group_id', GROUP_ID) && hasFilter(del, 'eq', 'lead_id', leadId(1)))
  assertEquals(audits, [{ action: 'group_member_removed', entityName: 'VIP', metadata: { group_id: GROUP_ID, lead_id: leadId(1) } }])
  assertIsolated(fake)
})

Deno.test('DELETE /groups/:id/members/:lead_id: lead fora do grupo -> 404; grupo de outra org -> 404; ids malformados -> 400', async () => {
  const notMember = run('DELETE', '/groups/:id/members/:lead_id', {
    params: { id: GROUP_ID, lead_id: leadId(1) },
    script: { tables: { lead_groups: [{ data: { id: GROUP_ID, name: 'VIP' } }], lead_group_members: [{ data: [] }] } },
  })
  await expectApiError(notMember.def.handler(notMember.ctx), 404, 'not_found')
  assertEquals(notMember.audits.length, 0)

  const otherOrg = run('DELETE', '/groups/:id/members/:lead_id', {
    params: { id: GROUP_ID, lead_id: leadId(1) }, script: { tables: { lead_groups: [{ data: null }] } },
  })
  await expectApiError(otherOrg.def.handler(otherOrg.ctx), 404, 'not_found')
  assertEquals(callsOn(otherOrg.fake, 'lead_group_members').length, 0)

  for (const params of [{ id: 'x', lead_id: leadId(1) }, { id: GROUP_ID, lead_id: 'x' }]) {
    const bad = run('DELETE', '/groups/:id/members/:lead_id', { params })
    await expectApiError(bad.def.handler(bad.ctx), 400, 'invalid_request')
    assertEquals(bad.fake.calls.length, 0)
  }
})
