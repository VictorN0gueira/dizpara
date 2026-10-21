// Testes de dispatch.ts: resolver uma tool MCP pra uma RouteDef da API REST e montar o
// ApiContext sintético que o handler REST espera -- sem rede, sem banco (sb é só um valor
// opaco guardado em ctx.sb, nunca chamado por este módulo).

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import type { AuthenticatedToken } from '../api/auth.ts'
import { hashRequest } from '../api/idempotency.ts'
import { compileRoutes } from '../api/router.ts'
import { ApiError, defineRoute, type ApiResult, type RouteDef } from '../api/types.ts'
import { buildSyntheticContext, deriveIdempotencyKey, findTool, visibleTools } from './dispatch.ts'
import type { McpToolDef } from './tools.generated.ts'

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

Deno.test(
  'deriveIdempotencyKey: "none" -> null; "required" sem _idempotency_key -> hash determinístico; mesmos args em ordem diferente -> MESMO hash; args diferentes -> hash diferente',
  async () => {
    const toolNone = makeTool({ idempotency: 'none' })
    assertEquals(await deriveIdempotencyKey(toolNone, { a: 1 }, TOKEN_ID), null)
    // 'none' ignora _idempotency_key mesmo presente -- a tool nunca usa idempotência.
    assertEquals(await deriveIdempotencyKey(toolNone, { _idempotency_key: 'ignorada' }, TOKEN_ID), null)

    const toolRequired = makeTool({ idempotency: 'required' })
    const h1 = await deriveIdempotencyKey(toolRequired, { a: 1, b: 2 }, TOKEN_ID)
    const h2 = await deriveIdempotencyKey(toolRequired, { b: 2, a: 1 }, TOKEN_ID)
    assertEquals(h1, h2)
    assert(typeof h1 === 'string')
    assertEquals(h1!.length, 64) // SHA-256 em hex
    assert(/^[0-9a-f]+$/.test(h1!))

    const h3 = await deriveIdempotencyKey(toolRequired, { a: 1, b: 3 }, TOKEN_ID)
    assert(h3 !== h1)

    // Reaproveita LITERALMENTE o mesmo hashRequest/SHA-256 que a API REST usa pro header
    // Idempotency-Key -- nenhum mecanismo paralelo foi inventado aqui. O token entra no "caminho".
    const expected = await hashRequest('MCP', `${TOKEN_ID}:${toolRequired.name}`, JSON.stringify({ a: 1, b: 2 }, ['a', 'b']))
    assertEquals(h1, expected)
  },
)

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
