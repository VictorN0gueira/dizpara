// Testes das rotas de campanhas da API pública. Foco: (1) isolação por org -- sobretudo
// que NENHUMA Edge Function de envio é chamada com a campanha de outra org; (2) as
// pré-condições da UI reaplicadas; (3) mapeamento das respostas das Edge Functions
// (402 de cota etc.); (4) a migration 573 (grants + nenhuma dependência de auth.uid()).
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/campaigns.test.ts

import { assert, assertEquals, assertFalse } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { campaignRoutes, previewAtRiskRecipients, resolveRecipientLeadIds } from './campaigns.ts'
import { compileRoutes } from '../router.ts'
import { API_SCOPES, ApiError, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  hasFilter,
  insertsCarryOrg,
  makeFakeSb,
  makeTestContext,
  TEST_ORG,
  TEST_USER,
  type FakeSbScript,
} from '../test-utils.ts'

const CID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const IID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const STEP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SERVICE_KEY = 'service-key-de-teste'
// Rodar o teste não pode depender de Deno.env real: tudo é setado aqui.
const ENV = { SUPABASE_URL: 'https://edge.test', SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }

function route(method: string, path: string): RouteDef {
  const found = campaignRoutes.find((r) => r.method === method && r.path === path)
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
  throw new Error('esperava ApiError, mas a rota respondeu com sucesso')
}

/** Mesma ideia de `apiError`, mas pra chamadas que não devolvem ApiResult (helpers privados
 *  como resolveRecipientLeadIds, que devolvem string[] ou lançam). */
async function thrownApiError(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof ApiError) return e
    throw e
  }
  throw new Error('esperava ApiError, mas não houve erro')
}

interface FetchCall {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** Troca fetch + env por um falso durante `run` e devolve as chamadas feitas. */
async function withEdge(
  respond: (call: FetchCall) => Response | Promise<Response>,
  run: (calls: FetchCall[]) => Promise<void>,
  env: Record<string, string> = ENV,
): Promise<void> {
  const original = globalThis.fetch
  const previous = Object.fromEntries(Object.keys(ENV).map((k) => [k, Deno.env.get(k)]))
  const calls: FetchCall[] = []
  for (const key of Object.keys(ENV)) {
    if (key in env) Deno.env.set(key, env[key])
    else Deno.env.delete(key)
  }
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    }
    calls.push(call)
    return Promise.resolve(respond(call))
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function campaignRow(over: Record<string, unknown> = {}) {
  return {
    id: CID, name: 'Black Friday', channel: 'whatsapp', campaign_type: 'prospecting', status: 'rascunho',
    total_recipients: 10, whatsapp_instance_id: IID, email_config_id: null, ...over,
  }
}

interface ActionScript {
  role?: string | null
  campaign?: Record<string, unknown> | null
  instance?: Record<string, unknown> | null
  configs?: unknown[]
  steps?: unknown[]
  rpc?: FakeSbScript['rpc']
}

/** Script das rotas de ação: profiles -> campaigns[carga, update, releitura] -> instância/steps. */
function actionFake(opts: ActionScript = {}) {
  const role = opts.role === undefined ? 'owner' : opts.role
  const campaign = 'campaign' in opts ? opts.campaign : campaignRow()
  const instance = 'instance' in opts ? opts.instance : { id: IID, status: 'connected' }
  return makeFakeSb({
    tables: {
      profiles: [{ data: role === null ? null : { role } }],
      campaigns: [
        { data: campaign },
        { data: null },
        { data: { status: 'enviando', pause_reason: null, sent_count: 0, failed_count: 0, total_recipients: 10 } },
      ],
      whatsapp_instances: [{ data: instance }],
      campaign_instance_configs: [{ data: opts.configs ?? [] }],
      campaign_steps: [{ data: opts.steps ?? [{ id: STEP }] }, { data: { id: STEP } }],
    },
    // Por padrão ninguém mais está disparando a mesma campanha: a trava anti-corrida
    // do dispatch (check_rate_limit) devolve true (= conseguiu a vaga única).
    rpc: { check_rate_limit: { data: true }, ...opts.rpc },
  })
}

function ctxFor(fake: ReturnType<typeof makeFakeSb>, over: Parameters<typeof makeTestContext>[0] = {}) {
  return makeTestContext({
    fake,
    scopes: ['campaigns:read', 'campaigns:send'],
    params: { id: CID },
    method: 'POST',
    ...over,
  })
}

const IGNORE_NO_ORG_TABLES = ['campaign_instance_configs']

// ─── tabela de rotas ─────────────────────────────────────────────────────────

Deno.test('rotas: compilam sem duplicata, escopos válidos e classes/idempotência do brief', () => {
  compileRoutes(campaignRoutes)
  for (const r of campaignRoutes) assert((API_SCOPES as readonly string[]).includes(r.scope as string), r.path)
  const dispatch = route('POST', '/campaigns/:id/dispatch')
  assertEquals([dispatch.scope, dispatch.rateClass, dispatch.idempotency], ['campaigns:send', 'send', 'required'])
  for (const action of ['pause', 'resume', 'restart']) {
    const r = route('POST', `/campaigns/:id/${action}`)
    assertEquals([r.scope, r.rateClass], ['campaigns:send', 'write'])
  }
  for (const [path] of [['/campaigns'], ['/campaigns/:id'], ['/campaigns/:id/recipients']]) {
    const r = route('GET', path)
    assertEquals([r.scope, r.rateClass, r.idempotency], ['campaigns:read', 'read', 'none'])
  }
  const create = route('POST', '/campaigns')
  assertEquals([create.scope, create.rateClass, create.idempotency], ['campaigns:write', 'write', 'optional'])
  // POST /campaigns aparece logo depois de GET /campaigns, antes de GET /campaigns/:id (ordem list->create->get->...).
  const order = campaignRoutes.map((r) => `${r.method} ${r.path}`)
  assertEquals(order.indexOf('POST /campaigns'), order.indexOf('GET /campaigns') + 1)
  assert(order.indexOf('POST /campaigns') < order.indexOf('GET /campaigns/:id'))
})

// ─── GET /campaigns ──────────────────────────────────────────────────────────

Deno.test('GET /campaigns: lista da org, colunas explícitas sem corpo/mídia/segredos, limit+1', async () => {
  const fake = makeFakeSb({ tables: { campaigns: [{ data: [{ id: CID, created_at: '2026-10-01T10:00:00.000Z', name: 'A' }] }] } })
  const { ctx } = makeTestContext({ fake, path: '/campaigns' })
  const res = await route('GET', '/campaigns').handler(ctx)
  assertEquals(res.status, 200)
  assertEquals((res.data as unknown[]).length, 1)
  assertEquals(res.meta?.has_more, false)

  const [call] = callsOn(fake, 'campaigns')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'limit', 51))
  const columns = String(call.ops.find((o) => o.op === 'select')?.args[0]).split(',')
  for (const forbidden of ['body_html', 'body_text', 'body_variants', 'media_url', 'interactive', 'template_bindings', 'audience_snapshot', 'notes', 'created_by', 'started_by', 'whatsapp_quota_counted_at', 'whatsapp_quota_source', '*']) {
    assertFalse(columns.includes(forbidden), `coluna proibida na lista: ${forbidden}`)
  }
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /campaigns: filtros status/channel/campaign_type viram eq; combinados', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({ fake, query: 'status=pausada&channel=whatsapp&campaign_type=marketing' })
  await route('GET', '/campaigns').handler(ctx)
  const [call] = callsOn(fake, 'campaigns')
  assert(hasFilter(call, 'eq', 'status', 'pausada'))
  assert(hasFilter(call, 'eq', 'channel', 'whatsapp'))
  assert(hasFilter(call, 'eq', 'campaign_type', 'marketing'))
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
})

