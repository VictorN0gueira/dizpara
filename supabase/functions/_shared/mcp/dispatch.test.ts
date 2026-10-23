// Testes de dispatch.ts: resolver uma tool MCP pra uma RouteDef da API REST e montar o
// ApiContext sintético que o handler REST espera -- sem rede, sem banco (sb é só um valor
// opaco guardado em ctx.sb, nunca chamado por este módulo).

import { assert, assertEquals, assertStringIncludes, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import type { AuthenticatedToken } from '../api/auth.ts'
import { hashRequest, parseIdempotencyKey } from '../api/idempotency.ts'
import { compileRoutes } from '../api/router.ts'
import { allRoutes } from '../api/routes/index.ts'
import { ApiError, defineRoute, type ApiResult, type RouteDef } from '../api/types.ts'
import {
  buildSyntheticContext,
  canonicalJson,
  DERIVED_IDEMPOTENCY_WINDOW_MS,
  deriveIdempotencyKey,
  DESTRUCTIVE_POST_TOOLS,
  findTool,
  isValidIdempotencyKey,
  resolveToolRoutes,
  toolAnnotations,
  visibleTools,
} from './dispatch.ts'
import { MCP_TOOLS, type McpToolDef } from './tools.generated.ts'

const ORG = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const TOKEN_ID = '33333333-3333-4333-8333-333333333333'

function noopHandler(): Promise<ApiResult> {
  return Promise.resolve({ status: 200, data: null })
}

function mkRoute(overrides: Partial<RouteDef> & { method: RouteDef['method']; path: string }): RouteDef {
  return defineRoute({
    scope: null,
    rateClass: 'read',
    idempotency: 'none',
    summary: overrides.path,
    handler: noopHandler,
    ...overrides,
  })
}

function makeAuth(overrides: Partial<AuthenticatedToken> = {}): AuthenticatedToken {
  return {
    tokenId: TOKEN_ID,
    orgId: ORG,
    userId: USER,
    scopes: new Set(['leads:read']),
    plan: 'pro',
    canExportLeads: true,
    ...overrides,
  }
}

function makeTool(overrides: Partial<McpToolDef> = {}): McpToolDef {
  return {
    name: 'dizpara_test_tool',
    description: 'tool de teste',
    inputSchema: { type: 'object', properties: {}, required: [] },
    category: 'read',
    scope: 'leads:read',
    rateClass: 'read',
    idempotency: 'none',
    method: 'GET',
    path: '/test',
    pathParams: [],
    queryParams: [],
    bodyParams: [],
    ...overrides,
  }
}

// ─── findTool ──────────────────────────────────────────────────────────────

Deno.test('findTool: acha a tool pelo nome exato; nome inexistente -> undefined', () => {
  const tools = [makeTool({ name: 'dizpara_a' }), makeTool({ name: 'dizpara_b' })]

  assertEquals(findTool(tools, 'dizpara_b')?.name, 'dizpara_b')
  assertEquals(findTool(tools, 'dizpara_inexistente'), undefined)
})

// ─── visibleTools ──────────────────────────────────────────────────────────

Deno.test('visibleTools: filtra por escopo, scope=null sempre visível', () => {
  const tools = [
    makeTool({ name: 'dizpara_a', scope: 'leads:read' }),
    makeTool({ name: 'dizpara_b', scope: 'leads:write' }),
    makeTool({ name: 'dizpara_c', scope: null }),
    makeTool({ name: 'dizpara_d', scope: 'campaigns:send' }),
  ]

  const visible = visibleTools(tools, new Set(['leads:read']))

  assertEquals(visible.map((t) => t.name).sort(), ['dizpara_a', 'dizpara_c'])
})

Deno.test('visibleTools: conexão sem escopo nenhum ainda vê as tools scope=null', () => {
  const tools = [makeTool({ name: 'dizpara_a', scope: 'leads:read' }), makeTool({ name: 'dizpara_me', scope: null })]

  assertEquals(visibleTools(tools, new Set()).map((t) => t.name), ['dizpara_me'])
})

// ─── deriveIdempotencyKey ──────────────────────────────────────────────────

const OTHER_TOKEN_ID = '44444444-4444-4444-8444-444444444444'

// Relógio fixo no INÍCIO de uma janela de 5 min (múltiplo exato de DERIVED_IDEMPOTENCY_WINDOW_MS):
// T0 e T0 + janela - 1 ms caem na MESMA janela; T0 + janela já é a seguinte.
const T0 = DERIVED_IDEMPOTENCY_WINDOW_MS * 5_866_000
const at = (ms: number) => () => ms

Deno.test(
  'deriveIdempotencyKey: "none" -> null; "required" sem _idempotency_key -> hash determinístico; mesmos args em ordem diferente -> MESMO hash; args diferentes -> hash diferente',
  async () => {
    const toolNone = makeTool({ idempotency: 'none' })
    assertEquals(await deriveIdempotencyKey(toolNone, { a: 1 }, TOKEN_ID), null)
    // 'none' ignora _idempotency_key mesmo presente -- a tool nunca usa idempotência.
    assertEquals(await deriveIdempotencyKey(toolNone, { _idempotency_key: 'ignorada' }, TOKEN_ID), null)

    const toolRequired = makeTool({ idempotency: 'required' })
    const h1 = await deriveIdempotencyKey(toolRequired, { a: 1, b: 2 }, TOKEN_ID, at(T0))
    const h2 = await deriveIdempotencyKey(toolRequired, { b: 2, a: 1 }, TOKEN_ID, at(T0))
    assertEquals(h1, h2)
    assert(typeof h1 === 'string')
    assertEquals(h1!.length, 64) // SHA-256 em hex
    assert(/^[0-9a-f]+$/.test(h1!))

    const h3 = await deriveIdempotencyKey(toolRequired, { a: 1, b: 3 }, TOKEN_ID, at(T0))
    assert(h3 !== h1)

    // Reaproveita LITERALMENTE o mesmo hashRequest/SHA-256 que a API REST usa pro header
    // Idempotency-Key -- nenhum mecanismo paralelo foi inventado aqui. O token e a janela de 5 min
    // entram no "caminho"; o corpo é a serialização canônica (todos os níveis ordenados).
    const windowIndex = T0 / DERIVED_IDEMPOTENCY_WINDOW_MS
    const expected = await hashRequest('MCP', `${TOKEN_ID}:${toolRequired.name}:${windowIndex}`, canonicalJson({ a: 1, b: 2 }))
    assertEquals(h1, expected)
  },
)

Deno.test('deriveIdempotencyKey (achado I1): mesma tool+args+token -> MESMA chave dentro da janela de 5 min, chave DIFERENTE na janela seguinte', async () => {
  const toolRequired = makeTool({ idempotency: 'required' })
  const args = { id: 'campanha-1' }

  const inicio = await deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0))
  // Retry de rede da MESMA tentativa (segundos depois, até o último ms da janela): continua deduplicando.
  assertEquals(await deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0 + 30_000)), inicio)
  assertEquals(await deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0 + DERIVED_IDEMPOTENCY_WINDOW_MS - 1)), inicio)
  // A "mesma" chamada numa janela posterior (ex. dispatch -> restart -> dispatch de novo, horas
  // depois): chave NOVA -- executa de verdade em vez de devolver o 202 guardado da 1ª vez.
  const proxima = await deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0 + DERIVED_IDEMPOTENCY_WINDOW_MS))
  assert(proxima !== null && proxima !== inicio)
  const horasDepois = await deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0 + 3 * 60 * 60 * 1000))
  assert(horasDepois !== inicio && horasDepois !== proxima)

  // A chave EXPLÍCITA não tem janela nenhuma: é o valor do chamador, igual o header REST (24h no banco).
  const explicit = { ...args, _idempotency_key: 'disp-campanha-1' }
  assertEquals(await deriveIdempotencyKey(toolRequired, explicit, TOKEN_ID, at(T0)), 'disp-campanha-1')
  assertEquals(await deriveIdempotencyKey(toolRequired, explicit, TOKEN_ID, at(T0 + 3 * 60 * 60 * 1000)), 'disp-campanha-1')
})

