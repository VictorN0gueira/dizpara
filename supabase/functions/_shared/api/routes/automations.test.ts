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
  withDns,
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

Deno.test('rotas: 2x GET automations:read + POST/PATCH/DELETE automations:write, e o roteador compila', () => {
  assertEquals(compileRoutes(automationRoutes).length, automationRoutes.length)
  const table = automationRoutes.map((r) => `${r.method} ${r.path} | ${r.scope} | ${r.rateClass} | ${r.idempotency}`)
  assertEquals(table, [
    'GET /automations | automations:read | read | none',
    'GET /automations/:id | automations:read | read | none',
    'POST /automations | automations:write | write | optional',
    'PATCH /automations/:id | automations:write | write | none',
    'DELETE /automations/:id | automations:write | write | none',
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

// ─── POST /automations ───────────────────────────────────────────────────────
//
// Foco: o gate de plano do `ai_qualify_lead` (§5 dos findings -- só `plan='basico'`
// é bloqueado, e só quando `enabled=true` com essa ação presente; 'inicial'/Starter
// NUNCA é bloqueado, ao contrário do que a prosa do próprio plano sugere), os 2
// triggers de limite de plano já mapeados genericamente por `mapRpcError` (Ruling
// R11), a whitelist de mass-assignment de nível superior (Ruling R12) e o
// dual-write de action_type/action_payload a partir de actions[0] (Ruling R2).

/** Corpo mínimo válido de criação -- mesclável via overrides nos testes abaixo. */
function createBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Marca lead como VIP',
    event_type: 'lead_created',
    actions: [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }],
    ...overrides,
  }
}

function aiQualifyBody(overrides: Record<string, unknown> = {}) {
  return createBody({
    event_type: 'message_received',
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
    ...overrides,
  })
}

/** Linha existente com ai_qualify_lead já presente -- usado pelos testes de PATCH do gate de plano. */
function aiQualifyAutomationRow(overrides: Record<string, unknown> = {}) {
  return automationRow({
    event_type: 'message_received',
    action_type: 'ai_qualify_lead',
    action_payload: {},
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
    ...overrides,
  })
}

Deno.test('POST /automations: cria com org/created_by do token, dual-write actions[0] e auditoria', async () => {
  const { def, ctx, fake, audits } = run('POST', '/automations', {
    body: createBody({ name: '  Marca lead como VIP  ' }),
    script: { tables: { triggers: [{ data: automationRow({ name: 'Marca lead como VIP', action_type: 'add_tag', action_payload: { tag: 'vip' } }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)

  const insert = callsOn(fake, 'triggers')[0].ops.find((o) => o.op === 'insert')
  assertEquals(insert?.args[0], {
    org_id: TEST_ORG,
    created_by: ctx.userId,
    name: 'Marca lead como VIP',
    event_type: 'lead_created',
    conditions: {},
    action_type: 'add_tag',
    action_payload: { tag: 'vip' },
    actions: [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }],
    enabled: true,
  })
  assertEquals(audits, [{
    action: 'automation_created',
    entityName: 'Marca lead como VIP',
    metadata: { automation_id: AUTOMATION_ID, event_type: 'lead_created' },
  }])
  assertIsolated(fake)
})

Deno.test('POST /automations: enabled explícito (true/false) é respeitado no insert', async () => {
  const disabled = run('POST', '/automations', {
    body: createBody({ enabled: false }),
    script: { tables: { triggers: [{ data: automationRow({ enabled: false }) }] } },
  })
  await disabled.def.handler(disabled.ctx)
  const insert = callsOn(disabled.fake, 'triggers')[0].ops.find((o) => o.op === 'insert')?.args[0] as Record<string, unknown>
  assertEquals(insert.enabled, false)
})

// ─── ai_qualify_lead: gate de plano (findings §5 / Ruling R3) ───────────────

Deno.test("POST /automations: plano 'basico' + enabled (padrão true) + ai_qualify_lead -> 402, zero chamadas ao banco", async () => {
  const { def, ctx, fake } = run('POST', '/automations', { plan: 'basico', body: aiQualifyBody() })
  const err = await expectApiError(def.handler(ctx), 402, 'plan_limit_reached')
  assert(/[Qq]ualifica.*[Ii][Aa]/.test(err.message), `mensagem deveria citar qualificação por IA: ${err.message}`)
  assertEquals(fake.calls.length, 0)
})

Deno.test("POST /automations: plano 'inicial' (Starter) + ai_qualify_lead + enabled -> 201 (NUNCA bloqueado -- é o oposto do que a prosa do plano sugere)", async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    plan: 'inicial',
    body: aiQualifyBody(),
    script: { tables: { triggers: [{ data: automationRow({ event_type: 'message_received', action_type: 'ai_qualify_lead', action_payload: {} }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
  assert(fake.calls.length > 0)
})

Deno.test("POST /automations: plano 'basico' + enabled:false + ai_qualify_lead -> 201 (automação desabilitada nunca é bloqueada, em qualquer plano)", async () => {
  const { def, ctx } = run('POST', '/automations', {
    plan: 'basico',
    body: aiQualifyBody({ enabled: false }),
    script: { tables: { triggers: [{ data: automationRow({ event_type: 'message_received', enabled: false, action_type: 'ai_qualify_lead', action_payload: {} }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
})

Deno.test("POST /automations: plano 'basico' + ações SEM ai_qualify_lead -> 201 (gate só olha pra essa ação específica)", async () => {
  const { def, ctx } = run('POST', '/automations', {
    plan: 'basico',
    body: createBody(),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
})

Deno.test("POST /automations: planos 'pro'/'business' + ai_qualify_lead + enabled -> 201", async () => {
  for (const plan of ['pro', 'business']) {
    const { def, ctx } = run('POST', '/automations', {
      plan,
      body: aiQualifyBody(),
      script: { tables: { triggers: [{ data: automationRow({ event_type: 'message_received', action_type: 'ai_qualify_lead', action_payload: {} }) }] } },
    })
    const res = await def.handler(ctx)
    assertEquals(res.status, 201, `plano ${plan} não deveria ser bloqueado`)
  }
})

Deno.test('POST /automations: ai_qualify_lead com event_type diferente de message_received -> 400 da validação (ANTES do gate de plano), zero chamadas ao banco', async () => {
  // onlyEvents restringe ai_qualify_lead a message_received (findings §4) -- esse 400
  // de isActionAllowedForEvent precisa vencer mesmo numa org 'basico', porque nem dá
  // pra montar um ai_qualify_lead válido em lead_created pra sequer chegar no gate.
  const { def, ctx, fake } = run('POST', '/automations', {
    plan: 'basico',
    body: createBody({ event_type: 'lead_created', actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }] }),
  })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(fake.calls.length, 0)
})

// ─── triggers de limite de plano no INSERT (Ruling R11, já mapeados por mapRpcError) ──

Deno.test('POST /automations: trigger enforce_triggers_limit (HINT plan_limit_exceeded:triggers) -> 402 com details.limit', async () => {
  const { def, ctx, audits } = run('POST', '/automations', {
    body: createBody(),
    script: {
      tables: {
        triggers: [{
          error: { code: '23514', message: 'Limite de 5 gatilho(s) atingido para o plano inicial', hint: 'plan_limit_exceeded:triggers' },
        }],
      },
    },
  })
  const err = await expectApiError(def.handler(ctx), 402, 'plan_limit_reached')
  assertEquals(err.details, { limit: 'triggers' })
  assertEquals(audits.length, 0)
})

Deno.test('POST /automations: trigger enforce_official_automations_limit (HINT plan_limit_exceeded:official_automations) -> 402 com details.limit', async () => {
  const { def, ctx, audits } = run('POST', '/automations', {
    body: createBody(),
    script: {
      tables: {
        triggers: [{
          error: { code: '23514', message: 'Limite de automações com WhatsApp oficial atingido', hint: 'plan_limit_exceeded:official_automations' },
        }],
      },
    },
  })
  const err = await expectApiError(def.handler(ctx), 402, 'plan_limit_reached')
  assertEquals(err.details, { limit: 'official_automations' })
  assertEquals(audits.length, 0)
})

// ─── whitelist estrita de nível superior (Ruling R12) ───────────────────────

Deno.test('POST /automations: campo interno como chave de nível superior -> 400, zero chamadas ao banco (mass-assignment)', async () => {
  const forbiddenKeys = [
    'org_id', 'created_by', 'is_system', 'is_seed_default', 'paused_by_admin',
    'run_count', 'last_run_at', 'scheduled_claimed_at', 'action_type', 'action_payload', 'id',
  ]
  for (const key of forbiddenKeys) {
    const body = createBody({ [key]: 'x' })
    const { def, ctx, fake } = run('POST', '/automations', { body })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(fake.calls.length, 0, `não pode tocar o banco com corpo inválido: ${key}`)
  }
})

// ─── validação estrita delegada / campos obrigatórios ───────────────────────

Deno.test('POST /automations: validação estrita -> 400, zero chamadas ao banco (name, event_type, actions, conditions)', async () => {
  const invalidBodies: Array<Record<string, unknown>> = [
    {},
    createBody({ name: undefined }),
    createBody({ name: '' }),
    createBody({ name: '   ' }),
    createBody({ name: 'x'.repeat(201) }),
    createBody({ event_type: undefined }),
    createBody({ event_type: 'evento_inexistente' }),
    createBody({ actions: undefined }),
    createBody({ actions: [] }),
    createBody({ actions: 'não-é-array' }),
    createBody({ enabled: 'sim' }),
    // skip_bulk_import é STRING 'true'|'false', nunca boolean (findings §3) --
    // delegado a validateTriggerCondition, uma amostra basta (Task 2 já tem a matriz).
    createBody({ event_type: 'lead_created', conditions: { skip_bulk_import: true } }),
  ]
  for (const body of invalidBodies) {
    const { def, ctx, fake } = run('POST', '/automations', { body })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(fake.calls.length, 0, `não pode tocar o banco com corpo inválido: ${JSON.stringify(body)}`)
  }
})

// ─── PATCH /automations/:id ───────────────────────────────────────────────────
//
// Foco: semântica de atualização PARCIAL (só os campos enviados são tocados), o
// acoplamento de Ruling R13 (mudar event_type exige reenviar conditions E actions
// no mesmo corpo), o bloqueio incondicional de is_system (findings §6/Ruling R4 --
// carregado ANTES até de ler o corpo, sem carve-out pra nenhuma forma de corpo), o
// gate de ai_qualify_lead reavaliado sobre o estado RESOLVIDO (corpo mesclado com a
// linha existente, findings §5 -- nunca o corpo cru isolado) e o único trigger de
// limite de plano alcançável por UPDATE (enforce_official_automations_limit --
// enforce_triggers_limit é BEFORE INSERT only, Ruling R11, nunca dispara num PATCH).

/** Args da chamada `.update(...)` feita em `triggers` (a 2ª chamada, depois do findAutomation). */
function updateCallArgs(fake: FakeSb): Record<string, unknown> {
  const updateCall = callsOn(fake, 'triggers').find((c) => c.ops.some((o) => o.op === 'update'))
  if (!updateCall) throw new Error('nenhuma chamada de update em triggers foi feita')
  return updateCall.ops.find((o) => o.op === 'update')!.args[0] as Record<string, unknown>
}

Deno.test('PATCH /automations/:id: id malformado -> 400, zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', { params: { id: 'nao-e-uuid' }, body: { name: 'x' } })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(fake.calls.length, 0)
})

Deno.test('PATCH /automations/:id: automação de outra org/inexistente -> 404', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: 'Novo nome' },
    script: { tables: { triggers: [{ data: null }] } },
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
  assert(hasFilter(callsOn(fake, 'triggers')[0], 'eq', 'org_id', TEST_ORG))
})

// ─── is_system: bloqueio incondicional (findings §6 / Ruling R4) ───────────────

Deno.test('PATCH /automations/:id: is_system=true -> 403 pra QUALQUER forma de corpo, sem carve-out pro enabled isolado', async () => {
  const bodies: Array<Record<string, unknown>> = [
    { enabled: false },
    { name: 'Tentando renomear', event_type: 'tag_added', conditions: {}, actions: [{ action_type: 'add_tag', action_payload: { tag: 'x' } }] },
    {},
  ]
  for (const body of bodies) {
    const { def, ctx, fake } = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body,
      script: { tables: { triggers: [{ data: automationRow({ is_system: true, is_seed_default: true }) }] } },
    })
    await expectApiError(def.handler(ctx), 403, 'forbidden')
    assertEquals(callsOn(fake, 'triggers').length, 1, `só a carga inicial deve tocar o banco: ${JSON.stringify(body)}`)
  }
})

// ─── validação estrita de nível superior (corpo vazio / chave desconhecida) ────

Deno.test('PATCH /automations/:id: corpo vazio -> 400 "Envie ao menos um campo", só a carga inicial toca o banco', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: {},
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(callsOn(fake, 'triggers').length, 1)
})

Deno.test('PATCH /automations/:id: campo interno como chave de nível superior -> 400, só a carga inicial toca o banco (mass-assignment)', async () => {
  const forbiddenKeys = [
    'org_id', 'created_by', 'is_system', 'is_seed_default', 'paused_by_admin',
    'run_count', 'last_run_at', 'scheduled_claimed_at', 'action_type', 'action_payload', 'id',
  ]
  for (const key of forbiddenKeys) {
    const { def, ctx, fake } = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body: { name: 'Novo nome', [key]: 'x' },
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(callsOn(fake, 'triggers').length, 1, `não pode tocar o banco com corpo inválido: ${key}`)
  }
})

// ─── edição parcial (o caso comum: só um subconjunto de campos muda) ───────────

Deno.test('PATCH /automations/:id: só enabled -> 200, patch é exatamente {enabled}, sem updated_at manual (trigger de banco cuida disso)', async () => {
  const { def, ctx, fake, audits } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { enabled: false },
    script: { tables: { triggers: [{ data: automationRow({ enabled: true }) }, { data: automationRow({ enabled: false }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
  assertEquals((res.data as Record<string, unknown>).enabled, false)
  assertEquals(updateCallArgs(fake), { enabled: false })
  assertEquals(audits.length, 1)
  assertEquals(audits[0].action, 'automation_updated')
  assertIsolated(fake)
})

Deno.test('PATCH /automations/:id: só name -> 200, patch é exatamente {name} (trim aplicado)', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: '  Novo nome  ' },
    script: { tables: { triggers: [{ data: automationRow() }, { data: automationRow({ name: 'Novo nome' }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
  assertEquals(updateCallArgs(fake), { name: 'Novo nome' })
})

Deno.test('PATCH /automations/:id: PATCH completo (name+event_type+conditions+actions) -> 200, recalcula action_type/action_payload de actions[0], audita os campos alterados', async () => {
  const existing = automationRow()
  const updated = automationRow({
    name: 'Automação renomeada',
    event_type: 'tag_added',
    conditions: { tag: 'quente' },
    action_type: 'remove_tag',
    action_payload: { tag: 'frio' },
    actions: [{ action_type: 'remove_tag', action_payload: { tag: 'frio' } }],
  })
  const { def, ctx, fake, audits } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: {
      name: 'Automação renomeada',
      event_type: 'tag_added',
      conditions: { tag: 'quente' },
      actions: [{ action_type: 'remove_tag', action_payload: { tag: 'frio' } }],
    },
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
  assertEquals(updateCallArgs(fake), {
    name: 'Automação renomeada',
    event_type: 'tag_added',
    conditions: { tag: 'quente' },
    actions: [{ action_type: 'remove_tag', action_payload: { tag: 'frio' } }],
    action_type: 'remove_tag',
    action_payload: { tag: 'frio' },
  })
  assertEquals(audits.length, 1)
  assertEquals(audits[0].metadata?.automation_id, AUTOMATION_ID)
  const changed = (audits[0].metadata as Record<string, unknown>)?.changed
  assert(Array.isArray(changed) && ['name', 'event_type', 'conditions', 'actions', 'action_type', 'action_payload'].every((k) => (changed as string[]).includes(k)))
})

// ─── event_type muda: exige conditions E actions juntos (Ruling R13) ──────────

Deno.test('PATCH /automations/:id: event_type presente sem conditions OU sem actions -> 400 (Ruling R13)', async () => {
  const cases: Array<Record<string, unknown>> = [
    { event_type: 'message_received', actions: [{ action_type: 'add_tag', action_payload: { tag: 'x' } }] }, // falta conditions
    { event_type: 'message_received', conditions: {} }, // falta actions
  ]
  for (const body of cases) {
    const { def, ctx, fake } = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body,
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(callsOn(fake, 'triggers').length, 1, `só a carga inicial deve tocar o banco: ${JSON.stringify(body)}`)
  }
})

// ─── conditions/actions sozinhos (sem event_type) validam contra o event_type EXISTENTE ──

Deno.test('PATCH /automations/:id: conditions sozinho (sem event_type) é validado contra o event_type EXISTENTE da linha', async () => {
  const existing = automationRow({ event_type: 'lead_created' })

  const good = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { conditions: { skip_bulk_import: 'false' } },
    script: { tables: { triggers: [{ data: existing }, { data: automationRow({ event_type: 'lead_created', conditions: { skip_bulk_import: 'false' } }) }] } },
  })
  const res = await good.def.handler(good.ctx)
  assertEquals(res.status, 200)
  assertEquals(updateCallArgs(good.fake), { conditions: { skip_bulk_import: 'false' } })

  // skip_bulk_import é STRING 'true'|'false', nunca boolean (findings §3, já provado
  // pela Task 2 -- aqui só confirma que o PATCH está de fato chamando o validador com
  // o event_type certo quando o corpo não envia event_type nenhum).
  const bad = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { conditions: { skip_bulk_import: true } },
    script: { tables: { triggers: [{ data: existing }] } },
  })
  await expectApiError(bad.def.handler(bad.ctx), 400, 'invalid_request')
})

Deno.test('PATCH /automations/:id: actions sozinho (sem event_type) é validado contra o event_type EXISTENTE -- inclui mover pra ai_qualify_lead num plano não-basico', async () => {
  const existing = automationRow({
    event_type: 'message_received',
    actions: [{ action_type: 'add_tag', action_payload: { tag: 'x' } }],
    action_type: 'add_tag',
    action_payload: { tag: 'x' },
  })
  const updated = automationRow({
    event_type: 'message_received',
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
    action_type: 'ai_qualify_lead',
    action_payload: {},
  })
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }] },
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
  assertEquals(updateCallArgs(fake), {
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
    action_type: 'ai_qualify_lead',
    action_payload: {},
  })
})

// ─── ai_qualify_lead: gate de plano reavaliado sobre o ESTADO RESOLVIDO (findings §5) ──

Deno.test("PATCH /automations/:id: plano 'basico' + downgrade de ai_qualify_lead pra outra ação -> 200 (nunca bloqueado)", async () => {
  const existing = aiQualifyAutomationRow({ enabled: true })
  const updated = automationRow({
    event_type: 'message_received',
    actions: [{ action_type: 'add_tag', action_payload: { tag: 'x' } }],
    action_type: 'add_tag',
    action_payload: { tag: 'x' },
  })
  const { def, ctx } = run('PATCH', '/automations/:id', {
    plan: 'basico',
    params: { id: AUTOMATION_ID },
    body: { actions: [{ action_type: 'add_tag', action_payload: { tag: 'x' } }] },
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
})

Deno.test("PATCH /automations/:id: plano 'basico' + {enabled:false} numa automação com ai_qualify_lead -> 200 (desabilitar nunca é bloqueado)", async () => {
  const existing = aiQualifyAutomationRow({ enabled: true })
  const updated = aiQualifyAutomationRow({ enabled: false })
  const { def, ctx } = run('PATCH', '/automations/:id', {
    plan: 'basico',
    params: { id: AUTOMATION_ID },
    body: { enabled: false },
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
})

Deno.test("PATCH /automations/:id: plano 'basico' + automação SEM ai_qualify_lead + {enabled:true} -> 200 (gate só olha pra essa ação específica)", async () => {
  const existing = automationRow({ enabled: false })
  const updated = automationRow({ enabled: true })
  const { def, ctx } = run('PATCH', '/automations/:id', {
    plan: 'basico',
    params: { id: AUTOMATION_ID },
    body: { enabled: true },
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
})

Deno.test("PATCH /automations/:id: plano 'basico' + tentativa de ADQUIRIR ai_qualify_lead via event_type+actions combinados -> 402 (o ataque que este plano existe pra fechar)", async () => {
  const existing = automationRow({ event_type: 'lead_created' })
  const body = {
    event_type: 'message_received',
    conditions: {},
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
  }
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    plan: 'basico',
    params: { id: AUTOMATION_ID },
    body,
    script: { tables: { triggers: [{ data: existing }] } },
  })
  const err = await expectApiError(def.handler(ctx), 402, 'plan_limit_reached')
  assert(/[Qq]ualifica.*[Ii][Aa]/.test(err.message), `mensagem deveria citar qualificação por IA: ${err.message}`)
  assertEquals(callsOn(fake, 'triggers').length, 1, 'bloqueado ANTES de qualquer UPDATE')
})

Deno.test("PATCH /automations/:id: mesmo corpo de aquisição de ai_qualify_lead, plano 'inicial' (Starter) -> 200 (NUNCA bloqueado -- é o oposto do que a prosa do plano sugere)", async () => {
  const existing = automationRow({ event_type: 'lead_created' })
  const updated = automationRow({
    event_type: 'message_received',
    conditions: {},
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
    action_type: 'ai_qualify_lead',
    action_payload: {},
  })
  const body = {
    event_type: 'message_received',
    conditions: {},
    actions: [{ action_type: 'ai_qualify_lead', action_payload: {} }],
  }
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    plan: 'inicial',
    params: { id: AUTOMATION_ID },
    body,
    script: { tables: { triggers: [{ data: existing }, { data: updated }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
  assert(fake.calls.length > 0)
})

// ─── trigger de limite de plano alcançável no UPDATE (Ruling R11) ─────────────

Deno.test('PATCH /automations/:id: trigger enforce_official_automations_limit no UPDATE (HINT plan_limit_exceeded:official_automations) -> 402 com details.limit', async () => {
  const { def, ctx, audits, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: 'Novo nome' },
    script: {
      tables: {
        triggers: [
          { data: automationRow() },
          {
            error: {
              code: '23514',
              message: 'Limite de automações com WhatsApp oficial atingido',
              hint: 'plan_limit_exceeded:official_automations',
            },
          },
        ],
      },
    },
  })
  const err = await expectApiError(def.handler(ctx), 402, 'plan_limit_reached')
  assertEquals(err.details, { limit: 'official_automations' })
  assertEquals(audits.length, 0)
  assertEquals(callsOn(fake, 'triggers').length, 2)
})

// ─── DELETE /automations/:id ──────────────────────────────────────────────────
//
// Foco: o mesmo bloqueio incondicional de is_system (findings §6) já aplicado ao
// PATCH (Task 5), replicado aqui com a mesma ordem "carrega primeiro, autoriza
// depois" -- 404 de outra org/inexistente vence ANTES do 403 de is_system, que
// por sua vez vence ANTES de qualquer `.delete()`. Sem checagem de FK: nenhuma
// tabela referencia `triggers.id` (confirmado no brief desta tarefa via grep em
// todas as migrations), então um DELETE normal é sempre seguro uma vez que
// is_system é descartado -- ao contrário de `groups.ts`'s DELETE, que precisa
// checar uso por campanha recorrente.

Deno.test('DELETE /automations/:id: id malformado -> 400, zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('DELETE', '/automations/:id', { params: { id: 'nao-e-uuid' } })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(fake.calls.length, 0)
})

Deno.test('DELETE /automations/:id: automação de outra org/inexistente -> 404', async () => {
  const { def, ctx, fake } = run('DELETE', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: null }] } },
  })
  await expectApiError(def.handler(ctx), 404, 'not_found')
  assert(hasFilter(callsOn(fake, 'triggers')[0], 'eq', 'org_id', TEST_ORG))
})

Deno.test('DELETE /automations/:id: is_system=true -> 403, só a carga inicial toca o banco (zero .delete())', async () => {
  const { def, ctx, fake } = run('DELETE', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: automationRow({ is_system: true, is_seed_default: true }) }] } },
  })
  await expectApiError(def.handler(ctx), 403, 'forbidden')
  assertEquals(callsOn(fake, 'triggers').length, 1)
  assert(!callsOn(fake, 'triggers')[0].ops.some((o) => o.op === 'delete'))
})

Deno.test('DELETE /automations/:id: automação normal -> 200 {id, deleted:true}, remove filtrando id+org_id e audita', async () => {
  const { def, ctx, fake, audits } = run('DELETE', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    script: { tables: { triggers: [{ data: automationRow() }, { data: [{ id: AUTOMATION_ID }] }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.data, { id: AUTOMATION_ID, deleted: true })

  const del = callsOn(fake, 'triggers')[1]
  assert(del.ops.some((o) => o.op === 'delete'))
  assert(hasFilter(del, 'eq', 'id', AUTOMATION_ID) && hasFilter(del, 'eq', 'org_id', TEST_ORG))
  assertEquals(audits, [{
    action: 'automation_deleted',
    entityName: 'Boas-vindas por WhatsApp',
    metadata: { automation_id: AUTOMATION_ID, event_type: 'lead_created' },
  }])
  assertIsolated(fake)
})

// ─── send_webhook: a URL é conferida já no cadastro (mesma regra do despacho) ──────────────────────────────
//
// O despacho (trigger-processor, via isPublicHttpUrlResolved) recusa em silêncio toda URL que não seja pública
// (SSRF). Sem checar aqui, a API (e o MCP) criaria uma automação que NASCE morta, sem nenhum aviso. A regra é a
// MESMA nas duas pontas (url-guard.ts). IP/nome literal decide sem DNS; os casos com DNS usam `withDns` (stub de
// Deno.resolveDns), então nenhum teste faz rede. O teto de destinos e a deduplicação por host são do
// automations-webhook.test.ts. Não é retroativo: PATCH que não envia `actions` não reavalia o que já está gravado
// (a tela aceita qualquer URL).

const URLS_INTERNAS = [
  'http://127.0.0.1:9000/hook',
  'http://localhost/hook',
  'http://kong:8000/hook',
  'http://10.1.2.3/hook',
  'http://192.168.0.7/hook',
  'http://169.254.169.254/latest/meta-data',
  'http://[::1]/hook',
  'http://100.64.0.1/hook',
]

function webhookActions(url: string) {
  return [{ action_type: 'send_webhook', action_payload: { url } }]
}

for (const url of URLS_INTERNAS) {
  Deno.test(`POST /automations: send_webhook para ${url} -> 400 apontando a ação (actions[0].action_payload.url) e zero chamadas ao banco`, async () => {
    const { def, ctx, fake } = run('POST', '/automations', {
      body: createBody({ actions: webhookActions(url) }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[0].action_payload.url' })
    assert(/privado, interno ou reservado/.test(e.message), e.message)
    assertEquals(callsOn(fake, 'triggers').length, 0)
  })
}

Deno.test('POST /automations: send_webhook interno é recusado também quando NÃO é a primeira ação', async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({
      actions: [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }, ...webhookActions('http://10.0.0.9/hook')],
    }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[1].action_payload.url' })
  assert(/privado, interno ou reservado/.test(e.message), e.message)
  assertEquals(callsOn(fake, 'triggers').length, 0)
})

Deno.test('POST /automations: send_webhook interno é recusado também com enabled:false (não nasce morta para ser ativada depois)', async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({ enabled: false, actions: webhookActions('http://127.0.0.1/hook') }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[0].action_payload.url' })
  assert(/privado, interno ou reservado/.test(e.message), e.message)
  assertEquals(callsOn(fake, 'triggers').length, 0)
})

Deno.test('POST /automations: send_webhook para IP público literal -> 201 (a regra só barra o que nunca funcionaria)', async () => {
  const actions = webhookActions('http://8.8.8.8/hook')
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({ actions }),
    script: { tables: { triggers: [{ data: automationRow({ action_type: 'send_webhook', action_payload: actions[0].action_payload, actions }) }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
  const insert = callsOn(fake, 'triggers')[0].ops.find((o) => o.op === 'insert')?.args[0] as Record<string, unknown>
  assertEquals(insert.actions, actions)
})

Deno.test('PATCH /automations/:id: actions com send_webhook interno -> 400, só a carga inicial toca o banco', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions: webhookActions('http://192.168.1.50/hook') },
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[0].action_payload.url' })
  assertEquals(callsOn(fake, 'triggers').length, 1)
})

Deno.test('PATCH /automations/:id: actions com send_webhook para IP público literal -> 200', async () => {
  const actions = webhookActions('http://8.8.4.4/hook')
  const { def, ctx } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions },
    script: {
      tables: {
        triggers: [
          { data: automationRow() },
          { data: automationRow({ action_type: 'send_webhook', action_payload: actions[0].action_payload, actions }) },
        ],
      },
    },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
})

Deno.test('PATCH /automations/:id: só renomear NÃO reavalia a URL já gravada (a regra não é retroativa)', async () => {
  const gravada = webhookActions('http://127.0.0.1/legado')
  const existing = automationRow({ action_type: 'send_webhook', action_payload: gravada[0].action_payload, actions: gravada })
  const { def, ctx } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: 'Só o nome mudou' },
    script: { tables: { triggers: [{ data: existing }, { data: { ...existing, name: 'Só o nome mudou' } }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 200)
})

// ─── send_webhook exporta dados de lead: exige o que os webhooks de saída já exigem ────────────────────────
//
// A ação envia nome, e-mail, telefone, tags e score do lead de cada evento a uma URL de fora. Sem esta trava, um
// token só com `automations:write` (ou um agente MCP induzido por prompt injection) montaria um canal de
// exportação que a tela de leads e os webhooks de saída bloqueiam (`leads:read` + permissão de exportar).

Deno.test('POST /automations: send_webhook sem leads:read no token -> 403 insufficient_scope, zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({ actions: webhookActions('http://8.8.8.8/hook') }),
    scopes: ['automations:write'],
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  await expectApiError(def.handler(ctx), 403, 'insufficient_scope')
  assertEquals(callsOn(fake, 'triggers').length, 0)
})

Deno.test('POST /automations: send_webhook com o dono SEM a permissão de exportar leads -> 403 forbidden, zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({ actions: webhookActions('http://8.8.8.8/hook') }),
    canExportLeads: false,
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  await expectApiError(def.handler(ctx), 403, 'forbidden')
  assertEquals(callsOn(fake, 'triggers').length, 0)
})

Deno.test('POST /automations: ação que NÃO é send_webhook não exige leads:read nem a permissão de exportar -> 201', async () => {
  const { def, ctx } = run('POST', '/automations', {
    body: createBody(),
    scopes: ['automations:write'],
    canExportLeads: false,
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const res = await def.handler(ctx)
  assertEquals(res.status, 201)
})

Deno.test('PATCH /automations/:id: actions com send_webhook sem leads:read -> 403; só renomear sem leads:read -> 200', async () => {
  const negado = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions: webhookActions('http://8.8.8.8/hook') },
    scopes: ['automations:write'],
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  await expectApiError(negado.def.handler(negado.ctx), 403, 'insufficient_scope')
  assertEquals(callsOn(negado.fake, 'triggers').length, 1)

  const existing = automationRow()
  const renomear = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: 'Só o nome' },
    scopes: ['automations:write'],
    script: { tables: { triggers: [{ data: existing }, { data: { ...existing, name: 'Só o nome' } }] } },
  })
  assertEquals((await renomear.def.handler(renomear.ctx)).status, 200)
})

// ─── a rota usa o DNS de verdade (guard de destino) ───────────────────────────────────────────────────────

Deno.test('POST /automations: domínio que RESOLVE para IP interno -> 400; domínio público e domínio ainda sem DNS -> 201', async () => {
  await withDns({ 'interno.cliente.com': ['10.0.0.5'], 'ok.cliente.com': ['93.184.216.34'] }, async () => {
    const bloqueado = run('POST', '/automations', {
      body: createBody({ actions: webhookActions('https://interno.cliente.com/hook') }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(bloqueado.def.handler(bloqueado.ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[0].action_payload.url' })
    assertEquals(callsOn(bloqueado.fake, 'triggers').length, 0)

    for (const host of ['ok.cliente.com', 'ainda-sem-dns.cliente.com']) {
      const actions = webhookActions(`https://${host}/hook`)
      const aceito = run('POST', '/automations', {
        body: createBody({ actions }),
        script: { tables: { triggers: [{ data: automationRow({ action_type: 'send_webhook', action_payload: actions[0].action_payload, actions }) }] } },
      })
      assertEquals((await aceito.def.handler(aceito.ctx)).status, 201, host)
    }
  })
})

Deno.test('PATCH /automations/:id: event_type + conditions + actions com send_webhook interno -> 400, só a carga inicial toca o banco', async () => {
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { event_type: 'lead_created', conditions: {}, actions: webhookActions('http://10.0.0.9/hook') },
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(callsOn(fake, 'triggers').length, 1)
})

Deno.test('POST /automations: send_webhook sem url -> 400 do validador (não do guard de destino), zero chamadas ao banco', async () => {
  const { def, ctx, fake } = run('POST', '/automations', {
    body: createBody({ actions: [{ action_type: 'send_webhook', action_payload: {} }] }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assert(!/privado, interno ou reservado/.test(e.message), 'url ausente é erro de validação, não de destino')
  assertEquals(callsOn(fake, 'triggers').length, 0)
})

Deno.test('PATCH /automations/:id: actions com mais de 10 destinos distintos -> 400 apontando "actions", só a carga inicial toca o banco', async () => {
  const actions = Array.from({ length: 11 }, (_, i) => webhookActions(`http://8.8.8.${i + 1}/hook`)[0])
  const { def, ctx, fake } = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions },
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions' })
  assertEquals(callsOn(fake, 'triggers').length, 1)
})

Deno.test('PATCH /automations/:id: domínio que RESOLVE para IP interno -> 400; domínio público -> 200 (a rota usa o DNS de verdade)', async () => {
  await withDns({ 'interno.cliente.com': ['10.0.0.5'], 'ok.cliente.com': ['93.184.216.34'] }, async () => {
    const bloqueado = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body: { actions: webhookActions('https://interno.cliente.com/hook') },
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(bloqueado.def.handler(bloqueado.ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[0].action_payload.url' })
    assertEquals(callsOn(bloqueado.fake, 'triggers').length, 1)

    const actions = webhookActions('https://ok.cliente.com/hook')
    const aceito = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body: { actions },
      script: {
        tables: { triggers: [{ data: automationRow() }, { data: automationRow({ action_type: 'send_webhook', action_payload: actions[0].action_payload, actions }) }] },
      },
    })
    assertEquals((await aceito.def.handler(aceito.ctx)).status, 200)
  })
})

// ─── send_whatsapp: a media_url é baixada pela EVOLUTION, fora do filtro de egress ───────────────────────────
//
// O motor passa a descartar mídia que não seja pública (media-url-guard.ts); a API confere já no cadastro, com a mesma
// regra, para não criar automação cuja mídia nunca seria enviada. A tela grava `media_url: ""` quando o usuário apaga o
// campo, então vazio TEM de continuar aceito (ler a automação e devolver as ações num PATCH não pode virar 400).

function whatsappAction(media_url: string | undefined, extra: Record<string, unknown> = {}) {
  return {
    action_type: 'send_whatsapp',
    action_payload: { instance_id: 'inst-1', message: 'Olá', ...(media_url === undefined ? {} : { media_url, media_type: 'image' }), ...extra },
  }
}

for (const url of ['http://kong:8000/x.png', 'http://10.1.2.3/x.png', 'http://127.0.0.1/x.png', 'http://[::1]/x.png']) {
  Deno.test(`POST /automations: send_whatsapp com media_url ${url} -> 400 apontando actions[0].action_payload.media_url, zero chamadas ao banco`, async () => {
    const { def, ctx, fake } = run('POST', '/automations', {
      body: createBody({ actions: [whatsappAction(url)] }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[0].action_payload.media_url' })
    assert(/privado, interno ou reservado/.test(e.message), e.message)
    assertEquals(callsOn(fake, 'triggers').length, 0)
  })
}

Deno.test('POST /automations: media_url interna em uma ação que NÃO é a primeira aponta o índice dela', async () => {
  const { def, ctx } = run('POST', '/automations', {
    body: createBody({ actions: [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }, whatsappAction('http://10.0.0.9/x.png')] }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[1].action_payload.media_url' })
})

Deno.test('POST /automations: media_url vazia, só espaços, ausente ou pública -> 201 (vazio vem da própria tela)', async () => {
  await withDns({ 'cdn.exemplo.com.br': ['93.184.216.34'] }, async () => {
    for (const media of [undefined, '', '   ', 'https://cdn.exemplo.com.br/a.png']) {
      const actions = [whatsappAction(media)]
      const { def, ctx } = run('POST', '/automations', {
        body: createBody({ actions }),
        script: { tables: { triggers: [{ data: automationRow({ action_type: 'send_whatsapp', action_payload: actions[0].action_payload, actions }) }] } },
      })
      assertEquals((await def.handler(ctx)).status, 201, String(media))
    }
  })
})

Deno.test('POST /automations: media_url de domínio que RESOLVE para IP interno -> 400 (a rota usa o DNS)', async () => {
  await withDns({ 'interno.cliente.com': ['10.0.0.5'] }, async () => {
    const { def, ctx, fake } = run('POST', '/automations', {
      body: createBody({ actions: [whatsappAction('https://interno.cliente.com/x.png')] }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(callsOn(fake, 'triggers').length, 0)
  })
})

Deno.test('PATCH /automations/:id: actions com media_url interna -> 400; só renomear não reavalia a mídia já gravada', async () => {
  const negado = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { actions: [whatsappAction('http://10.0.0.9/x.png')] },
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(negado.def.handler(negado.ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[0].action_payload.media_url' })
  assertEquals(callsOn(negado.fake, 'triggers').length, 1)

  const gravada = [whatsappAction('http://10.0.0.9/legado.png')]
  const existing = automationRow({ action_type: 'send_whatsapp', action_payload: gravada[0].action_payload, actions: gravada })
  const renomear = run('PATCH', '/automations/:id', {
    params: { id: AUTOMATION_ID },
    body: { name: 'Só o nome' },
    script: { tables: { triggers: [{ data: existing }, { data: { ...existing, name: 'Só o nome' } }] } },
  })
  assertEquals((await renomear.def.handler(renomear.ctx)).status, 200)
})

Deno.test('POST /automations: media_url que não é uma URL http(s) -> 400 de URL inválida (não de rede interna), apontando a mídia', async () => {
  for (const media of ['arquivo.png', 'ftp://exemplo.com/a.png', 'javascript:alert(1)']) {
    const { def, ctx, fake } = run('POST', '/automations', {
      body: createBody({ actions: [whatsappAction(media)] }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[0].action_payload.media_url' }, media)
    assert(e.message.includes('URL http(s) válida') && !e.message.includes('privado'), e.message)
    assertEquals(callsOn(fake, 'triggers').length, 0)
  }
})

for (const media of ['https://cdn.exemplo.com.br:8443/a.png', 'http://cdn.exemplo.com.br:8000/a.png', 'https://u:p@cdn.exemplo.com.br/a.png', 'https://usuario@cdn.exemplo.com.br/a.png']) {
  Deno.test(`POST /automations: media_url ${media} (porta fora de 80/443 ou credenciais) -> 400 apontando a mídia, sem tocar no banco`, async () => {
    await withDns({ 'cdn.exemplo.com.br': ['93.184.216.34'] }, async () => {
      const { def, ctx, fake } = run('POST', '/automations', {
        body: createBody({ actions: [whatsappAction(media)] }),
        script: { tables: { triggers: [{ data: automationRow() }] } },
      })
      const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
      assertEquals(e.details, { field: 'actions[0].action_payload.media_url' }, media)
      assert(e.message.includes('porta diferente de 80 ou 443'), e.message)
      assertEquals(callsOn(fake, 'triggers').length, 0)
    })
  })
}

Deno.test('POST /automations: porta padrão escrita por extenso (:443 em https, :80 em http) continua aceita', async () => {
  await withDns({ 'cdn.exemplo.com.br': ['93.184.216.34'] }, async () => {
    for (const media of ['https://cdn.exemplo.com.br:443/a.png', 'http://cdn.exemplo.com.br:80/a.png']) {
      const actions = [whatsappAction(media)]
      const { def, ctx } = run('POST', '/automations', {
        body: createBody({ actions }),
        script: { tables: { triggers: [{ data: automationRow({ action_type: 'send_whatsapp', action_payload: actions[0].action_payload, actions }) }] } },
      })
      assertEquals((await def.handler(ctx)).status, 201, media)
    }
  })
})

Deno.test('POST /automations e PATCH: porta não padrão na 2ª ação aponta o índice dela (e o PATCH só reavalia quando envia actions)', async () => {
  await withDns({ 'cdn.exemplo.com.br': ['93.184.216.34'] }, async () => {
    const post = run('POST', '/automations', {
      body: createBody({ actions: [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }, whatsappAction('https://cdn.exemplo.com.br:3000/a.png')] }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(post.def.handler(post.ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[1].action_payload.media_url' })

    const patch = run('PATCH', '/automations/:id', {
      params: { id: AUTOMATION_ID },
      body: { actions: [whatsappAction('https://cdn.exemplo.com.br:8443/a.png')] },
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const ep = await expectApiError(patch.def.handler(patch.ctx), 400, 'invalid_request')
    assertEquals(ep.details, { field: 'actions[0].action_payload.media_url' })
  })
})

Deno.test('POST /automations: o MESMO host em duas ações, a 2ª com porta não padrão -> 400 apontando a 2ª (a porta não some no dedupe por host)', async () => {
  await withDns({ 'cdn.exemplo.com.br': ['93.184.216.34'] }, async () => {
    const { def, ctx, fake } = run('POST', '/automations', {
      body: createBody({ actions: [whatsappAction('https://cdn.exemplo.com.br/a.png'), whatsappAction('https://cdn.exemplo.com.br:8443/b.png')] }),
      script: { tables: { triggers: [{ data: automationRow() }] } },
    })
    const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
    assertEquals(e.details, { field: 'actions[1].action_payload.media_url' })
    assertEquals(callsOn(fake, 'triggers').length, 0)
  })
})

Deno.test('POST /automations: host interno COM porta recebe a mensagem de rede interna, não a de porta (a classificação vem primeiro)', async () => {
  const { def, ctx } = run('POST', '/automations', {
    body: createBody({ actions: [whatsappAction('http://kong:8000/x.png')] }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assert(/privado, interno ou reservado/.test(e.message), e.message)
})

Deno.test('POST /automations: protocolo inválido na 2ª ação com o MESMO host de uma 1ª válida -> 400 apontando a 2ª (o protocolo é conferido antes de deduplicar)', async () => {
  await withDns({ 'a.exemplo.com': ['93.184.216.34'] }, async () => {
    for (const segunda of ['ftp://a.exemplo.com/y.png', 'ws://a.exemplo.com/y.png']) {
      const { def, ctx, fake } = run('POST', '/automations', {
        body: createBody({ actions: [whatsappAction('https://a.exemplo.com/x.png'), whatsappAction(segunda)] }),
        script: { tables: { triggers: [{ data: automationRow() }] } },
      })
      const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
      assertEquals(e.details, { field: 'actions[1].action_payload.media_url' }, segunda)
      assert(e.message.includes('URL http(s) válida'), e.message)
      assertEquals(callsOn(fake, 'triggers').length, 0)
    }
  })
})

Deno.test('POST /automations: mídia repetida no mesmo host conta como UM destino e o erro aponta a primeira ocorrência', async () => {
  const acoes = Array.from({ length: 12 }, (_, i) => whatsappAction(`http://10.0.0.5/${i}.png`))
  const { def, ctx } = run('POST', '/automations', {
    body: createBody({ actions: acoes }),
    script: { tables: { triggers: [{ data: automationRow() }] } },
  })
  const e = await expectApiError(def.handler(ctx), 400, 'invalid_request')
  assertEquals(e.details, { field: 'actions[0].action_payload.media_url' })
  assert(!e.message.includes('no máximo'), 'um host repetido não pode estourar o teto de destinos distintos')
})