Deno.test('GET /campaigns: filtro inválido, limit inválido e cursor forjado -> 400; param desconhecido é ignorado', async () => {
  for (const query of ['status=cancelada', 'channel=sms', 'campaign_type=x', 'limit=0', 'limit=999', "cursor=aaa'),or(org_id.neq.x"]) {
    const { ctx } = makeTestContext({ fake: makeFakeSb(), query })
    assertEquals((await apiError(() => route('GET', '/campaigns').handler(ctx))).status, 400, query)
  }
  const { ctx } = makeTestContext({ fake: makeFakeSb(), query: 'utm_source=n8n' })
  assertEquals((await route('GET', '/campaigns').handler(ctx)).status, 200)
})

Deno.test('GET /campaigns: paginação keyset -- próxima página usa o cursor no .or()', async () => {
  const rows = [
    { id: 'a0000000-0000-4000-8000-000000000003', created_at: '2026-10-03T10:00:00.000Z' },
    { id: 'a0000000-0000-4000-8000-000000000002', created_at: '2026-10-02T10:00:00.000Z' },
    { id: 'a0000000-0000-4000-8000-000000000001', created_at: '2026-10-01T10:00:00.000Z' },
  ]
  const fake = makeFakeSb({ tables: { campaigns: [{ data: rows }] } })
  const { ctx } = makeTestContext({ fake, query: 'limit=2' })
  const res = await route('GET', '/campaigns').handler(ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  const cursor = String(res.meta?.next_cursor)

  const fake2 = makeFakeSb()
  const { ctx: ctx2 } = makeTestContext({ fake: fake2, query: `limit=2&cursor=${cursor}` })
  await route('GET', '/campaigns').handler(ctx2)
  const orOp = callsOn(fake2, 'campaigns')[0].ops.find((o) => o.op === 'or')
  assert(String(orOp?.args[0]).includes('created_at.lt.2026-10-02T10:00:00.000Z'))
})

// ─── GET /campaigns/:id ──────────────────────────────────────────────────────

Deno.test('GET /campaigns/:id: detalhe sem media_url/interactive crus, com has_media e estatísticas via RPC da org', async () => {
  const row = {
    id: CID, name: 'X', body_text: 'Olá {{nome}}', media_url: 'https://storage.interno/arquivo.png',
    interactive: { v: 1, kind: 'reply', body: 'segredo de conteúdo' },
  }
  const stats = { pending: 3, sent: 7 }
  const fake = makeFakeSb({ tables: { campaigns: [{ data: row }] }, rpc: { api_campaign_recipient_stats: { data: stats } } })
  const { ctx } = makeTestContext({ fake, params: { id: CID } })
  const res = await route('GET', '/campaigns/:id').handler(ctx)
  const data = res.data as Record<string, unknown>
  assertEquals(data.body_text, 'Olá {{nome}}')
  assertEquals(data.has_media, true)
  assertEquals(data.interactive_kind, 'reply')
  assertFalse('media_url' in data)
  assertFalse('interactive' in data)
  assertEquals(data.stats, stats)
  assertEquals(fake.rpcCalls[0].args, { p_org_id: TEST_ORG, p_campaign_id: CID })
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /campaigns/:id: body_variants não vaza o conteúdo interativo (URLs de mídia dos cards) -- só body e o tipo', async () => {
  const row = {
    id: CID, name: 'X', body_text: 'Olá',
    body_variants: [
      { body: 'Variante A' },
      { body: 'Variante B', interactive: { v: 1, kind: 'carousel', cards: [{ media_url: 'https://storage.interno/card.png' }] } },
    ],
  }
  const fake = makeFakeSb({ tables: { campaigns: [{ data: row }] }, rpc: { api_campaign_recipient_stats: { data: {} } } })
  const { ctx } = makeTestContext({ fake, params: { id: CID } })
  const res = await route('GET', '/campaigns/:id').handler(ctx)
  const data = res.data as Record<string, unknown>
  assertEquals(data.body_variants, [
    { body: 'Variante A', interactive_kind: null },
    { body: 'Variante B', interactive_kind: 'carousel' },
  ])
  assertFalse(JSON.stringify(data).includes('storage.interno'))
})

Deno.test('GET /campaigns/:id: inexistente/outra org -> 404 sem consultar estatísticas; id malformado -> 400', async () => {
  const fake = makeFakeSb({ tables: { campaigns: [{ data: null }] } })
  const { ctx } = makeTestContext({ fake, params: { id: CID } })
  assertEquals((await apiError(() => route('GET', '/campaigns/:id').handler(ctx))).status, 404)
  assertEquals(fake.rpcCalls.length, 0)
  const { ctx: bad } = makeTestContext({ params: { id: 'nao-e-uuid' } })
  assertEquals((await apiError(() => route('GET', '/campaigns/:id').handler(bad))).status, 400)
})

// ─── GET /campaigns/:id/recipients ───────────────────────────────────────────

Deno.test('GET /campaigns/:id/recipients: dono do token SEM can_export_leads -> 403 forbidden e NENHUMA consulta (lead_id em massa + GET /leads/:id reconstruiria a base)', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({ fake, params: { id: CID }, canExportLeads: false })
  const error = await apiError(() => route('GET', '/campaigns/:id/recipients').handler(ctx))
  assertEquals([error.status, error.code], [403, 'forbidden'])
  assertEquals((error.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(fake.calls.length, 0)
})

Deno.test('GET /campaigns/:id/recipients: campanha de outra org -> 404 e a tabela filha nem é consultada', async () => {
  const fake = makeFakeSb({ tables: { campaigns: [{ data: null }] } })
  const { ctx } = makeTestContext({ fake, params: { id: CID } })
  assertEquals((await apiError(() => route('GET', '/campaigns/:id/recipients').handler(ctx))).status, 404)
  assertEquals(callsOn(fake, 'campaign_recipients').length, 0)
})

Deno.test('GET /campaigns/:id/recipients: filtra pai E filhos por org, aplica status, trunca error_msg, esconde campos internos', async () => {
  const longMsg = 'x'.repeat(500)
  const fake = makeFakeSb({
    tables: {
      campaigns: [{ data: { id: CID } }],
      campaign_recipients: [{ data: [{ id: CID, created_at: '2026-10-01T10:00:00.000Z', error_msg: longMsg }] }],
    },
  })
  const { ctx } = makeTestContext({ fake, params: { id: CID }, query: 'status=falhou' })
  const res = await route('GET', '/campaigns/:id/recipients').handler(ctx)
  const [item] = res.data as Array<{ error_msg: string }>
  assert(item.error_msg.length <= 301)
  const [call] = callsOn(fake, 'campaign_recipients')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'eq', 'campaign_id', CID))
  assert(hasFilter(call, 'eq', 'status', 'falhou'))
  const columns = String(call.ops.find((o) => o.op === 'select')?.args[0]).split(',')
  for (const forbidden of ['claimed_at', 'attempted_at', 'retry_after', 'retry_count', 'wa_message_id', 'variant_index', 'interactive_degraded_reason', '*']) {
    assertFalse(columns.includes(forbidden), forbidden)
  }
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /campaigns/:id/recipients: status/step_id inválidos -> 400', async () => {
  for (const query of ['status=entregue', 'step_id=123']) {
    const { ctx } = makeTestContext({ fake: makeFakeSb(), params: { id: CID }, query })
    assertEquals((await apiError(() => route('GET', '/campaigns/:id/recipients').handler(ctx))).status, 400, query)
  }
})