Deno.test('deriveIdempotencyKey (achado M2): argumentos ANINHADOS diferentes -> chaves diferentes; mesmos aninhados em outra ordem -> mesma chave', async () => {
  const toolRequired = makeTool({ idempotency: 'required' })
  const derive = (args: Record<string, unknown>) => deriveIdempotencyKey(toolRequired, args, TOKEN_ID, at(T0))

  // Antes: JSON.stringify(args, ['filtro']) filtrava as chaves aninhadas pela lista do topo e
  // serializava os dois como {"filtro":{}} -- mesma chave, e a 2ª chamada voltava 422 mismatch.
  const cidade = await derive({ filtro: { cidade: 'Recife' } })
  const estado = await derive({ filtro: { estado: 'PE' } })
  assert(cidade !== estado)
  assert((await derive({ filtro: { cidade: 'Olinda' } })) !== cidade)
  assertEquals(
    await derive({ filtro: { cidade: 'Recife', estado: 'PE' }, lista: [{ b: 2, a: 1 }] }),
    await derive({ lista: [{ a: 1, b: 2 }], filtro: { estado: 'PE', cidade: 'Recife' } }),
  )
  // Ordem dentro de ARRAY é conteúdo (não é reordenada): [1,2] e [2,1] são chamadas diferentes.
  assert((await derive({ ids: [1, 2] })) !== (await derive({ ids: [2, 1] })))
})