// ─── POST /campaigns/:id/dispatch ────────────────────────────────────────────

Deno.test('dispatch: caminho feliz -- grava started_by, chama send-whatsapp com a service key, audita com status anterior', async () => {
  const fake = actionFake()
  const { ctx, audits } = ctxFor(fake)
  await withEdge(() => jsonResponse({ sent: 3, failed: 0, deduped: 1, remaining: 7 }), async (calls) => {
    const res = await route('POST', '/campaigns/:id/dispatch').handler(ctx)
    assertEquals(res.status, 202)
    const data = res.data as Record<string, unknown>
    assertEquals(data.status, 'enviando')
    assertEquals(data.dispatch, { state: 'first_batch_finished', outcome: null, sent: 3, failed: 0, deduped: 1, remaining: 7 })

    assertEquals(calls.length, 1)
    assertEquals(calls[0].url, 'https://edge.test/functions/v1/send-whatsapp')
    assertEquals(calls[0].headers.Authorization, `Bearer ${SERVICE_KEY}`)
    assertEquals(calls[0].body, { campaign_id: CID })
  })
  const update = callsOn(fake, 'campaigns').find((c) => c.ops.some((o) => o.op === 'update'))!
  assertEquals(update.ops.find((o) => o.op === 'update')?.args[0], { started_by: TEST_USER })
  assert(hasFilter(update, 'eq', 'org_id', TEST_ORG))
  assertEquals(audits.length, 1)
  assertEquals(audits[0].action, 'campaign_dispatched')
  assertEquals(audits[0].metadata?.previous_status, 'rascunho')
  assert(everyCallScopedToOrg(fake, TEST_ORG, IGNORE_NO_ORG_TABLES))
  assert(insertsCarryOrg(fake, TEST_ORG))
})

Deno.test('dispatch: trava anti-corrida -- 2º disparo da MESMA campanha na janela -> 409 sem Edge Function e sem tocar started_by (senão nasceriam 2 cadeias de lotes e a cadência anti-ban cairia pela metade)', async () => {
  const fake = actionFake({ rpc: { check_rate_limit: { data: false } } })
  const { ctx, audits } = ctxFor(fake)
  await withEdge(() => jsonResponse({}), async (calls) => {
    const err = await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))
    assertEquals([err.status, err.code], [409, 'conflict'])
    assertEquals(calls.length, 0)
  })
  assertEquals(audits.length, 0)
  assertFalse(callsOn(fake, 'campaigns').some((c) => c.ops.some((o) => o.op === 'update')))
  // a trava é por campanha (id no nome da chave) e curta, só pra cobrir a janela até o send-* gravar 'enviando'
  assertEquals(fake.rpcCalls[0], {
    name: 'check_rate_limit',
    args: { p_key: `api:campaign_dispatch:${CID}`, p_max: 1, p_window_seconds: 30 },
  })
})

Deno.test('dispatch: falha ao tomar a trava (banco fora) -> 503 e nada é disparado (fail-closed: o disparo gasta cota)', async () => {
  const fake = actionFake({ rpc: { check_rate_limit: { error: { message: 'db down' } } } })
  const { ctx } = ctxFor(fake)
  await withEdge(() => jsonResponse({}), async (calls) => {
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, 503)
    assertEquals(calls.length, 0)
  })
})

Deno.test('dispatch: campanha de OUTRA org (ou inexistente) -> 404 e NENHUMA Edge Function é chamada', async () => {
  const fake = actionFake({ campaign: null })
  const { ctx, audits } = ctxFor(fake)
  await withEdge(() => jsonResponse({}), async (calls) => {
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, 404)
    assertEquals(calls.length, 0)
  })
  assertEquals(audits.length, 0)
  const load = callsOn(fake, 'campaigns')[0]
  assert(hasFilter(load, 'eq', 'org_id', TEST_ORG))
})

Deno.test('dispatch: id malformado -> 400; membro comum (não owner/admin) -> 403 sem tocar em nada', async () => {
  const { ctx: bad } = ctxFor(actionFake(), { params: { id: 'xx' } })
  assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(bad))).status, 400)

  for (const role of ['member', null]) {
    const fake = actionFake({ role })
    const { ctx } = ctxFor(fake)
    await withEdge(() => jsonResponse({}), async (calls) => {
      assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, 403)
      assertEquals(calls.length, 0)
    })
    assertEquals(callsOn(fake, 'campaigns').length, 0)
    const profile = callsOn(fake, 'profiles')[0]
    assert(hasFilter(profile, 'eq', 'org_id', TEST_ORG) && hasFilter(profile, 'eq', 'id', TEST_USER))
  }
})

Deno.test('dispatch: status diferente de rascunho -> 409 com a ação certa, sem chamar a Edge Function', async () => {
  const hints: Record<string, string> = { enviando: 'em envio', pausada: '/resume', concluida: '/restart', erro: '/restart', agendada: '/pause' }
  for (const [status, hint] of Object.entries(hints)) {
    const { ctx } = ctxFor(actionFake({ campaign: campaignRow({ status }) }))
    await withEdge(() => jsonResponse({}), async (calls) => {
      const err = await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))
      assertEquals(err.status, 409, status)
      assert(err.message.includes(hint), `${status}: ${err.message}`)
      assertEquals(calls.length, 0)
    })
  }
})

Deno.test('dispatch: sem destinatários -> 422 (evita debitar cota por nada)', async () => {
  const { ctx } = ctxFor(actionFake({ campaign: campaignRow({ total_recipients: 0 }) }))
  await withEdge(() => jsonResponse({}), async (calls) => {
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, 422)
    assertEquals(calls.length, 0)
  })
})

Deno.test('dispatch whatsapp: instância desconectada -> 409; sumiu -> 422; nenhuma instância e sem split -> 422; split multi-instância passa', async () => {
  const cases: Array<[ActionScript, number | 'ok']> = [
    [{ instance: { id: IID, status: 'disconnected' } }, 409],
    [{ instance: null }, 422],
    [{ campaign: campaignRow({ whatsapp_instance_id: null }), configs: [] }, 422],
    [{ campaign: campaignRow({ whatsapp_instance_id: null }), configs: [{ id: 'cfg1' }] }, 'ok'],
  ]
  for (const [script, expected] of cases) {
    const { ctx } = ctxFor(actionFake(script))
    await withEdge(() => jsonResponse({ sent: 0 }), async (calls) => {
      if (expected === 'ok') {
        assertEquals((await route('POST', '/campaigns/:id/dispatch').handler(ctx)).status, 202)
        assertEquals(calls.length, 1)
      } else {
        assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, expected)
        assertEquals(calls.length, 0)
      }
    })
  }
})

Deno.test('dispatch email: usa send-email; sem email_config_id -> 422', async () => {
  const email = campaignRow({ channel: 'email', whatsapp_instance_id: null, email_config_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })
  const { ctx } = ctxFor(actionFake({ campaign: email }))
  await withEdge(() => jsonResponse({ sent: 1 }), async (calls) => {
    await route('POST', '/campaigns/:id/dispatch').handler(ctx)
    assertEquals(calls[0].url, 'https://edge.test/functions/v1/send-email')
  })
  const { ctx: noConfig } = ctxFor(actionFake({ campaign: campaignRow({ channel: 'email', whatsapp_instance_id: null }) }))
  await withEdge(() => jsonResponse({}), async (calls) => {
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(noConfig))).status, 422)
    assertEquals(calls.length, 0)
  })
})

Deno.test('dispatch sequência: plano sem Pro/Business -> 402; sem passos -> 422; com passos segue', async () => {
  const sequence = campaignRow({ campaign_type: 'sequence', whatsapp_instance_id: null })
  const { ctx: cheap } = ctxFor(actionFake({ campaign: sequence }), { plan: 'inicial' })
  const err = await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(cheap))
  assertEquals([err.status, err.code], [402, 'plan_limit_reached'])

  const { ctx: noSteps } = ctxFor(actionFake({ campaign: sequence, steps: [] }), { plan: 'pro' })
  assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(noSteps))).status, 422)

  const { ctx: ok } = ctxFor(actionFake({ campaign: sequence }), { plan: 'business' })
  await withEdge(() => jsonResponse({ ok: true, message: 'Sequência iniciada' }), async (calls) => {
    const res = await route('POST', '/campaigns/:id/dispatch').handler(ok)
    assertEquals((res.data as { dispatch: { outcome: string } }).dispatch.outcome, 'sequence_started')
    assertEquals(calls.length, 1)
  })
})

Deno.test('dispatch: 402 de cota da Edge Function vira quota_exceeded com limit/used; sem auditoria', async () => {
  const { ctx, audits } = ctxFor(actionFake())
  await withEdge(() => jsonResponse({ error: 'whatsapp_campaign_quota_exceeded', limit: 5, used: 5 }, 402), async () => {
    const err = await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))
    assertEquals([err.status, err.code], [402, 'quota_exceeded'])
    assertEquals(err.details, { limit: 5, used: 5 })
    assert(err.message.includes('5'))
  })
  assertEquals(audits.length, 0)
})

Deno.test('dispatch: outros erros da Edge Function -> códigos coerentes e sem vazar o corpo cru', async () => {
  const cases: Array<[number, Record<string, unknown>, number, string]> = [
    [403, { error: 'Conta suspensa.', code: 'suspended' }, 403, 'subscription_inactive'],
    [400, { error: 'Instância WhatsApp não está conectada' }, 409, 'conflict'],
    [404, { error: 'Campanha não encontrada' }, 404, 'not_found'],
    [500, { error: 'Failed to claim recipients; relation "campaign_recipients" exploded' }, 503, 'upstream_error'],
    [503, { error: 'Erro ao verificar assinatura.' }, 503, 'upstream_error'],
  ]
  for (const [edgeStatus, body, status, code] of cases) {
    const { ctx } = ctxFor(actionFake())
    await withEdge(() => jsonResponse(body, edgeStatus), async () => {
      const err = await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))
      assertEquals([err.status, err.code], [status, code], String(edgeStatus))
      assertFalse(/relation|campaign_recipients|exploded/.test(err.message))
    })
  }
})

Deno.test('dispatch: rede caiu -> 503; conexão ainda aberta após a espera (abort) -> 202 in_progress; env ausente -> 503 sem chamar', async () => {
  const { ctx } = ctxFor(actionFake())
  const original = globalThis.fetch
  globalThis.fetch = (() => Promise.reject(new TypeError('connection refused'))) as typeof fetch
  try {
    Object.entries(ENV).forEach(([k, v]) => Deno.env.set(k, v))
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(ctx))).status, 503)
    const { ctx: slow } = ctxFor(actionFake())
    globalThis.fetch = (() => Promise.reject(new DOMException('aborted', 'AbortError'))) as typeof fetch
    const res = await route('POST', '/campaigns/:id/dispatch').handler(slow)
    assertEquals(res.status, 202)
    assertEquals((res.data as { dispatch: unknown }).dispatch, { state: 'in_progress' })
  } finally {
    globalThis.fetch = original
    Object.keys(ENV).forEach((k) => Deno.env.delete(k))
  }
  const { ctx: noEnv } = ctxFor(actionFake())
  await withEdge(() => jsonResponse({}), async (calls) => {
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/dispatch').handler(noEnv))).status, 503)
    assertEquals(calls.length, 0)
  }, {})
})