Deno.test('canonicalJson: ordena chaves em todos os níveis e preserva a ordem dos arrays', () => {
  assertEquals(canonicalJson({ b: { d: 1, c: [{ z: 1, y: 2 }] }, a: null }), '{"a":null,"b":{"c":[{"y":2,"z":1}],"d":1}}')
  assertEquals(canonicalJson([3, 'x', true]), '[3,"x",true]')
  assertEquals(canonicalJson('texto'), '"texto"')
})

Deno.test('deriveIdempotencyKey: chave derivada é POR CONEXÃO -- mesmo token+args -> mesma chave; outro token, mesmos args -> chave DIFERENTE', async () => {
  const toolRequired = makeTool({ idempotency: 'required' })
  const args = { query: 'Dentista', location: 'Recife - PE' }

  // Retry da MESMA conexão continua deduplicando.
  assertEquals(
    await deriveIdempotencyKey(toolRequired, args, TOKEN_ID),
    await deriveIdempotencyKey(toolRequired, { ...args }, TOKEN_ID),
  )
  // Duas conexões da mesma org fazendo a "mesma" chamada: cada uma executa a sua (sem replay cruzado).
  assert(
    (await deriveIdempotencyKey(toolRequired, args, TOKEN_ID)) !==
      (await deriveIdempotencyKey(toolRequired, args, OTHER_TOKEN_ID)),
  )
})

Deno.test('deriveIdempotencyKey: "optional" sem _idempotency_key explícita -> null; com -> usa o valor literal', async () => {
  const toolOptional = makeTool({ idempotency: 'optional' })
  assertEquals(await deriveIdempotencyKey(toolOptional, { a: 1 }, TOKEN_ID), null)
  assertEquals(await deriveIdempotencyKey(toolOptional, { a: 1, _idempotency_key: 'minha-chave' }, TOKEN_ID), 'minha-chave')

  // 'required' também honra o valor literal quando presente, sem calcular hash nenhum.
  const toolRequired = makeTool({ idempotency: 'required' })
  assertEquals(await deriveIdempotencyKey(toolRequired, { a: 1, _idempotency_key: 'outra-chave' }, TOKEN_ID), 'outra-chave')
  // A chave explícita é escolhida pelo chamador (mesma semântica do header REST): o token NÃO entra nela.
  assertEquals(await deriveIdempotencyKey(toolRequired, { a: 1, _idempotency_key: 'outra-chave' }, OTHER_TOKEN_ID), 'outra-chave')

  // Valor não-string em _idempotency_key é ignorado (cai no comportamento sem a chave explícita).
  assertEquals(await deriveIdempotencyKey(toolOptional, { _idempotency_key: 123 }, TOKEN_ID), null)
})