Deno.test('dispatch: respostas que não são envio imediato viram outcome legível (fora do horário, pausada)', async () => {
  const when = '2026-10-03T11:00:00.000Z'
  const cases: Array<[Record<string, unknown>, string, string | undefined]> = [
    [{ sent: 0, message: 'Outside working hours', next_batch_at: when }, 'outside_work_hours', when],
    [{ sent: 0, message: 'Daily send limit reached' }, 'daily_limit', undefined],
    [{ sent: 0, paused: true, message: 'Campanha pausada' }, 'paused', undefined],
  ]
  for (const [body, outcome, nextAt] of cases) {
    const { ctx } = ctxFor(actionFake())
    await withEdge(() => jsonResponse(body), async () => {
      const dispatch = (await route('POST', '/campaigns/:id/dispatch').handler(ctx)).data as { dispatch: Record<string, unknown> }
      assertEquals(dispatch.dispatch.outcome, outcome)
      assertEquals(dispatch.dispatch.next_batch_at, nextAt)
    })
  }
})

// ─── pause / resume / restart ────────────────────────────────────────────────

Deno.test('pause: chama a RPC com org e ator do TOKEN, audita; só em envio/agendada (409 nos demais)', async () => {
  const fake = actionFake({ campaign: campaignRow({ status: 'enviando' }), rpc: { api_campaign_pause: { data: 'pausada' } } })
  const { ctx, audits } = ctxFor(fake)
  const res = await route('POST', '/campaigns/:id/pause').handler(ctx)
  assertEquals(res.data, { id: CID, status: 'pausada', pause_reason: 'user' })
  assertEquals(fake.rpcCalls, [{ name: 'api_campaign_pause', args: { p_org_id: TEST_ORG, p_actor_id: TEST_USER, p_campaign_id: CID } }])
  assertEquals([audits[0].action, audits[0].metadata?.previous_status], ['campaign_paused', 'enviando'])
  assert(everyCallScopedToOrg(fake, TEST_ORG))

  for (const status of ['rascunho', 'pausada', 'concluida', 'erro']) {
    const f = actionFake({ campaign: campaignRow({ status }) })
    const { ctx: c } = ctxFor(f)
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/pause').handler(c))).status, 409, status)
    assertEquals(f.rpcCalls.length, 0)
  }
})

Deno.test('pause/resume/restart: 404 de outra org e 403 de membro, sem RPC', async () => {
  for (const action of ['pause', 'resume', 'restart']) {
    const missing = actionFake({ campaign: null })
    assertEquals((await apiError(() => route('POST', `/campaigns/:id/${action}`).handler(ctxFor(missing).ctx))).status, 404, action)
    assertEquals(missing.rpcCalls.length, 0)
    const member = actionFake({ role: 'member' })
    assertEquals((await apiError(() => route('POST', `/campaigns/:id/${action}`).handler(ctxFor(member).ctx))).status, 403, action)
    assertEquals(member.rpcCalls.length, 0)
  }
})

Deno.test('pause: erros da RPC são mapeados (42501 -> 403, "não encontrada" -> 404, estado mudou na corrida -> 409, outra mensagem -> 400)', async () => {
  const cases: Array<[{ code: string; message: string }, number]> = [
    [{ code: '42501', message: 'Apenas administradores podem pausar campanhas' }, 403],
    [{ code: 'P0001', message: 'Campanha não encontrada' }, 404],
    // a RPC só devolve esta mensagem quando OUTRA requisição mudou o estado entre a checagem do handler
    // e o FOR UPDATE: antes saía 400, agora 409 como o caminho sequencial (QA 2026-10-03)
    [{ code: 'P0001', message: 'Só é possível pausar campanhas em envio ou agendadas (atual: pausada)' }, 409],
    [{ code: 'P0001', message: 'Mensagem de validação qualquer' }, 400],
  ]
  for (const [error, status] of cases) {
    const fake = actionFake({ campaign: campaignRow({ status: 'enviando' }), rpc: { api_campaign_pause: { error } } })
    const { ctx } = ctxFor(fake)
    assertEquals((await apiError(() => route('POST', '/campaigns/:id/pause').handler(ctx))).status, status)
  }
})

Deno.test('resume: RPC e depois send-whatsapp (campanha simples, body só com campaign_id); audita', async () => {
  const fake = actionFake({ campaign: campaignRow({ status: 'pausada' }), rpc: { api_campaign_resume: { data: 'ok' } } })
  const { ctx, audits } = ctxFor(fake)
  await withEdge(() => jsonResponse({ sent: 2 }), async (calls) => {
    const res = await route('POST', '/campaigns/:id/resume').handler(ctx)
    assertEquals(res.status, 202)
    assertEquals(calls.length, 1)
    assertEquals(calls[0].body, { campaign_id: CID })
  })
  assertEquals(fake.rpcCalls[0], { name: 'api_campaign_resume', args: { p_org_id: TEST_ORG, p_actor_id: TEST_USER, p_campaign_id: CID } })
  assertEquals(audits[0].action, 'campaign_resumed')
  assert(everyCallScopedToOrg(fake, TEST_ORG, IGNORE_NO_ORG_TABLES))
})

Deno.test('resume sequência: passa o step_id do próximo passo pendente (como a UI)', async () => {
  const fake = actionFake({
    campaign: campaignRow({ status: 'pausada', campaign_type: 'sequence', whatsapp_instance_id: null }),
    rpc: { api_campaign_resume: { data: 'ok' } },
  })
  const { ctx } = ctxFor(fake)
  await withEdge(() => jsonResponse({ sent: 0 }), async (calls) => {
    await route('POST', '/campaigns/:id/resume').handler(ctx)
    assertEquals(calls[0].body, { campaign_id: CID, step_id: STEP })
  })
})

Deno.test('resume: não pausada -> 409; instância desconectada -> 409 ANTES da RPC (campanha não fica em "enviando" sem enviar)', async () => {
  const running = actionFake({ campaign: campaignRow({ status: 'enviando' }) })
  assertEquals((await apiError(() => route('POST', '/campaigns/:id/resume').handler(ctxFor(running).ctx))).status, 409)
  assertEquals(running.rpcCalls.length, 0)

  const offline = actionFake({ campaign: campaignRow({ status: 'pausada' }), instance: { id: IID, status: 'disconnected' } })
  assertEquals((await apiError(() => route('POST', '/campaigns/:id/resume').handler(ctxFor(offline).ctx))).status, 409)
  assertEquals(offline.rpcCalls.length, 0)
})

Deno.test('resume: se o envio não pôde ser acionado DEPOIS da RPC, responde 202 failed_to_start (e ainda audita) em vez de esconder a retomada', async () => {
  const fake = actionFake({ campaign: campaignRow({ status: 'pausada' }), rpc: { api_campaign_resume: { data: 'ok' } } })
  const { ctx, audits } = ctxFor(fake)
  await withEdge(() => jsonResponse({ error: 'boom' }, 500), async () => {
    const res = await route('POST', '/campaigns/:id/resume').handler(ctx)
    assertEquals(res.status, 202)
    const dispatch = (res.data as { dispatch: { state: string; error: { code: string } } }).dispatch
    assertEquals([dispatch.state, dispatch.error.code], ['failed_to_start', 'upstream_error'])
  })
  assertEquals(audits.length, 1)
})

Deno.test('restart: só concluída/pausada/erro; devolve quantos destinatários foram resetados; audita', async () => {
  const fake = actionFake({ campaign: campaignRow({ status: 'concluida' }), rpc: { api_campaign_restart: { data: 7 } } })
  const { ctx, audits } = ctxFor(fake)
  const res = await route('POST', '/campaigns/:id/restart').handler(ctx)
  assertEquals(res.data, { id: CID, status: 'rascunho', reset_recipients: 7 })
  assertEquals(fake.rpcCalls[0].args, { p_org_id: TEST_ORG, p_actor_id: TEST_USER, p_campaign_id: CID })
  assertEquals([audits[0].action, audits[0].metadata?.previous_status, audits[0].metadata?.reset_recipients], ['campaign_restarted', 'concluida', 7])

  for (const [status, hint] of [['enviando', 'Pause'], ['rascunho', 'concluídas'], ['agendada', 'concluídas']]) {
    const f = actionFake({ campaign: campaignRow({ status }) })
    const err = await apiError(() => route('POST', '/campaigns/:id/restart').handler(ctxFor(f).ctx))
    assertEquals(err.status, 409, status)
    assert(err.message.includes(hint), err.message)
    assertEquals(f.rpcCalls.length, 0)
  }
})

// ─── resolveRecipientLeadIds / previewAtRiskRecipients (criação de campanha) ──

const LEAD_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const LEAD_B = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const GID = '10101010-1010-4101-8101-101010101010'

Deno.test('resolveRecipientLeadIds: lead_ids direto, dedupe e minúsculas', async () => {
  const fake = makeFakeSb({ tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }] } })
  const { ctx } = makeTestContext({ fake })
  const result = await resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A.toUpperCase(), LEAD_A] })
  assertEquals(result, [LEAD_A])
  const [call] = callsOn(fake, 'leads')
  // hasFilter compara args por ===; array literal novo nunca bate com a referência passada à chamada
  // real -- por isso o op 'in' é conferido por valor (assertEquals) em vez de hasFilter aqui.
  assertEquals(call.ops.find((o) => o.op === 'in')?.args, ['id', [LEAD_A]])
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'is', 'lgpd_erased_at', null))
})

Deno.test('resolveRecipientLeadIds: lead inexistente/de outra org ou oportunidade de Radar não aceita é filtrado, sem lançar por id', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [
        { id: LEAD_A, radar_status: null },
        { id: LEAD_B, radar_status: 'pendente' },
      ] }],
    },
  })
  const { ctx } = makeTestContext({ fake })
  // LEAD_B tem radar_status 'pendente' (não agrupável) e um 3º id nem aparece na resposta (outra org/inexistente).
  const result = await resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A, LEAD_B, GID] })
  assertEquals(result, [LEAD_A])
})

Deno.test('resolveRecipientLeadIds: nem lead_ids nem group_id -> errors.invalid', async () => {
  const { ctx } = makeTestContext({ fake: makeFakeSb() })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, {}))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('resolveRecipientLeadIds: lead_ids E group_id juntos -> errors.invalid', async () => {
  const { ctx } = makeTestContext({ fake: makeFakeSb() })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { lead_ids: [LEAD_A], group_id: GID }))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('resolveRecipientLeadIds: group_id de outra org -> errors.notFound', async () => {
  const fake = makeFakeSb({ tables: { lead_groups: [{ data: null }] } })
  const { ctx } = makeTestContext({ fake })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { group_id: GID }))
  assertEquals([err.status, err.code], [404, 'not_found'])
  const [call] = callsOn(fake, 'lead_groups')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'eq', 'id', GID))
})

Deno.test('resolveRecipientLeadIds: group_id existente mas sem membros -> errors.unprocessable', async () => {
  const fake = makeFakeSb({
    tables: { lead_groups: [{ data: { id: GID } }], lead_group_members: [{ data: [] }] },
  })
  const { ctx } = makeTestContext({ fake })
  const err = await thrownApiError(() => resolveRecipientLeadIds(ctx, { group_id: GID }))
  assertEquals([err.status, err.code], [422, 'unprocessable'])
})

Deno.test('resolveRecipientLeadIds: group_id resolve membros (mesmo filtro de GET /groups/:id/members, sem paginação)', async () => {
  const fake = makeFakeSb({
    tables: {
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [
        { lead_id: LEAD_A, leads: { id: LEAD_A } },
        { lead_id: LEAD_B, leads: { id: LEAD_B } },
      ] }],
    },
  })
  const { ctx } = makeTestContext({ fake })
  const result = await resolveRecipientLeadIds(ctx, { group_id: GID })
  assertEquals([...result].sort(), [LEAD_A, LEAD_B].sort())
  const [call] = callsOn(fake, 'lead_group_members')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'eq', 'group_id', GID))
  assert(hasFilter(call, 'eq', 'leads.org_id', TEST_ORG))
  assert(hasFilter(call, 'is', 'leads.lgpd_erased_at', null))
  assertFalse(call.ops.some((o) => o.op === 'limit'), 'sem paginação: todos os membros numa chamada só')
})

Deno.test('previewAtRiskRecipients: devolve contagem total e lead_ids capados em 50', async () => {
  const many = Array.from({ length: 60 }, (_, i) => `lead-${i}`)
  const fake = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { data: many } } })
  const { ctx } = makeTestContext({ fake })
  const result = await previewAtRiskRecipients(ctx, many, 'whatsapp')
  assertEquals(result.count, 60)
  assertEquals(result.lead_ids.length, 50)
  assertEquals(result.lead_ids, many.slice(0, 50))
  assertEquals(fake.rpcCalls[0], {
    name: 'get_at_risk_recipient_ids',
    args: { p_lead_ids: many, p_channel: 'whatsapp' },
  })
})