// ─── buildSyntheticContext ─────────────────────────────────────────────────

Deno.test('buildSyntheticContext: :params do path preenchidos a partir de toolArgs, resto distribuído em query/body conforme pathParams/queryParams/bodyParams do McpToolDef', async () => {
  const route = mkRoute({
    method: 'POST',
    path: '/orgs/:org_slug/widgets/:widget_id',
    scope: null,
    rateClass: 'write',
  })
  const routes = compileRoutes([route])
  const tool = makeTool({
    method: 'POST',
    path: '/orgs/:org_slug/widgets/:widget_id',
    pathParams: ['org_slug', 'widget_id'],
    queryParams: ['filter'],
    bodyParams: ['name', 'color'],
  })

  const { ctx, auditEntries } = buildSyntheticContext({
    tool,
    routes,
    toolArgs: {
      org_slug: 'acme',
      widget_id: 'w-1',
      filter: 'active',
      name: 'Thing',
      color: 'red',
      // escape hatch não documentado: nunca deveria vazar pro body nem pra query.
      _idempotency_key: 'deveria-ser-ignorada-aqui',
    },
    auth: makeAuth(),
    sb: {},
    requestId: 'req_1',
  })

  assertEquals(ctx.params, { org_slug: 'acme', widget_id: 'w-1' })
  assertEquals(ctx.query.get('filter'), 'active')
  assertEquals(await ctx.body(), { name: 'Thing', color: 'red' })
  assertEquals(ctx.orgId, ORG)
  assertEquals(ctx.userId, USER)
  assertEquals(ctx.tokenId, TOKEN_ID)
  assertEquals(ctx.requestId, 'req_1')
  assertEquals(ctx.idempotencyKey, null)
  assertEquals(ctx.req.method, 'POST')
  assertEquals(auditEntries, [])

  // ctx.audit empurra pro MESMO array devolvido (Task 5 reaproveita isso pra flushAudit).
  ctx.audit({ action: 'widget_created' })
  assertEquals(auditEntries, [{ action: 'widget_created' }])
})

Deno.test('buildSyntheticContext: rota só com path (sem query, sem body) -- body() resolve objeto vazio', async () => {
  const route = mkRoute({ method: 'GET', path: '/leads/:id', scope: 'leads:read' })
  const routes = compileRoutes([route])
  const tool = makeTool({ method: 'GET', path: '/leads/:id', pathParams: ['id'], queryParams: [], bodyParams: [] })

  const { ctx } = buildSyntheticContext({
    tool,
    routes,
    toolArgs: { id: 'lead-1' },
    auth: makeAuth(),
    sb: {},
    requestId: 'req_2',
  })

  assertEquals(ctx.params, { id: 'lead-1' })
  assertEquals(Array.from(ctx.query.keys()), [])
  assertEquals(await ctx.body(), {})
})

Deno.test('buildSyntheticContext: path/:param inválido (ex. contém "/") -> ApiError 400, igual ao matchRoute da API REST', () => {
  const route = mkRoute({ method: 'GET', path: '/leads/:id', scope: 'leads:read' })
  const routes = compileRoutes([route])
  const tool = makeTool({ method: 'GET', path: '/leads/:id', pathParams: ['id'], queryParams: [], bodyParams: [] })

  const err = assertThrows(
    () =>
      buildSyntheticContext({
        tool,
        routes,
        toolArgs: { id: 'abc/def' },
        auth: makeAuth(),
        sb: {},
        requestId: 'req_3',
      }),
    ApiError,
  )
  assertEquals(err.status, 400)
})

Deno.test('buildSyntheticContext: parâmetro de path ausente -> ApiError 400 (nunca vira o literal "undefined" no caminho)', () => {
  const route = mkRoute({ method: 'GET', path: '/leads/:id', scope: 'leads:read' })
  const routes = compileRoutes([route])
  const tool = makeTool({ method: 'GET', path: '/leads/:id', pathParams: ['id'], queryParams: [], bodyParams: [] })

  const err = assertThrows(
    () => buildSyntheticContext({ tool, routes, toolArgs: {}, auth: makeAuth(), sb: {}, requestId: 'req_4' }),
    ApiError,
  )
  assertEquals(err.status, 400)
})