Deno.test('previewAtRiskRecipients: RPC sem dados -> count 0; erro da RPC -> nunca lança, devolve vazio', async () => {
  const empty = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { data: null } } })
  const { ctx: ctxEmpty } = makeTestContext({ fake: empty })
  assertEquals(await previewAtRiskRecipients(ctxEmpty, [LEAD_A], 'email'), { count: 0, lead_ids: [] })

  const failing = makeFakeSb({ rpc: { get_at_risk_recipient_ids: { error: { message: 'db down' } } } })
  const { ctx: ctxFailing } = makeTestContext({ fake: failing })
  assertEquals(await previewAtRiskRecipients(ctxFailing, [LEAD_A], 'email'), { count: 0, lead_ids: [] })
})

// ─── POST /campaigns (criação) ────────────────────────────────────────────────

/** Corpo mínimo válido de uma campanha de WhatsApp sem template (lead_ids + body_text). */
function waBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Campanha Teste', channel: 'whatsapp', lead_ids: [LEAD_A], body_text: 'Oi {{nome}}', ...over }
}

function createCtx(fake: ReturnType<typeof makeFakeSb>, over: Parameters<typeof makeTestContext>[0] = {}) {
  return makeTestContext({ fake, method: 'POST', path: '/campaigns', scopes: ['campaigns:write'], ...over })
}

Deno.test('POST /campaigns: cria rascunho de WhatsApp com defaults (auto-seleciona instância única conectada)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [{ id: LEAD_A, radar_status: null }] }],
      whatsapp_instances: [{ data: [{ id: IID }] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx, audits } = createCtx(fake, { body: waBody() })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const data = res.data as Record<string, unknown>
  assertEquals(data.id, CID)
  assertEquals(data.status, 'rascunho')
  assertEquals(data.skipped_at_risk, { count: 0, lead_ids: [] })

  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals(createCall.args, {
    p_org_id: TEST_ORG,
    p_actor_id: TEST_USER,
    p_campaign: {
      name: 'Campanha Teste',
      channel: 'whatsapp',
      campaign_type: 'marketing',
      subject: null,
      body_text: 'Oi {{nome}}',
      scheduled_at: null,
      whatsapp_instance_id: IID,
      email_config_id: null,
      whatsapp_template_id: null,
      message_mode: 'free',
      template_bindings: null,
      daily_limit: 100,
      send_speed: 'medio',
      random_interval: true,
      send_optout_footer: true,
      work_hours_start: null,
      work_hours_end: null,
      end_at: null,
    },
    p_lead_ids: [LEAD_A],
  })
  assertEquals(audits.length, 1)
  assertEquals(audits[0].action, 'campaign_created')
  assertEquals(audits[0].metadata?.recipient_count, 1)
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  assert(insertsCarryOrg(fake, TEST_ORG))
})

Deno.test('POST /campaigns: whatsapp sem template e sem body_text -> 400 invalid_request', async () => {
  const { ctx } = createCtx(makeFakeSb(), { body: { name: 'X', channel: 'whatsapp', lead_ids: [LEAD_A] } })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: e-mail exige subject e body_text -> 400 invalid_request', async () => {
  const { ctx: semSubject } = createCtx(makeFakeSb(), {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], body_text: 'Oi' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semSubject))).status, 400)

  const { ctx: semBody } = createCtx(makeFakeSb(), {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semBody))).status, 400)
})

Deno.test('POST /campaigns: whatsapp COM template dispensa body_text', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: waBody({ body_text: undefined, whatsapp_instance_id: IID, whatsapp_template_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  const payload = createCall.args.p_campaign as Record<string, unknown>
  assertEquals(payload.message_mode, 'template')
  assertEquals(payload.whatsapp_template_id, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd')
})

Deno.test('POST /campaigns: work_hours_start sem work_hours_end -> 400 invalid_request (e vice-versa)', async () => {
  const { ctx: semEnd } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, work_hours_start: '08:00' }),
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semEnd))).status, 400)

  const { ctx: semStart } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, work_hours_end: '18:00' }),
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(semStart))).status, 400)
})

Deno.test('POST /campaigns: work_hours_start e work_hours_end juntos -> gravados como enviados; ambos omitidos -> NULL (sem janela)', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: waBody({ whatsapp_instance_id: IID, work_hours_start: '09:00', work_hours_end: '17:00' }),
  })
  await route('POST', '/campaigns').handler(ctx)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals([payload.work_hours_start, payload.work_hours_end], ['09:00', '17:00'])

  // omitidos (os dois): por desenho (nota *** do schema), vira NULL/NULL -- sem janela --
  // e NÃO o '08:00'/'18:00' que a coluna "Default se omitido" da tabela do brief sugere
  // isoladamente por campo. Ver discussão no relatório da tarefa.
  const fake2 = makeFakeSb({
    tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx: ctx2 } = createCtx(fake2, { body: waBody({ whatsapp_instance_id: IID }) })
  await route('POST', '/campaigns').handler(ctx2)
  const payload2 = fake2.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals([payload2.work_hours_start, payload2.work_hours_end], [null, null])
})