// ─── resolveToolRoutes (achado I2: catálogo gerado x rota viva) ────────────

Deno.test('resolveToolRoutes (achado I2): o catálogo REAL (MCP_TOOLS) contra a tabela REAL (allRoutes) resolve sem nenhuma divergência', () => {
  const routes = compileRoutes(allRoutes)
  const resolved = resolveToolRoutes(MCP_TOOLS, routes)
  assertEquals(resolved.size, MCP_TOOLS.length)
  for (const tool of MCP_TOOLS) {
    const def = resolved.get(tool.name)!
    assertEquals(`${def.method} ${def.path}`, `${tool.method} ${tool.path}`, tool.name)
    assertEquals(def.scope, tool.scope, tool.name)
    assertEquals(def.rateClass, tool.rateClass, tool.name)
    assertEquals(def.idempotency, tool.idempotency, tool.name)
    // A MESMA instância de RouteDef da tabela compilada (o gateway compara por identidade em runtime).
    assert(routes.some((route) => route.def === def), tool.name)
  }
})

Deno.test('resolveToolRoutes (achado I2): tool cujo escopo diverge da rota viva -> lança no ato, nomeando a tool e o campo', () => {
  const routes = compileRoutes([mkRoute({ method: 'POST', path: '/leads', scope: 'leads:write', rateClass: 'write', idempotency: 'optional' })])
  const stale = makeTool({ name: 'dizpara_leads_create', method: 'POST', path: '/leads', scope: 'leads:read', rateClass: 'write', idempotency: 'optional' })

  const err = assertThrows(() => resolveToolRoutes([stale], routes), Error)
  assertStringIncludes(err.message, 'dizpara_leads_create')
  assertStringIncludes(err.message, 'scope do catálogo = "leads:read", da rota = "leads:write"')
  assertStringIncludes(err.message, 'UPDATE_MCP_TOOLS=1')
})

Deno.test('resolveToolRoutes (achado I2): classe de rate limit, idempotência ou rota inexistente divergentes também lançam; várias divergências saem todas na mesma mensagem', () => {
  const routes = compileRoutes([
    mkRoute({ method: 'POST', path: '/campaigns/:id/dispatch', scope: 'campaigns:send', rateClass: 'send', idempotency: 'required' }),
  ])
  const base = { method: 'POST', path: '/campaigns/:id/dispatch', scope: 'campaigns:send', pathParams: ['id'] }

  const rate = assertThrows(() => resolveToolRoutes([makeTool({ ...base, name: 'dizpara_a', rateClass: 'write', idempotency: 'required' })], routes), Error)
  assertStringIncludes(rate.message, 'dizpara_a (POST /campaigns/:id/dispatch): rateClass do catálogo = "write", da rota = "send"')

  const idem = assertThrows(() => resolveToolRoutes([makeTool({ ...base, name: 'dizpara_b', rateClass: 'send', idempotency: 'optional' })], routes), Error)
  assertStringIncludes(idem.message, 'dizpara_b (POST /campaigns/:id/dispatch): idempotency do catálogo = "optional", da rota = "required"')

  // Método diferente do da rota = rota inexistente (identidade é MÉTODO + caminho, como em compileRoutes).
  const missing = assertThrows(() => resolveToolRoutes([makeTool({ ...base, name: 'dizpara_c', method: 'PUT', rateClass: 'send', idempotency: 'required' })], routes), Error)
  assertStringIncludes(missing.message, 'dizpara_c: nenhuma rota PUT /campaigns/:id/dispatch')

  const several = assertThrows(
    () =>
      resolveToolRoutes([
        makeTool({ ...base, name: 'dizpara_ok', rateClass: 'send', idempotency: 'required' }),
        makeTool({ ...base, name: 'dizpara_x', rateClass: 'read', idempotency: 'none' }),
      ], routes),
    Error,
  )
  assertStringIncludes(several.message, 'dizpara_x (POST /campaigns/:id/dispatch): rateClass')
  assertStringIncludes(several.message, 'dizpara_x (POST /campaigns/:id/dispatch): idempotency')
  assert(!several.message.includes('dizpara_ok'))
})

// ─── toolAnnotations (achado M1: anotações não podem prometer segurança falsa) ───

// POSTs do catálogo revisados como NÃO destrutivos (criação/acréscimo, pausa, teste de webhook).
// Tool POST nova que não estiver aqui nem em DESTRUCTIVE_POST_TOOLS quebra o teste abaixo: alguém
// tem que decidir conscientemente se ela sobrescreve dado ou tem efeito irreversível.
const REVIEWED_NON_DESTRUCTIVE_POSTS = [
  'dizpara_leads_create',
  'dizpara_leads_add_note',
  'dizpara_leads_add_tags',
  'dizpara_lead_search_run',
  'dizpara_campaigns_pause',
  'dizpara_forms_create',
  'dizpara_forms_submissions_create',
  'dizpara_groups_create',
  'dizpara_groups_members_add',
  'dizpara_smart_lists_create',
  'dizpara_tags_create',
  'dizpara_webhooks_endpoints_create',
  'dizpara_webhooks_endpoints_ping',
  'dizpara_webhooks_deliveries_redeliver',
]

Deno.test('toolAnnotations (achado M1): DESTRUCTIVE_POST_TOOLS só tem tools POST reais do catálogo, e todo POST do catálogo foi classificado', () => {
  const byName = new Map(MCP_TOOLS.map((tool) => [tool.name, tool]))
  for (const name of DESTRUCTIVE_POST_TOOLS) {
    assertEquals(byName.get(name)?.method, 'POST', `${name} não é uma tool POST do catálogo (renomeada?)`)
  }
  for (const name of REVIEWED_NON_DESTRUCTIVE_POSTS) {
    assertEquals(byName.get(name)?.method, 'POST', `${name} não é uma tool POST do catálogo (renomeada?)`)
    assert(!DESTRUCTIVE_POST_TOOLS.has(name), `${name} está nas duas listas`)
  }
  const unclassified = MCP_TOOLS
    .filter((tool) => tool.method === 'POST')
    .filter((tool) => !DESTRUCTIVE_POST_TOOLS.has(tool.name) && !REVIEWED_NON_DESTRUCTIVE_POSTS.includes(tool.name))
    .map((tool) => tool.name)
  assertEquals(unclassified, [], 'tool POST nova sem classificação de destructiveHint')
})