Deno.test('POST /campaigns: dispatch=true com scheduled_at preenchido -> 400 invalid_request', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    scopes: ['campaigns:write', 'campaigns:send'],
    body: waBody({ whatsapp_instance_id: IID, dispatch: true, scheduled_at: '2026-12-01T10:00:00Z' }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: dispatch=true sem escopo campaigns:send -> 403 insufficient_scope, NADA é criado', async () => {
  const fake = makeFakeSb()
  const { ctx } = createCtx(fake, {
    scopes: ['campaigns:write'],
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [403, 'insufficient_scope'])
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns: group_id resolve para 0 leads -> 422 unprocessable, NADA é criado', async () => {
  const fake = makeFakeSb({
    tables: { lead_groups: [{ data: { id: GID } }], lead_group_members: [{ data: [] }] },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'whatsapp', group_id: GID, body_text: 'Oi', whatsapp_instance_id: IID },
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [422, 'unprocessable'])
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('POST /campaigns: group_id com membros cria a campanha (fonte alternativa a lead_ids)', async () => {
  const fake = makeFakeSb({
    tables: {
      lead_groups: [{ data: { id: GID } }],
      lead_group_members: [{ data: [{ lead_id: LEAD_A, leads: { id: LEAD_A } }, { lead_id: LEAD_B, leads: { id: LEAD_B } }] }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 2 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'whatsapp', group_id: GID, body_text: 'Oi', whatsapp_instance_id: IID },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const createCall = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!
  assertEquals((createCall.args.p_lead_ids as string[]).sort(), [LEAD_A, LEAD_B].sort())
})

Deno.test('POST /campaigns: scheduled_at preenchido -> status agendada', async () => {
  const fake = makeFakeSb({
    tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'agendada', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: waBody({ whatsapp_instance_id: IID, scheduled_at: '2026-12-01T10:00:00Z' }),
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  assertEquals((res.data as Record<string, unknown>).status, 'agendada')
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.scheduled_at, new Date('2026-12-01T10:00:00Z').toISOString())
})

Deno.test('POST /campaigns: campo desconhecido (ex. media_url) -> 400 invalid_request (whitelist)', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, media_url: 'https://storage.interno/arquivo.png' }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: campaign_type sequence -> 400 invalid_request (enum não aceita)', async () => {
  const { ctx } = createCtx(makeFakeSb(), {
    body: waBody({ whatsapp_instance_id: IID, campaign_type: 'sequence' }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals([err.status, err.code], [400, 'invalid_request'])
})

Deno.test('POST /campaigns: whatsapp_instance_id omitido com 0 ou 2+ conexões -> 400 (sem auto-seleção)', async () => {
  for (const instances of [[], [{ id: IID }, { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }]]) {
    const fake = makeFakeSb({ tables: { whatsapp_instances: [{ data: instances }] } })
    const { ctx } = createCtx(fake, { body: waBody() })
    const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
    assertEquals([err.status, err.code], [400, 'invalid_request'], JSON.stringify(instances))
  }
})

Deno.test('POST /campaigns: e-mail auto-seleciona email_config_id único; 0 ou 2+ -> 400', async () => {
  const CFG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const fake = makeFakeSb({
    tables: { leads: [{ data: [{ id: LEAD_A, radar_status: null }] }], email_configs: [{ data: [{ id: CFG }] }] },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx } = createCtx(fake, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi' },
  })
  const res = await route('POST', '/campaigns').handler(ctx)
  assertEquals(res.status, 201)
  const payload = fake.rpcCalls.find((c) => c.name === 'api_create_campaign')!.args.p_campaign as Record<string, unknown>
  assertEquals(payload.email_config_id, CFG)
  assertEquals(payload.whatsapp_instance_id, null)

  const fakeZero = makeFakeSb({ tables: { email_configs: [{ data: [] }] } })
  const { ctx: ctxZero } = createCtx(fakeZero, {
    body: { name: 'X', channel: 'email', lead_ids: [LEAD_A], subject: 'Assunto', body_text: 'Oi' },
  })
  assertEquals((await apiError(() => route('POST', '/campaigns').handler(ctxZero))).status, 400)
})

Deno.test('POST /campaigns: dispatch=true com escopo e papel certos -> chama performDispatch (fetch mockado), resposta 202', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [{ id: LEAD_A, radar_status: null }] }],
      campaigns: [
        { data: campaignRow({ total_recipients: 1 }) },
        { data: null },
        { data: { status: 'enviando', pause_reason: null, sent_count: 0, failed_count: 0, total_recipients: 1 } },
      ],
      profiles: [{ data: { role: 'owner' } }],
      whatsapp_instances: [{ data: { id: IID, status: 'connected' } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
      check_rate_limit: { data: true },
    },
  })
  const { ctx, audits } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  await withEdge(() => jsonResponse({ sent: 1 }), async (calls) => {
    const res = await route('POST', '/campaigns').handler(ctx)
    assertEquals(res.status, 202)
    assertEquals(calls.length, 1)
    assertEquals(calls[0].body, { campaign_id: CID })
    const data = res.data as Record<string, unknown>
    assertEquals(data.id, CID)
    assertEquals((data.skipped_at_risk as Record<string, unknown>).count, 0)
  })
  assertEquals(audits.map((a) => a.action), ['campaign_created', 'campaign_dispatched'])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('POST /campaigns: dispatch=true mas membro comum (não owner/admin) -> 403, campanha já foi criada (não desfaz o rascunho)', async () => {
  const fake = makeFakeSb({
    tables: {
      leads: [{ data: [{ id: LEAD_A, radar_status: null }] }],
      profiles: [{ data: { role: 'member' } }],
    },
    rpc: {
      get_at_risk_recipient_ids: { data: [] },
      api_create_campaign: { data: { id: CID, status: 'rascunho', total_recipients: 1 } },
    },
  })
  const { ctx, audits } = createCtx(fake, {
    scopes: ['campaigns:write', 'campaigns:send'],
    body: waBody({ whatsapp_instance_id: IID, dispatch: true }),
  })
  const err = await apiError(() => route('POST', '/campaigns').handler(ctx))
  assertEquals(err.status, 403)
  // A campanha foi criada (RPC já rodou) antes do gate de papel do disparo -- documentado no
  // relatório: dispatch:true tenta disparar o rascunho recém-criado, mas um 403 aqui não desfaz
  // a criação (mesmo comportamento de resume: o estado já mudou, só o disparo em si falhou).
  assertEquals(fake.rpcCalls.some((c) => c.name === 'api_create_campaign'), true)
  assertEquals(audits.map((a) => a.action), ['campaign_created'])
})

// ─── migration 573 (rascunho) ────────────────────────────────────────────────

Deno.test('migration 573: toda função api_campaign_* revoga PUBLIC/anon/authenticated, só service_role executa, e nenhuma usa auth.uid()/my_org_id()', async () => {
  const sql = await Deno.readTextFile(new URL('../../../../migrations/573_api_campaign_controls.sql', import.meta.url))
  const code = sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
  const signatures = [
    '_api_campaign_require_admin(uuid, uuid, text)',
    'api_campaign_pause(uuid, uuid, uuid)',
    'api_campaign_resume(uuid, uuid, uuid)',
    'api_campaign_restart(uuid, uuid, uuid)',
    'api_campaign_recipient_stats(uuid, uuid)',
  ]
  for (const signature of signatures) {
    assert(code.includes(`REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC, anon, authenticated;`), `REVOKE ausente: ${signature}`)
    assert(code.includes(`GRANT EXECUTE ON FUNCTION public.${signature} TO service_role;`), `GRANT ausente: ${signature}`)
  }
  assertFalse(/auth\.uid\(|my_org_id\(|my_org_role\(/.test(code), 'RPC de service_role não pode depender de auth.uid()/my_org_*()')
  assertEquals((code.match(/SET search_path = public/g) ?? []).length, signatures.length)
})