Deno.test('toolAnnotations (achado M1): readOnlyHint = GET; destructiveHint cobre DELETE/PUT/PATCH, "danger" e os POSTs irreversíveis; nada é anunciado idempotente', () => {
  const ann = (name: string) => toolAnnotations(MCP_TOOLS.find((tool) => tool.name === name)!)

  // Os que o achado citou como falsamente "não destrutivos".
  for (
    const name of [
      'dizpara_leads_delete', 'dizpara_tags_delete', 'dizpara_forms_delete', 'dizpara_groups_delete',
      'dizpara_webhooks_endpoints_delete', 'dizpara_groups_members_remove', 'dizpara_leads_remove_tag',
      'dizpara_campaigns_restart', 'dizpara_webhooks_endpoints_rotate_secret', 'dizpara_leads_replace_tags',
      // e os demais que sobrescrevem/enviam (PATCH/PUT e POSTs da lista)
      'dizpara_leads_update', 'dizpara_leads_move_stage', 'dizpara_leads_set_score', 'dizpara_campaigns_dispatch',
      'dizpara_campaigns_resume', 'dizpara_webhooks_endpoints_update',
    ]
  ) {
    assertEquals(ann(name), { readOnlyHint: false, destructiveHint: true, idempotentHint: false }, name)
  }
  // GETs de webhook (categoria 'admin') agora são somente-leitura, como os demais GETs.
  for (const name of ['dizpara_webhooks_endpoints_list', 'dizpara_webhooks_deliveries_get', 'dizpara_leads_get', 'dizpara_me_get']) {
    assertEquals(ann(name), { readOnlyHint: true, destructiveHint: false, idempotentHint: false }, name)
  }
  // Criação/acréscimo e pausa: nem somente-leitura nem destrutivos.
  for (const name of ['dizpara_leads_create', 'dizpara_lead_search_run', 'dizpara_campaigns_pause', 'dizpara_leads_add_tags']) {
    assertEquals(ann(name), { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, name)
  }
  // Invariantes no catálogo inteiro: todo GET é readOnly (e nunca destrutivo); todo DELETE/PUT/PATCH é destrutivo.
  for (const tool of MCP_TOOLS) {
    const a = toolAnnotations(tool)
    assertEquals(a.readOnlyHint, tool.method === 'GET', tool.name)
    if (tool.method === 'GET') assertEquals(a.destructiveHint, false, tool.name)
    if (['DELETE', 'PUT', 'PATCH'].includes(tool.method)) assertEquals(a.destructiveHint, true, tool.name)
    if (tool.category === 'danger') assertEquals(a.destructiveHint, true, tool.name)
  }
})

Deno.test('buildSyntheticContext (LOW da revisão final): query param string vazia = ausente (nunca vira `?limit=`, que o handler REST recusaria com 400)', () => {
  const route = mkRoute({ method: 'GET', path: '/leads', scope: 'leads:read' })
  const routes = compileRoutes([route])
  const tool = makeTool({ method: 'GET', path: '/leads', queryParams: ['limit', 'status', 'q', 'cursor'] })

  const { ctx } = buildSyntheticContext({
    tool,
    routes,
    toolArgs: { limit: '', status: '', q: 'padaria', cursor: '' },
    auth: makeAuth(),
    sb: {},
    requestId: 'req_5',
  })

  assertEquals(Array.from(ctx.query.keys()), ['q'])
  assertEquals(ctx.query.get('limit'), null)
  assertEquals(ctx.query.get('q'), 'padaria')
  // Valores falsy que NÃO são string vazia continuam indo (0 e false são escolhas reais do agente).
  const { ctx: ctx2 } = buildSyntheticContext({
    tool: makeTool({ method: 'GET', path: '/leads', queryParams: ['limit', 'is_favorite'] }),
    routes,
    toolArgs: { limit: 0, is_favorite: false },
    auth: makeAuth(),
    sb: {},
    requestId: 'req_6',
  })
  assertEquals(ctx2.query.get('limit'), '0')
  assertEquals(ctx2.query.get('is_favorite'), 'false')
})

Deno.test('isValidIdempotencyKey (LOW da revisão final): aceita/recusa EXATAMENTE o que o KEY_RE original de idempotency.ts aceita/recusa no header Idempotency-Key', () => {
  // Só amostras que cabem num valor de header HTTP (sem CR/LF/NUL, Latin-1) e sem espaço nas pontas
  // (Headers já apara as pontas e parseIdempotencyKey também; a chave MCP vem num JSON, sem aparo).
  const samples = [
    'a', 'abc-DEF_123:4.5', 'disp-campanha-1', '0', '...', ':::', '_-_', 'a'.repeat(255), 'a'.repeat(256), '',
    'chave com espaço', 'chave/barra', 'chave+mais', 'chave=igual', 'chave%25', 'chave"aspas', 'chave@x', 'chave#1',
    'çedilha', 'tab\tno meio', 'b'.repeat(254) + '!', 'Z'.repeat(255),
  ]
  for (const key of samples) {
    let restAccepts: boolean
    try {
      restAccepts = parseIdempotencyKey(new Request('https://api.test/v1/x', { headers: { 'idempotency-key': key } })) === key
    } catch (e) {
      assert(e instanceof ApiError, `${JSON.stringify(key)}: esperava ApiError, recebeu ${String(e)}`)
      restAccepts = false
    }
    assertEquals(isValidIdempotencyKey(key), restAccepts, JSON.stringify(key))
  }
  // Sanidade: as amostras cobrem os dois lados (senão o teste passaria com qualquer regex).
  assert(samples.some((key) => isValidIdempotencyKey(key)))
  assert(samples.some((key) => !isValidIdempotencyKey(key)))
})
