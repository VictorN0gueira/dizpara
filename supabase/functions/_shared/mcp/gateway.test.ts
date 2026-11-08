// Testa o pipeline do gateway MCP sem rede: cliente supabase falso (registra cada chamada e
// simula a idempotência do banco com estado, como a migration 571) + rotas e tools de teste.
// Mirror de _shared/api/gateway.test.ts. O foco é a FRONTEIRA HTTP x JSON-RPC:
//   - erro antes de identificar a tool -> resposta HTTP pura (401/403/429/503...);
//   - erro de protocolo JSON-RPC -> envelope `error` dentro de HTTP 200;
//   - erro de uma tool já identificada -> `result.isError: true` dentro de HTTP 200.

import { assert, assertEquals, assertStringIncludes, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { corsApp } from '../cors.ts'
import { created, encodeCursor, list, ok } from '../api/http.ts'
import { compileRoutes } from '../api/router.ts'
import { allRoutes } from '../api/routes/index.ts'
import { defineRoute } from '../api/types.ts'
import { DERIVED_IDEMPOTENCY_WINDOW_MS } from './dispatch.ts'
import { createMcpGateway } from './gateway.ts'
import { INVALID_PARAMS, INVALID_REQUEST, MCP_PROTOCOL_VERSION, METHOD_NOT_FOUND, PARSE_ERROR } from './jsonrpc.ts'
import { MCP_TOOLS, type McpToolDef } from './tools.generated.ts'

const APP_KEY = 'mcp-edge-secret-test'
const TOKEN = 'dzp_mcp_' + 'a'.repeat(64)
const ORG = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const TOKEN_ID = '33333333-3333-4333-8333-333333333333'
const MCP_URL = 'https://api.dizpara.com/functions/v1/mcp-v1'
// Relógio FIXO (início de uma janela da chave derivada) pra todo gateway de teste: com Date.now
// real, dois tools/call idênticos que caíssem dos dois lados da virada de uma janela de 5 min
// ganhariam chaves diferentes e o teste de dedupe ficaria intermitente.
const FIXED_NOW = DERIVED_IDEMPOTENCY_WINDOW_MS * 5_866_000

// ─── cliente supabase falso ──────────────────────────────────────────────────

interface RateRow {
  allowed: boolean
  limited_by: string | null
  limit_value: number
  remaining: number
  reset_in_seconds: number
}

interface FakeOpts {
  validate?: unknown
  subscription?: string
  mcpEnabled?: boolean | 'rpc_error'
  rate?: RateRow
  /**
   * Respostas das rotas REAIS (campaigns.ts/leads.ts, Task 7) que tocam `ctx.sb.from(...)` além
   * das RPCs do próprio gateway: um valor único repete pra TODA chamada naquela tabela (as
   * cadeias de `.eq()/.select()/.maybeSingle()` não são inspecionadas, só o nome da tabela); um
   * array consome em ordem e trava no último item quando esgota.
   */
  tables?: Record<string, TableResponse | TableResponse[]>
  /**
   * Teto de chamadas permitidas por chave de rate limit (`api:t:<token>:<classe>`) ANTES de
   * recusar -- simula o backpressure real de uma rajada (Task 7), sem mexer no comportamento de
   * chamada única que `rate` já cobre. Chave ausente aqui cai no comportamento de `rate`
   * (ALLOWED por padrão), exatamente como antes desta task.
   */
  rateBudget?: Record<string, number>
}

interface TableResponse {
  data?: unknown
  error?: { message: string } | null
}

interface RecordedOp {
  op: string
  args: unknown[]
}

interface RecordedDbCall {
  table: string
  ops: RecordedOp[]
}

interface IdemRow {
  method: string
  path: string
  hash: string
  state: 'in_progress' | 'completed'
  status?: number
  body?: unknown
}

const ALLOWED: RateRow = { allowed: true, limited_by: null, limit_value: 100, remaining: 99, reset_in_seconds: 60 }

function validMcp(scopes: string[]) {
  return { valid: true, kind: 'mcp', token_id: TOKEN_ID, org_id: ORG, user_id: USER, scopes, plan: 'pro' }
}

// Mesma máquina de estados de api_idempotency_begin (migration 571), sem expiração.
function idemBegin(store: Map<string, IdemRow>, args: Record<string, unknown>) {
  const key = String(args.p_key)
  const row = store.get(key)
  if (!row) {
    store.set(key, { method: String(args.p_method), path: String(args.p_path), hash: String(args.p_request_hash), state: 'in_progress' })
    return { state: 'new' }
  }
  if (row.method !== args.p_method || row.path !== args.p_path || row.hash !== args.p_request_hash) {
    return { state: 'mismatch' }
  }
  if (row.state === 'completed') return { state: 'replay', status: row.status, body: row.body }
  return { state: 'in_progress' }
}

/** Consome entradas em ordem (array) ou repete a MESMA resposta pra sempre (valor único). */
function tableQueue(script?: TableResponse | TableResponse[]) {
  const entries = script === undefined ? [] : Array.isArray(script) ? script : [script]
  let i = 0
  return (): TableResponse => {
    if (entries.length === 0) return { data: null, error: null }
    const row = entries[Math.min(i, entries.length - 1)]
    i++
    return row
  }
}

function fakeSb(opts: FakeOpts = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const dbCalls: RecordedDbCall[] = []
  const errorLog: unknown[] = []
  const idem = new Map<string, IdemRow>()
  // Trava de dispatch (check_rate_limit, _shared/api/routes/campaigns.ts) e orçamento de rate
  // limit por chave (Task 7): estado isolado por fakeSb(), nunca vaza entre testes.
  const dispatchLocks = new Set<string>()
  const rateCounts = new Map<string, number>()
  const tableReaders = new Map<string, () => TableResponse>()
  const state = { mcpEnabled: opts.mcpEnabled ?? true, validate: opts.validate ?? validMcp(['leads:read', 'leads:write']) }
  const reply = (data: unknown) => Promise.resolve({ data, error: null })

  function readerFor(table: string): () => TableResponse {
    let reader = tableReaders.get(table)
    if (!reader) {
      reader = tableQueue(opts.tables?.[table])
      tableReaders.set(table, reader)
    }
    return reader
  }

  /** Builder genérico: qualquer encadeamento (`.select().eq().maybeSingle()`, `.update().eq()`,
   *  `.delete().eq().select()`...) resolve pra resposta roteirizada da TABELA via `.then()`
   *  (thenable, como o builder real do supabase-js) -- sem inspecionar os filtros aplicados. */
  function tableBuilder(table: string) {
    const record: RecordedDbCall = { table, ops: [] }
    dbCalls.push(record)
    // deno-lint-ignore no-explicit-any
    const proxy: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
            const next = readerFor(table)()
            return Promise.resolve({ data: next.data ?? null, error: next.error ?? null }).then(resolve, reject)
          }
        }
        return (...args: unknown[]) => {
          record.ops.push({ op: prop, args })
          return proxy
        }
      },
    })
    return proxy
  }

  const sb = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      calls.push({ name, args })
      switch (name) {
        case 'validate_api_token':
          return reply(state.validate)
        case 'check_subscription_active':
          return reply(opts.subscription ?? 'ok')
        case 'mcp_enabled_for':
          return state.mcpEnabled === 'rpc_error'
            ? Promise.resolve({ data: null, error: { message: 'conexão perdida' } })
            : reply(state.mcpEnabled)
        case 'api_rate_limit_per_minute':
          return reply(100)
        case 'api_check_rate_limits': {
          const key = String(args.p_token_key)
          const budget = opts.rateBudget?.[key]
          // Sem orçamento configurado pra esta chave: comportamento de chamada única de sempre.
          if (budget === undefined) return reply([opts.rate ?? ALLOWED])
          const count = (rateCounts.get(key) ?? 0) + 1
          rateCounts.set(key, count)
          if (count > budget) {
            return reply([{ allowed: false, limited_by: 'token', limit_value: budget, remaining: 0, reset_in_seconds: 42 }])
          }
          return reply([{ allowed: true, limited_by: null, limit_value: budget, remaining: budget - count, reset_in_seconds: 60 }])
        }
        // Trava de dispatch de campanha (DISPATCH_LOCK_WINDOW_SECONDS, campaigns.ts): a MESMA
        // chave só devolve true uma vez por teste (a janela de 30s nunca expira num teste síncrono).
        case 'check_rate_limit': {
          const key = String(args.p_key)
          const already = dispatchLocks.has(key)
          dispatchLocks.add(key)
          return reply(!already)
        }
        case 'api_idempotency_begin':
          return reply(idemBegin(idem, args))
        case 'api_idempotency_complete': {
          const row = idem.get(String(args.p_key))
          if (row?.state === 'in_progress') idem.set(String(args.p_key), { ...row, state: 'completed', status: args.p_status as number, body: args.p_body })
          return reply(null)
        }
        case 'api_idempotency_release': {
          if (idem.get(String(args.p_key))?.state === 'in_progress') idem.delete(String(args.p_key))
          return reply(null)
        }
        // Só pra provar a FIAÇÃO do desvio OAuth em gateway.ts (handle() -> isOAuthPath ->
        // handleOAuthRoute, Task 3 do plano 3/N) -- a matriz completa de comportamento de
        // register_mcp_oauth_client vive em oauth.test.ts com seu próprio fakeSb dedicado.
        case 'register_mcp_oauth_client':
          return reply({
            client_id: 'mcp_client_test',
            client_name: args.p_client_name,
            redirect_uris: args.p_redirect_uris,
            token_endpoint_auth_method: 'none',
          })
        default:
          return reply(null)
      }
    },
    from(table: string) {
      // Preservado tal qual antes da Task 7 (nenhum teste existente encadeia mais que .insert()).
      if (table === 'platform_error_log') {
        return {
          insert: (row: unknown) => {
            errorLog.push(row)
            return Promise.resolve({ error: null })
          },
        }
      }
      return tableBuilder(table)
    },
  }
  return { sb, calls, dbCalls, errorLog, state, idem, dispatchLocks }
}

// ─── rotas REST de teste + as tools MCP que apontam pra elas ────────────────

let handlerRuns = 0

const routes = compileRoutes([
  defineRoute({
    method: 'GET', path: '/me', scope: null, rateClass: 'read', idempotency: 'none', summary: 'me',
    handler: () => Promise.resolve(ok({ org: ORG })),
  }),
  defineRoute({
    method: 'GET', path: '/things/:id', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'get',
    handler: (ctx) => {
      handlerRuns++
      return Promise.resolve(ok({ id: ctx.params.id, verbose: ctx.query.get('verbose') }))
    },
  }),
  defineRoute({
    method: 'POST', path: '/things', scope: 'leads:write', rateClass: 'write', idempotency: 'required', summary: 'create',
    handler: async (ctx) => {
      handlerRuns++
      const body = await ctx.body()
      ctx.audit({ action: 'thing_created', entityName: String(body.name ?? ''), metadata: { n: 1 } })
      return created({ id: 'thing-1', name: body.name, tags: body.tags })
    },
  }),
  defineRoute({
    method: 'DELETE', path: '/things/:id', scope: 'leads:delete', rateClass: 'write', idempotency: 'none', summary: 'delete',
    handler: () => {
      handlerRuns++
      return Promise.resolve(ok({ deleted: true }))
    },
  }),
  defineRoute({
    method: 'POST', path: '/things/:id/run', scope: 'leads:write', rateClass: 'send', idempotency: 'required', summary: 'run',
    handler: () => {
      handlerRuns++
      return Promise.resolve(ok({ ran: true }))
    },
  }),
  defineRoute({
    method: 'GET', path: '/boom', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'boom',
    handler: () => {
      throw new Error('SEGREDO-INTERNO tabela leads coluna x')
    },
  }),
])

function tool(overrides: Partial<McpToolDef> & Pick<McpToolDef, 'name' | 'method' | 'path'>): McpToolDef {
  return {
    description: overrides.name,
    inputSchema: { type: 'object', properties: {}, required: [] },
    category: 'read',
    scope: 'leads:read',
    rateClass: 'read',
    idempotency: 'none',
    pathParams: [],
    queryParams: [],
    bodyParams: [],
    ...overrides,
  }
}

const tools: McpToolDef[] = [
  tool({ name: 'dizpara_me_get', method: 'GET', path: '/me', scope: null }),
  tool({ name: 'dizpara_things_get', method: 'GET', path: '/things/:id', pathParams: ['id'], queryParams: ['verbose'] }),
  tool({
    name: 'dizpara_things_create', method: 'POST', path: '/things', category: 'write', scope: 'leads:write',
    rateClass: 'write', idempotency: 'required', bodyParams: ['name', 'tags'],
  }),
  tool({
    name: 'dizpara_things_delete', method: 'DELETE', path: '/things/:id', category: 'danger', scope: 'leads:delete',
    rateClass: 'write', pathParams: ['id'],
  }),
  tool({
    name: 'dizpara_things_run', method: 'POST', path: '/things/:id/run', category: 'action', scope: 'leads:write',
    rateClass: 'send', idempotency: 'required', pathParams: ['id'],
  }),
  tool({ name: 'dizpara_boom', method: 'GET', path: '/boom' }),
]

// ─── helpers de requisição/resposta ─────────────────────────────────────────

let nextId = 1

function rpc(method: string, params?: Record<string, unknown>): Record<string, unknown> {
  return { jsonrpc: '2.0', id: nextId++, method, ...(params !== undefined ? { params } : {}) }
}

function callTool(name: string, args?: Record<string, unknown>): Record<string, unknown> {
  return rpc('tools/call', { name, ...(args !== undefined ? { arguments: args } : {}) })
}

function post(
  body: unknown,
  init: { key?: string | null; auth?: string | null; raw?: boolean; method?: string } = {},
): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (init.key !== null) headers.set('x-app-key', init.key ?? APP_KEY)
  if (init.auth !== null) headers.set('authorization', init.auth ?? `Bearer ${TOKEN}`)
  const method = init.method ?? 'POST'
  const hasBody = method === 'POST'
  return new Request(MCP_URL, {
    method,
    headers,
    body: hasBody ? (init.raw ? String(body) : JSON.stringify(body)) : undefined,
  })
}

interface RpcBody {
  jsonrpc: string
  id: unknown
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}

async function rpcJson(res: Response): Promise<RpcBody> {
  return await res.json() as RpcBody
}

/** O texto de content[0] de um CallToolResult, já parseado. */
function toolText(body: RpcBody): Record<string, unknown> {
  const content = body.result?.content as Array<{ type: string; text: string }>
  assertEquals(content[0].type, 'text')
  return JSON.parse(content[0].text) as Record<string, unknown>
}

function gateway(sb: unknown, toolList: McpToolDef[] = tools, now: () => number = () => FIXED_NOW) {
  return createMcpGateway({ sb, routes, tools: toolList, appSecret: APP_KEY, mcpBaseUrl: MCP_URL, now })
}

/** Requisição pra uma rota OAuth/.well-known (GET por padrão, path relativo a MCP_URL). */
function oauthReq(
  path: string,
  init: { method?: string; key?: string | null; body?: unknown; contentType?: string } = {},
): Request {
  const headers = new Headers()
  if (init.key !== null) headers.set('x-app-key', init.key ?? APP_KEY)
  if (init.body !== undefined) headers.set('content-type', init.contentType ?? 'application/json')
  return new Request(`${MCP_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  })
}

// ─── os 18 testes do brief (Task 5) ─────────────────────────────────────────

Deno.test('OPTIONS -> 204 sem tocar o banco', async () => {
  const { sb, calls } = fakeSb()
  const res = await gateway(sb)(post(null, { method: 'OPTIONS', key: null, auth: null }))
  assertEquals(res.status, 204)
  assertStringIncludes(res.headers.get('allow') ?? '', 'POST')
  assertEquals(res.headers.get('access-control-allow-origin'), null)
  assertEquals(calls.length, 0)
})

Deno.test('sem x-app-key ou errado -> 401 HTTP puro, sem tocar o banco', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const semChave = await gw(post(rpc('ping'), { key: null }))
  assertEquals(semChave.status, 401)
  const chaveErrada = await gw(post(rpc('ping'), { key: 'outra' }))
  assertEquals(chaveErrada.status, 401)
  // HTTP puro: envelope de erro da API ({data,error,meta}), nunca um envelope JSON-RPC.
  const body = await chaveErrada.json() as Record<string, unknown>
  assertEquals('jsonrpc' in body, false)
  assertEquals((body.error as { code: string }).code, 'unauthorized')
  const vazio = await createMcpGateway({ sb, routes, tools, appSecret: '', mcpBaseUrl: MCP_URL })(post(rpc('ping'), { key: '' }))
  assertEquals(vazio.status, 401)
  assertEquals(calls.length, 0)
})

Deno.test('Bearer ausente/malformado/formato dzp_live_ (não dzp_mcp_) -> 401 HTTP puro, sem RPC', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const semAuth = await gw(post(rpc('ping'), { auth: null }))
  assertEquals(semAuth.status, 401)
  assertStringIncludes(semAuth.headers.get('www-authenticate') ?? '', 'Bearer')
  assertEquals((await gw(post(rpc('ping'), { auth: 'Bearer lixo' }))).status, 401)
  assertEquals((await gw(post(rpc('ping'), { auth: `Basic ${TOKEN}` }))).status, 401)
  // Token REST perfeitamente formado: o gateway MCP recusa pelo formato, antes do banco.
  assertEquals((await gw(post(rpc('ping'), { auth: `Bearer dzp_live_${'a'.repeat(64)}` }))).status, 401)
  assertEquals(calls.length, 0)
})

Deno.test('validate_api_token kind="api" (token de API, não MCP) -> 401 HTTP puro, mesma mensagem de token inválido', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb({ validate: { ...validMcp(['leads:read']), kind: 'api' } })
  const gw = gateway(sb)
  const res = await gw(post(callTool('dizpara_things_get', { id: 'x' })))
  assertEquals(res.status, 401)
  const tipoErrado = await res.json() as { error: { message: string } }
  const malformado = await (await gw(post(rpc('ping'), { auth: 'Bearer dzp_mcp_curto' }))).json() as { error: { message: string } }
  assertEquals(tipoErrado.error.message, malformado.error.message)
  assertEquals(handlerRuns, 0)
  assert(!calls.some((c) => c.name === 'check_subscription_active'))
})

Deno.test('assinatura inativa -> 403 HTTP puro, igual check_subscription_active da API REST', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb({ subscription: 'payment_overdue' })
  const res = await gateway(sb)(post(callTool('dizpara_things_get', { id: 'x' })))
  assertEquals(res.status, 403)
  const body = await res.json() as { error: { code: string } }
  assertEquals(body.error.code, 'subscription_inactive')
  assertEquals(handlerRuns, 0)
  assert(!calls.some((c) => c.name === 'mcp_enabled_for'))
})

Deno.test('mcp_enabled_for=false -> 403 HTTP puro ("Conexões MCP não estão disponíveis para esta organização no momento.")', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb({ mcpEnabled: false })
  const res = await gateway(sb)(post(callTool('dizpara_things_get', { id: 'x' })))
  assertEquals(res.status, 403)
  const body = await res.json() as Record<string, unknown>
  assertEquals('jsonrpc' in body, false)
  const error = body.error as { code: string; message: string }
  assertEquals(error.code, 'forbidden')
  assertEquals(error.message, 'Conexões MCP não estão disponíveis para esta organização no momento.')
  assertEquals(calls.find((c) => c.name === 'mcp_enabled_for')?.args, { p_org_id: ORG })
  // Recusado ANTES de ler o corpo: nem rate limit, nem handler.
  assert(!calls.some((c) => c.name === 'api_check_rate_limits'))
  assertEquals(handlerRuns, 0)
})

Deno.test('JSON-RPC malformado (não é objeto, ou method ausente) -> 200 HTTP + envelope JSON-RPC error (INVALID_REQUEST/PARSE_ERROR), nunca 400 HTTP cru', async () => {
  const { sb } = fakeSb()
  const gw = gateway(sb)
  const cases: Array<[string, number]> = [
    ['{nao-e-json', PARSE_ERROR],
    ['[1,2]', INVALID_REQUEST],
    ['"texto"', INVALID_REQUEST],
    ['{"jsonrpc":"2.0","id":7}', INVALID_REQUEST],
    ['{"id":7,"method":"ping"}', INVALID_REQUEST],
  ]
  for (const [raw, code] of cases) {
    const res = await gw(post(raw, { raw: true }))
    assertEquals(res.status, 200, raw)
    assertStringIncludes(res.headers.get('content-type') ?? '', 'application/json')
    const body = await rpcJson(res)
    assertEquals(body.jsonrpc, '2.0', raw)
    // Sem conseguir confiar no id da requisição, a spec JSON-RPC manda responder id: null.
    assertEquals(body.id, null, raw)
    assertEquals(body.error?.code, code, raw)
    assertEquals(body.result, undefined, raw)
  }
})

Deno.test('initialize -> result.protocolVersion, capabilities.tools, serverInfo', async () => {
  const { sb } = fakeSb()
  const req = rpc('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '1' } })
  const res = await gateway(sb)(post(req))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.id, req.id)
  assertEquals(body.result?.protocolVersion, MCP_PROTOCOL_VERSION)
  assertEquals(body.result?.capabilities, { tools: {} })
  assertEquals(body.result?.serverInfo, { name: 'dizpara', version: '1.0.0' })
  assert(String(res.headers.get('x-request-id')).startsWith('req_'))
  assertEquals(res.headers.get('cache-control'), 'no-store')
})

Deno.test('tools/list -> só tools visíveis pelo escopo do token (Review Focus #2)', async () => {
  // Catálogo REAL (MCP_TOOLS, gerado da referência da API) com uma conexão só de leitura de leads.
  // Tabela de rotas REAL também: desde o achado I2, o gateway confere no boot que cada tool do
  // catálogo tem a rota viva correspondente (a tabela de brinquedo acima recusaria o catálogo real).
  const { sb } = fakeSb({ validate: validMcp(['leads:read']) })
  const res = await createMcpGateway({ sb, routes: compileRoutes(allRoutes), tools: MCP_TOOLS, appSecret: APP_KEY, mcpBaseUrl: MCP_URL })(post(rpc('tools/list')))
  assertEquals(res.status, 200)
  const listed = (await rpcJson(res)).result?.tools as Array<Record<string, unknown>>
  const names = listed.map((t) => t.name as string)
  assert(names.includes('dizpara_me_get'))
  assert(names.includes('dizpara_leads_get'))
  assert(!names.includes('dizpara_leads_delete'))
  assert(!names.includes('dizpara_leads_create'))
  assert(!names.includes('dizpara_campaigns_dispatch'))
  const byName = new Map(MCP_TOOLS.map((t) => [t.name, t]))
  for (const name of names) {
    const scope = byName.get(name)?.scope
    assert(scope === null || scope === 'leads:read', `${name} vazou com escopo ${scope}`)
  }
  // Formato Tool do MCP: só name/description/inputSchema/annotations -- nada de path/scope internos.
  const leadsGet = listed.find((t) => t.name === 'dizpara_leads_get')!
  assertEquals(Object.keys(leadsGet).sort(), ['annotations', 'description', 'inputSchema', 'name'])
  assertEquals(leadsGet.inputSchema, byName.get('dizpara_leads_get')!.inputSchema)
  assertEquals(leadsGet.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: false })
})

Deno.test('tools/call de tool inexistente -> JSON-RPC error INVALID_PARAMS (nome de tool não é um parâmetro de protocolo válido)', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const gw = gateway(sb)
  const req = callTool('dizpara_nao_existe', {})
  const res = await gw(post(req))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.id, req.id)
  assertEquals(body.error?.code, INVALID_PARAMS)
  assertEquals(body.result, undefined)
  // name ausente / arguments que não é objeto: mesmo INVALID_PARAMS.
  for (const params of [{}, { name: 42 }, { name: 'dizpara_me_get', arguments: [1] }, { name: 'dizpara_me_get', arguments: 'x' }]) {
    const r = await rpcJson(await gw(post(rpc('tools/call', params))))
    assertEquals(r.error?.code, INVALID_PARAMS, JSON.stringify(params))
  }
  assertEquals(handlerRuns, 0)
})

Deno.test('tools/call sem o escopo da tool -> HTTP 200 + result.isError=true, NUNCA HTTP 403 cru (Review Focus #1)', async () => {
  handlerRuns = 0
  const { sb } = fakeSb({ validate: validMcp(['leads:read']) })
  const req = callTool('dizpara_things_delete', { id: 'x' })
  const res = await gateway(sb)(post(req))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.id, req.id)
  assertEquals(body.error, undefined)
  assertEquals(body.result?.isError, true)
  const error = toolText(body).error as { code: string; details: { required_scope: string } }
  assertEquals(error.code, 'insufficient_scope')
  assertEquals(error.details.required_scope, 'leads:delete')
  assertEquals(handlerRuns, 0)
})

Deno.test('tools/call com rate limit estourado -> HTTP 200 + result.isError=true com mensagem de rate limit (Review Focus #1)', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb({ rate: { allowed: false, limited_by: 'token', limit_value: 30, remaining: 0, reset_in_seconds: 42 } })
  const res = await gateway(sb)(post(callTool('dizpara_things_create', { name: 'Acme' })))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.result?.isError, true)
  const error = toolText(body).error as { code: string; message: string; details: { retry_after_seconds: number } }
  assertEquals(error.code, 'rate_limited')
  assertStringIncludes(error.message, '30 requisições de escrita')
  assertEquals(error.details.retry_after_seconds, 42)
  assertEquals(handlerRuns, 0)
  // Uma ÚNICA verificação de rate limit, na classe DA TOOL (write), igual a rota REST equivalente.
  const checks = calls.filter((c) => c.name === 'api_check_rate_limits')
  assertEquals(checks.length, 1)
  assertEquals(checks[0].args.p_token_key, `api:t:${TOKEN_ID}:write`)
  assert(!calls.some((c) => c.name === 'api_idempotency_begin'))
})

Deno.test('tools/call com sucesso -> HTTP 200 + result.content[0].text é JSON.stringify(data do handler), isError ausente', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)

  // Path param + query param chegam ao handler REST pelo ApiContext sintético.
  const getRes = await gw(post(callTool('dizpara_things_get', { id: 'abc', verbose: true })))
  assertEquals(getRes.status, 200)
  const getBody = await rpcJson(getRes)
  assertEquals(getBody.result?.isError, undefined)
  assertEquals((getBody.result?.content as Array<{ text: string }>)[0].text, JSON.stringify({ id: 'abc', verbose: 'true' }))

  // Corpo + auditoria atribuída ao dono do token + idempotência concluída.
  const createRes = await gw(post(callTool('dizpara_things_create', { name: 'Acme', tags: ['a'] })))
  const createBody = await rpcJson(createRes)
  assertEquals(createRes.status, 200)
  assertEquals('isError' in (createBody.result ?? {}), false)
  assertEquals((createBody.result?.content as Array<{ text: string }>)[0].text, JSON.stringify({ id: 'thing-1', name: 'Acme', tags: ['a'] }))
  assertEquals(handlerRuns, 2)
  const names = calls.map((c) => c.name)
  assert(names.indexOf('api_idempotency_begin') < names.indexOf('api_idempotency_complete'))
  assert(!names.includes('api_idempotency_release'))
  const audit = calls.find((c) => c.name === 'log_org_event')!
  assertEquals(audit.args.p_org_id, ORG)
  assertEquals(audit.args.p_actor_id, USER)
  assertEquals(audit.args.p_event_type, 'api_thing_created')
  assertEquals(audit.args.p_entity_name, 'Acme')
  assertEquals((audit.args.p_metadata as Record<string, unknown>).token_id, TOKEN_ID)

  // arguments é opcional na spec MCP: tool sem parâmetros chamada sem `arguments`.
  const meRes = await rpcJson(await gw(post(callTool('dizpara_me_get'))))
  assertEquals((meRes.result?.content as Array<{ text: string }>)[0].text, JSON.stringify({ org: ORG }))
})

Deno.test('tools/call cujo handler lança Error genérico -> result.isError=true com mensagem GENÉRICA + request_id, nunca a message crua (Review Focus #5)', async () => {
  const { sb, errorLog } = fakeSb()
  const res = await gateway(sb)(post(callTool('dizpara_boom', {})))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.result?.isError, true)
  const raw = JSON.stringify(body)
  assert(!raw.includes('SEGREDO-INTERNO'))
  assert(!raw.includes('tabela'))
  const error = toolText(body).error as { code: string; message: string; request_id: string }
  assertEquals(error.code, 'internal_error')
  assertEquals(error.request_id, res.headers.get('x-request-id'))
  assertEquals(errorLog.length, 1)
  const logged = errorLog[0] as { function_name: string; org_id: string }
  assertEquals(logged.function_name, 'mcp-v1')
  assertEquals(logged.org_id, ORG)
})

Deno.test('tools/call idempotente: dois calls idênticos (args em ordem de chave diferente) -> UM só handlerRuns (Review Focus #4)', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const first = await rpcJson(await gw(post(callTool('dizpara_things_create', { name: 'Acme', tags: ['x', 'y'] }))))
  const second = await rpcJson(await gw(post(callTool('dizpara_things_create', { tags: ['x', 'y'], name: 'Acme' }))))
  assertEquals(handlerRuns, 1)
  // O MESMO data da 1ª chamada, marcado como replay (achado I1): a execução nova não tem a marca.
  assertEquals(toolText(first), { id: 'thing-1', name: 'Acme', tags: ['x', 'y'] })
  assertEquals(toolText(second), { data: toolText(first), meta: { idempotent_replay: true } })
  assertEquals(second.result?.isError, undefined)
  assertEquals(calls.filter((c) => c.name === 'api_idempotency_complete').length, 1)
  // Replay não reexecuta a auditoria.
  assertEquals(calls.filter((c) => c.name === 'log_org_event').length, 1)
  // Argumentos DIFERENTES -> outra chamada de verdade.
  await gw(post(callTool('dizpara_things_create', { name: 'Outra', tags: ['x', 'y'] })))
  assertEquals(handlerRuns, 2)
})

Deno.test('mcp_enabled_for muda para false ENTRE duas chamadas da mesma conexão -> a segunda tools/call recusa (Review Focus #3)', async () => {
  handlerRuns = 0
  const { sb, state } = fakeSb()
  const gw = gateway(sb)
  const first = await gw(post(callTool('dizpara_things_get', { id: 'a' })))
  assertEquals(first.status, 200)
  assertEquals((await rpcJson(first)).result?.isError, undefined)
  assertEquals(handlerRuns, 1)

  state.mcpEnabled = false
  const second = await gw(post(callTool('dizpara_things_get', { id: 'a' })))
  assertEquals(second.status, 403)
  assertEquals(handlerRuns, 1)
  // Vale pra TODA requisição, não só tools/call.
  assertEquals((await gw(post(rpc('initialize', {})))).status, 403)
  assertEquals((await gw(post(rpc('tools/list')))).status, 403)
})

Deno.test('ping -> result vazio ({})', async () => {
  const { sb } = fakeSb()
  const req = rpc('ping')
  const res = await gateway(sb)(post(req))
  assertEquals(res.status, 200)
  assertEquals(await rpcJson(res), { jsonrpc: '2.0', id: req.id, result: {} })
})

Deno.test('notifications/initialized (sem id, é notification) -> HTTP 202 sem corpo, nunca uma resposta JSON-RPC (notification não tem resposta)', async () => {
  const { sb } = fakeSb()
  const res = await gateway(sb)(post({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  assertEquals(res.status, 202)
  assertEquals(await res.text(), '')
})

// ─── comportamentos adicionais (decisões de implementação, ver report da Task 5) ───

Deno.test('método HTTP diferente de POST (ex. GET, sonda de SSE) -> 405 com Allow, sem tocar o banco', async () => {
  const { sb, calls } = fakeSb()
  const res = await gateway(sb)(post(null, { method: 'GET' }))
  assertEquals(res.status, 405)
  assertEquals(res.headers.get('allow'), 'POST, OPTIONS')
  assertEquals(calls.length, 0)
})

Deno.test('mcp_enabled_for com erro de RPC -> nega (fail-closed) com 503 HTTP, igual às outras checagens de banco', async () => {
  handlerRuns = 0
  const { sb } = fakeSb({ mcpEnabled: 'rpc_error' })
  const res = await gateway(sb)(post(callTool('dizpara_things_get', { id: 'x' })))
  assertEquals(res.status, 503)
  assertEquals(handlerRuns, 0)
})

Deno.test('rate limit estourado FORA de tools/call (ex. tools/list) -> 429 HTTP puro com Retry-After (nenhuma tool identificada)', async () => {
  const { sb, calls } = fakeSb({ rate: { allowed: false, limited_by: 'org', limit_value: 60, remaining: 0, reset_in_seconds: 10 } })
  const res = await gateway(sb)(post(rpc('tools/list')))
  assertEquals(res.status, 429)
  assertEquals(res.headers.get('retry-after'), '10')
  const body = await res.json() as Record<string, unknown>
  assertEquals('jsonrpc' in body, false)
  assertEquals(calls.find((c) => c.name === 'api_check_rate_limits')?.args.p_token_key, `api:t:${TOKEN_ID}:read`)
})

Deno.test('toda requisição autenticada gasta rate limit, inclusive erro de protocolo (sem amplificação grátis de RPCs de auth)', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  await gw(post('{nao-e-json', { raw: true }))
  await gw(post(callTool('dizpara_nao_existe', {})))
  await gw(post(rpc('metodo/desconhecido')))
  const checks = calls.filter((c) => c.name === 'api_check_rate_limits')
  assertEquals(checks.length, 3)
  for (const c of checks) assertEquals(c.args.p_token_key, `api:t:${TOKEN_ID}:read`)
})

Deno.test('método JSON-RPC desconhecido -> METHOD_NOT_FOUND em HTTP 200', async () => {
  const { sb } = fakeSb()
  const req = rpc('sampling/createMessage')
  const res = await gateway(sb)(post(req))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.id, req.id)
  assertEquals(body.error?.code, METHOD_NOT_FOUND)
})

Deno.test('resources/list e prompts/list -> listas vazias', async () => {
  const { sb } = fakeSb()
  const gw = gateway(sb)
  assertEquals((await rpcJson(await gw(post(rpc('resources/list'))))).result, { resources: [] })
  assertEquals((await rpcJson(await gw(post(rpc('prompts/list'))))).result, { prompts: [] })
})

Deno.test('mensagem SEM id (notification) nunca executa tool, mesmo com method tools/call -> 202 sem corpo', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const res = await gateway(sb)(post({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'dizpara_things_get', arguments: { id: 'x' } } }))
  assertEquals(res.status, 202)
  assertEquals(await res.text(), '')
  assertEquals(handlerRuns, 0)
})

Deno.test('buildSyntheticContext lança ApiError DEPOIS do beginIdempotency (path param ausente) -> isError 400 e a chave é LIBERADA', async () => {
  handlerRuns = 0
  const { sb, calls, idem } = fakeSb()
  const res = await gateway(sb)(post(callTool('dizpara_things_run', {})))
  assertEquals(res.status, 200)
  const body = await rpcJson(res)
  assertEquals(body.result?.isError, true)
  assertEquals((toolText(body).error as { code: string }).code, 'invalid_request')
  const names = calls.map((c) => c.name)
  assert(names.indexOf('api_idempotency_begin') < names.indexOf('api_idempotency_release'))
  assert(!names.includes('api_idempotency_complete'))
  assertEquals(idem.size, 0)
  assertEquals(handlerRuns, 0)
})

Deno.test('handler que lança Error genérico com idempotência -> chave liberada (retry possível), nunca gravada como concluída', async () => {
  const boomRoutes = compileRoutes([
    defineRoute({
      method: 'POST', path: '/falha', scope: 'leads:write', rateClass: 'write', idempotency: 'required', summary: 'falha',
      handler: (ctx) => {
        ctx.audit({ action: 'x' })
        throw new Error('quebrou')
      },
    }),
  ])
  const falha = tool({ name: 'dizpara_falha', method: 'POST', path: '/falha', scope: 'leads:write', rateClass: 'write', idempotency: 'required' })
  const { sb, calls, idem } = fakeSb()
  const res = await createMcpGateway({ sb, routes: boomRoutes, tools: [falha], appSecret: APP_KEY, mcpBaseUrl: MCP_URL })(post(callTool('dizpara_falha', { a: 1 })))
  const body = await rpcJson(res)
  assertEquals(body.result?.isError, true)
  const names = calls.map((c) => c.name)
  assert(names.includes('api_idempotency_release'))
  assert(!names.includes('api_idempotency_complete'))
  assert(!names.includes('log_org_event'))
  assertEquals(idem.size, 0)
})

Deno.test('mesma _idempotency_key explícita com argumentos diferentes -> isError idempotency_key_reused (422), handler roda uma vez só', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const gw = gateway(sb)
  await gw(post(callTool('dizpara_things_create', { name: 'A', _idempotency_key: 'k-1' })))
  const res = await rpcJson(await gw(post(callTool('dizpara_things_create', { name: 'B', _idempotency_key: 'k-1' }))))
  assertEquals(res.result?.isError, true)
  assertEquals((toolText(res).error as { code: string }).code, 'idempotency_key_reused')
  assertEquals(handlerRuns, 1)
})

Deno.test('_idempotency_key explícita fora do formato -> isError invalid_request, sem chegar ao banco de idempotência', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb()
  const res = await rpcJson(await gateway(sb)(post(callTool('dizpara_things_create', { name: 'A', _idempotency_key: 'x'.repeat(300) }))))
  assertEquals(res.result?.isError, true)
  assertEquals((toolText(res).error as { code: string }).code, 'invalid_request')
  assert(!calls.some((c) => c.name === 'api_idempotency_begin'))
  assertEquals(handlerRuns, 0)
})

Deno.test('valor de :param que a normalização de URL transforma em OUTRA rota ("." / "..") -> isError invalid_request, nenhum handler roda', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const gw = gateway(sb)
  // "/v1/things/." vira "/v1/things/" (casaria POST /things, outra rota) e "/v1/things/.." vira "/v1/".
  for (const id of ['.', '..']) {
    const body = await rpcJson(await gw(post(callTool('dizpara_things_get', { id }))))
    assertEquals(body.result?.isError, true, id)
    assertEquals((toolText(body).error as { code: string }).code, 'invalid_request', id)
  }
  assertEquals(handlerRuns, 0)
})

// ─── correções da rodada de revisão da Task 5 (A, B, C) ─────────────────────

Deno.test('(A) tool de listagem REAL (dizpara_leads_list) -> meta.next_cursor/has_more chegam ao agente e o cursor volta na página seguinte', async () => {
  const leadsList = MCP_TOOLS.find((t) => t.name === 'dizpara_leads_list')!
  const nextCursor = encodeCursor('2026-10-01T12:00:00Z', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  const cursorsSeen: Array<string | null> = []
  // Mesmo método+caminho da rota real, com o MESMO helper `list()` que as rotas REST usam pra paginar.
  const listRoutes = compileRoutes([
    defineRoute({
      method: 'GET', path: '/leads', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'list',
      handler: (ctx) => {
        const cursor = ctx.query.get('cursor')
        cursorsSeen.push(cursor)
        return Promise.resolve(list([{ id: cursor ? 'lead-2' : 'lead-1' }], { nextCursor: cursor ? null : nextCursor }))
      },
    }),
  ])
  const { sb } = fakeSb()
  const gw = createMcpGateway({ sb, routes: listRoutes, tools: [leadsList], appSecret: APP_KEY, mcpBaseUrl: MCP_URL })

  const page1 = toolText(await rpcJson(await gw(post(callTool('dizpara_leads_list', { limit: 1 })))))
  assertEquals(page1, { data: [{ id: 'lead-1' }], meta: { has_more: true, next_cursor: nextCursor } })

  const meta = page1.meta as { next_cursor: string }
  const page2 = toolText(await rpcJson(await gw(post(callTool('dizpara_leads_list', { limit: 1, cursor: meta.next_cursor })))))
  assertEquals(page2, { data: [{ id: 'lead-2' }], meta: { has_more: false, next_cursor: null } })
  assertEquals(cursorsSeen, [null, nextCursor])
})

Deno.test('(B) duas conexões MCP DIFERENTES da mesma org, mesma tool "required" e mesmos args -> cada uma executa (sem replay cruzado); retry da mesma conexão segue deduplicado', async () => {
  handlerRuns = 0
  const { sb, state } = fakeSb()
  const gw = gateway(sb)
  const args = { name: 'Acme', tags: ['x'] }

  await gw(post(callTool('dizpara_things_create', args)))
  state.validate = { ...validMcp(['leads:read', 'leads:write']), token_id: '44444444-4444-4444-8444-444444444444' }
  await gw(post(callTool('dizpara_things_create', args)))
  assertEquals(handlerRuns, 2)

  // A segunda conexão repetindo a própria chamada: replay (não roda de novo).
  await gw(post(callTool('dizpara_things_create', { tags: ['x'], name: 'Acme' })))
  assertEquals(handlerRuns, 2)
})

Deno.test('(C) auditoria de tools/call marca transport="mcp" e o nome da tool, sem perder via="api" (selo da tela) nem os campos do handler', async () => {
  const { sb, calls } = fakeSb()
  await gateway(sb)(post(callTool('dizpara_things_create', { name: 'Acme' })))
  const audit = calls.find((c) => c.name === 'log_org_event')!
  const meta = audit.args.p_metadata as Record<string, unknown>
  assertEquals(meta.transport, 'mcp')
  assertEquals(meta.mcp_tool, 'dizpara_things_create')
  assertEquals(meta.via, 'api')
  assertEquals(meta.token_id, TOKEN_ID)
  assertEquals(meta.n, 1) // metadata do próprio handler preservado
  assertEquals(audit.args.p_event_type, 'api_thing_created')
})

Deno.test('arguments aninhados demais ou com Unicode inválido -> INVALID_PARAMS (mesma barreira de entrada da API REST)', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const gw = gateway(sb)
  let deep: unknown = 'fundo'
  for (let i = 0; i < 40; i++) deep = { n: deep }
  const fundo = await rpcJson(await gw(post(callTool('dizpara_things_create', { name: deep }))))
  assertEquals(fundo.error?.code, INVALID_PARAMS)
  const surrogate = await rpcJson(await gw(post(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dizpara_things_create","arguments":{"name":"\\ud800"}}}`, { raw: true })))
  assertEquals(surrogate.error?.code, INVALID_PARAMS)
  assertEquals(handlerRuns, 0)
})

// ─── Task 7: concorrência/idempotência/backpressure numa tool real (allRoutes de verdade) ───
//
// As 3 provas abaixo NÃO usam a tabela de rotas de brinquedo acima: `routes: compileRoutes(allRoutes)`
// e `tools: MCP_TOOLS` são EXATAMENTE o que `mcp-v1/index.ts` liga em produção -- o princípio "tools/call
// chama o MESMO handler REST" (cabeçalho do gateway.ts) só está provado de verdade testando contra as
// rotas reais, não um duplo fictício.

function realGateway(sb: unknown, now: () => number = () => FIXED_NOW) {
  return createMcpGateway({ sb, routes: compileRoutes(allRoutes), tools: MCP_TOOLS, appSecret: APP_KEY, mcpBaseUrl: MCP_URL, now })
}

/**
 * Troca fetch + SUPABASE_URL/SERVICE_ROLE_KEY pela duração de `run` (invokeSendFunction de
 * campaigns.ts chama send-* via fetch cru, como em campaigns.test.ts/withEdge). Devolve as URLs chamadas.
 */
async function withSendFunctionStub(run: (fetchUrls: string[]) => Promise<void>): Promise<void> {
  const originalFetch = globalThis.fetch
  const originalUrl = Deno.env.get('SUPABASE_URL')
  const originalKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  Deno.env.set('SUPABASE_URL', 'https://edge.test')
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-key-de-teste')
  const fetchUrls: string[] = []
  globalThis.fetch = ((input: RequestInfo | URL) => {
    fetchUrls.push(String(input))
    return Promise.resolve(
      new Response(JSON.stringify({ sent: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
  }) as typeof fetch
  try {
    await run(fetchUrls)
  } finally {
    globalThis.fetch = originalFetch
    if (originalUrl === undefined) Deno.env.delete('SUPABASE_URL')
    else Deno.env.set('SUPABASE_URL', originalUrl)
    if (originalKey === undefined) Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY')
    else Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', originalKey)
  }
}

Deno.test('(Task 7) tools/call dizpara_campaigns_dispatch duas vezes em sequência rápida -> a 2ª cai no mesmo 409 conflict que a API REST (takeDispatchLock herdado), como isError=true', async () => {
  const CAMPAIGN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const EMAIL_CONFIG_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  // ActionRow (campaigns.ts) + os campos extras que readCurrentState também lê -- um objeto
  // único serve às 3 consultas em `campaigns` da rota (carga, update de started_by, releitura).
  const campaignRow = {
    id: CAMPAIGN_ID, name: 'Campanha Real', channel: 'email', campaign_type: 'prospecting', status: 'rascunho',
    total_recipients: 10, whatsapp_instance_id: null, email_config_id: EMAIL_CONFIG_ID,
    pause_reason: null, sent_count: 0, failed_count: 0,
  }
  const { sb } = fakeSb({
    validate: validMcp(['campaigns:send']),
    tables: { profiles: { data: { role: 'owner' } }, campaigns: { data: campaignRow } },
  })
  const gw = realGateway(sb)

  // invokeSendFunction (campaigns.ts) chama send-whatsapp/send-email com a service key via fetch
  // cru: igual a campaigns.test.ts (withEdge), troca-se fetch + as env vars pela duração do teste.
  const originalFetch = globalThis.fetch
  const originalUrl = Deno.env.get('SUPABASE_URL')
  const originalKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  Deno.env.set('SUPABASE_URL', 'https://edge.test')
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-key-de-teste')
  const fetchUrls: string[] = []
  globalThis.fetch = ((input: RequestInfo | URL) => {
    fetchUrls.push(String(input))
    return Promise.resolve(
      new Response(JSON.stringify({ sent: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
  }) as typeof fetch

  try {
    // Chaves de idempotência EXPLÍCITAS e DIFERENTES: o ponto do teste é a trava de concorrência
    // da PRÓPRIA rota REST (check_rate_limit por campanha), não a dedupe de idempotência do MCP --
    // com a mesma chave a 2ª chamada seria um replay e nem chegaria a invocar o handler de novo.
    const first = await rpcJson(await gw(post(callTool('dizpara_campaigns_dispatch', { id: CAMPAIGN_ID, _idempotency_key: 'disp-1' }))))
    assertEquals(first.result?.isError, undefined, JSON.stringify(first))
    assertEquals(fetchUrls.length, 1)
    assertStringIncludes(fetchUrls[0], '/functions/v1/send-email')

    const second = await rpcJson(await gw(post(callTool('dizpara_campaigns_dispatch', { id: CAMPAIGN_ID, _idempotency_key: 'disp-2' }))))
    assertEquals(second.result?.isError, true)
    const error = toolText(second).error as { code: string; message: string }
    assertEquals(error.code, 'conflict')
    assertStringIncludes(error.message, 'disparada')
    // A 2ª chamada nem chega a invocar a Edge Function de novo -- a trava de 30s da ROTA (não do
    // MCP) barrou antes: exatamente o que evita nascer 2 cadeias de lotes (comentário de campaigns.ts).
    assertEquals(fetchUrls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (originalUrl === undefined) Deno.env.delete('SUPABASE_URL')
    else Deno.env.set('SUPABASE_URL', originalUrl)
    if (originalKey === undefined) Deno.env.delete('SUPABASE_SERVICE_ROLE_KEY')
    else Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', originalKey)
  }
})

Deno.test('(Task 7) tools/call dizpara_leads_delete sem o escopo leads:delete -> isError=true, NUNCA chega a tocar a tabela leads (fakeSb sem handler de delete gravado, calls não registra DELETE)', async () => {
  const LEAD_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const { sb, dbCalls } = fakeSb({ validate: validMcp(['leads:read']) })
  const res = await rpcJson(await realGateway(sb)(post(callTool('dizpara_leads_delete', { id: LEAD_ID }))))
  assertEquals(res.result?.isError, true)
  const error = toolText(res).error as { code: string; details: { required_scope: string } }
  assertEquals(error.code, 'insufficient_scope')
  assertEquals(error.details.required_scope, 'leads:delete')
  // O gate de escopo (visibleTools, executeTool) roda ANTES de qualquer handler.handler(ctx):
  // nenhuma chamada a .from('leads') -- muito menos um .delete() -- pode ter acontecido.
  assertEquals(dbCalls.filter((c) => c.table === 'leads').length, 0)
})

Deno.test('(Task 7) rajada de 10 tools/call de dizpara_leads_get (classe read) além do limite por minuto do plano -> as excedentes voltam isError=true com rate_limited, a conexão nunca é bloqueada globalmente (as de outras tools continuam passando)', async () => {
  const LEAD_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  // lead_score presente pra ser realista com dizpara_leads_set_score (POST /leads/:id/score):
  // a mesma linha persistente serve loadVisibleLead E readPublicLead das duas tools reais.
  const leadRow = { id: LEAD_ID, name: 'Lead Teste', status: 'novo', lead_score: 20 }
  const readKey = `api:t:${TOKEN_ID}:read`
  const { sb } = fakeSb({
    validate: validMcp(['leads:read', 'leads:write']),
    tables: { leads: { data: leadRow }, lead_favorites: { data: [] } },
    // Orçamento de 5 chamadas de leitura por minuto pro token: os 10 tools/call da rajada
    // excedem o dobro do plano -- exatamente o cenário de backpressure real.
    rateBudget: { [readKey]: 5 },
  })
  const gw = realGateway(sb)

  const results: RpcBody[] = []
  for (let i = 0; i < 10; i++) {
    results.push(await rpcJson(await gw(post(callTool('dizpara_leads_get', { id: LEAD_ID })))))
  }
  const allowed = results.filter((r) => r.result?.isError !== true)
  const blocked = results.filter((r) => r.result?.isError === true)
  assertEquals(allowed.length, 5)
  assertEquals(blocked.length, 5)
  // As permitidas de fato rodaram o handler REAL (GET /leads/:id), não só "não foram barradas".
  assertEquals((toolText(allowed[0]) as Record<string, unknown>).id, LEAD_ID)
  for (const r of blocked) {
    const error = toolText(r).error as { code: string; message: string; details: { retry_after_seconds: number } }
    assertEquals(error.code, 'rate_limited')
    assertStringIncludes(error.message, 'leitura')
    assertEquals(error.details.retry_after_seconds, 42)
  }

  // A conexão NÃO fica travada globalmente: outra tool, de OUTRA classe (write), continua
  // passando -- o orçamento esgotado é só o da classe 'read' deste token.
  const other = await rpcJson(await gw(post(callTool('dizpara_leads_set_score', { id: LEAD_ID, operation: 'set', delta: 42 }))))
  assertEquals(other.result?.isError, undefined, JSON.stringify(other))
})

// ─── revisão final da branch: I1 (janela da chave derivada) e I2 (catálogo x rota viva) ───

Deno.test('(I1) tool "required" sem chave explícita: mesma janela -> replay marcado meta.idempotent_replay; depois da janela de 5 min -> o handler RODA DE NOVO (chave nova)', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb()
  let clock = FIXED_NOW
  const gw = gateway(sb, tools, () => clock)
  const args = { name: 'Acme', tags: ['x'] }

  const first = await rpcJson(await gw(post(callTool('dizpara_things_create', args))))
  assertEquals(handlerRuns, 1)
  assertEquals(toolText(first), { id: 'thing-1', name: 'Acme', tags: ['x'] })

  // Retry da MESMA tentativa, segundos depois: replay (não reexecuta), e o agente vê que é replay.
  clock = FIXED_NOW + 20_000
  const retry = await rpcJson(await gw(post(callTool('dizpara_things_create', { tags: ['x'], name: 'Acme' }))))
  assertEquals(handlerRuns, 1)
  assertEquals(toolText(retry), { data: toolText(first), meta: { idempotent_replay: true } })

  // A MESMA chamada depois da janela: execução nova de verdade, sem a marca de replay.
  clock = FIXED_NOW + DERIVED_IDEMPOTENCY_WINDOW_MS
  const later = await rpcJson(await gw(post(callTool('dizpara_things_create', args))))
  assertEquals(handlerRuns, 2)
  assertEquals(toolText(later), { id: 'thing-1', name: 'Acme', tags: ['x'] })
  assertEquals(later.result?.isError, undefined)
  // Duas reservas de chave distintas no banco de idempotência (uma por janela), ambas concluídas.
  const begins = calls.filter((c) => c.name === 'api_idempotency_begin').map((c) => c.args.p_key)
  assertEquals(begins.length, 3)
  assertEquals(begins[0], begins[1])
  assert(begins[2] !== begins[0])
  assertEquals(calls.filter((c) => c.name === 'api_idempotency_complete').length, 2)
})

Deno.test('(I1) cenário real da revisão: dizpara_campaigns_dispatch -> (restart devolve a campanha a rascunho) -> dispatch de novo, mesmos args, 6 min depois -> executa o handler REAL de novo, nunca o 202 guardado como "sucesso"', async () => {
  const CAMPAIGN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const campaignRow = {
    id: CAMPAIGN_ID, name: 'Campanha Real', channel: 'email', campaign_type: 'prospecting', status: 'rascunho',
    total_recipients: 10, whatsapp_instance_id: null, email_config_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    pause_reason: null, sent_count: 0, failed_count: 0,
  }
  const { sb, dispatchLocks } = fakeSb({
    validate: validMcp(['campaigns:send']),
    tables: { profiles: { data: { role: 'owner' } }, campaigns: { data: campaignRow } },
  })
  let clock = FIXED_NOW
  const gw = realGateway(sb, () => clock)

  await withSendFunctionStub(async (fetchUrls) => {
    // Sem `_idempotency_key`: a chave é DERIVADA (dispatch é 'required') -- exatamente o caso do achado.
    const first = await rpcJson(await gw(post(callTool('dizpara_campaigns_dispatch', { id: CAMPAIGN_ID }))))
    assertEquals(first.result?.isError, undefined, JSON.stringify(first))
    assertEquals(fetchUrls.length, 1)
    assertEquals('idempotent_replay' in ((toolText(first).meta as Record<string, unknown> | undefined) ?? {}), false)

    // Retry imediato (mesma janela): replay explícito -- nenhum envio novo, e o agente SABE que é replay.
    const retry = await rpcJson(await gw(post(callTool('dizpara_campaigns_dispatch', { id: CAMPAIGN_ID }))))
    assertEquals(fetchUrls.length, 1)
    assertEquals((toolText(retry).meta as Record<string, unknown>).idempotent_replay, true)

    // A campanha pausou/falhou, o agente chamou dizpara_campaigns_restart (volta a rascunho, simulado
    // pela linha da tabela que segue 'rascunho') e a trava de 30s da rota já expirou (6 min depois).
    dispatchLocks.clear()
    clock = FIXED_NOW + 6 * 60 * 1000
    const again = await rpcJson(await gw(post(callTool('dizpara_campaigns_dispatch', { id: CAMPAIGN_ID }))))
    assertEquals(again.result?.isError, undefined, JSON.stringify(again))
    // O handler REAL rodou de novo: um segundo disparo de verdade para send-email.
    assertEquals(fetchUrls.length, 2)
    assertStringIncludes(fetchUrls[1], '/functions/v1/send-email')
    assertEquals('idempotent_replay' in ((toolText(again).meta as Record<string, unknown> | undefined) ?? {}), false)
  })
})

Deno.test('(I2) createMcpGateway com tool cujo escopo diverge da rota viva -> lança NA CONSTRUÇÃO (síncrono), com mensagem nomeando a tool e o campo', () => {
  const { sb } = fakeSb()
  // A rota de brinquedo POST /things exige leads:write; o "catálogo velho" diz leads:read.
  const stale = tool({
    name: 'dizpara_things_create', method: 'POST', path: '/things', category: 'write', scope: 'leads:read',
    rateClass: 'write', idempotency: 'required', bodyParams: ['name', 'tags'],
  })
  const err = assertThrows(() => createMcpGateway({ sb, routes, tools: [stale], appSecret: APP_KEY, mcpBaseUrl: MCP_URL }), Error)
  assertStringIncludes(err.message, 'dizpara_things_create (POST /things): scope do catálogo = "leads:read", da rota = "leads:write"')
})

Deno.test('(I2) o catálogo REAL (MCP_TOOLS) com a tabela REAL (allRoutes) -- o que mcp-v1/index.ts liga no boot -- constrói sem divergência e atende', async () => {
  const { sb } = fakeSb({ validate: validMcp(['leads:read']) })
  const res = await realGateway(sb)(post(rpc('ping')))
  assertEquals(res.status, 200)
})

// ─── revisão final da branch: achados Minor (M1, M3, M4, M6) ───────────────

const ALL_SCOPES = [
  'leads:read', 'leads:write', 'leads:delete', 'leads:capture', 'campaigns:read', 'campaigns:write', 'campaigns:send',
  'forms:read', 'forms:write', 'forms:submit', 'pipeline:read', 'pipeline:write', 'groups:read', 'groups:write',
  'smartlists:read', 'smartlists:write', 'tags:read', 'tags:write', 'whatsapp:read', 'email:read', 'templates:read', 'org:read', 'analytics:read', 'webhooks:manage',
  'automations:read', 'automations:write',
]

Deno.test('(M1) tools/list anuncia as anotações de toolAnnotations: apagar tag/formulário/grupo é destrutivo, GET de webhook é somente-leitura', async () => {
  const { sb } = fakeSb({ validate: validMcp(ALL_SCOPES) })
  const listed = (await rpcJson(await realGateway(sb)(post(rpc('tools/list'))))).result?.tools as Array<Record<string, unknown>>
  assertEquals(listed.length, MCP_TOOLS.length)
  const annotations = new Map(listed.map((t) => [t.name as string, t.annotations as Record<string, boolean>]))
  for (const name of ['dizpara_tags_delete', 'dizpara_forms_delete', 'dizpara_groups_delete', 'dizpara_campaigns_restart', 'dizpara_leads_replace_tags']) {
    assertEquals(annotations.get(name)?.destructiveHint, true, name)
  }
  assertEquals(annotations.get('dizpara_webhooks_endpoints_list'), { readOnlyHint: true, destructiveHint: false, idempotentHint: false })
})

Deno.test('(M3) corpo grande demais (413) gasta UMA unidade "read" de rate limit e sai com os headers X-RateLimit-*', async () => {
  const { sb, calls } = fakeSb()
  const res = await gateway(sb)(post('x'.repeat(1_048_577), { raw: true }))
  assertEquals(res.status, 413)
  assertEquals(((await res.json()) as { error: { code: string } }).error.code, 'payload_too_large')
  const checks = calls.filter((c) => c.name === 'api_check_rate_limits')
  assertEquals(checks.length, 1)
  assertEquals(checks[0].args.p_token_key, `api:t:${TOKEN_ID}:read`)
  assertEquals(res.headers.get('x-ratelimit-remaining'), '99')
})

Deno.test('(M3) rajada de corpos grandes com o rate limit esgotado -> 429 (o limite vence o 413): um Bearer válido não dispara as RPCs de auth sem limite', async () => {
  const { sb } = fakeSb({ rateBudget: { [`api:t:${TOKEN_ID}:read`]: 2 } })
  const gw = gateway(sb)
  const statuses: number[] = []
  for (let i = 0; i < 4; i++) statuses.push((await gw(post('x'.repeat(1_048_577), { raw: true }))).status)
  assertEquals(statuses, [413, 413, 429, 429])
})

/** Roda `run` capturando o que o gateway manda pro console.warn (o log de atenção). */
async function captureWarn(run: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
  const original = console.warn
  const lines: Array<Record<string, unknown>> = []
  console.warn = (msg: unknown) => {
    lines.push(JSON.parse(String(msg)) as Record<string, unknown>)
  }
  try {
    await run()
  } finally {
    console.warn = original
  }
  return lines
}

Deno.test('(M4a) falha de tool com status 429/5xx (isError dentro de HTTP 200) aparece no log de atenção, com tool_error_status; 403 de escopo não', async () => {
  const limited = fakeSb({ rate: { allowed: false, limited_by: 'token', limit_value: 30, remaining: 0, reset_in_seconds: 42 } })
  const limitedLog = await captureWarn(async () => {
    const res = await gateway(limited.sb)(post(callTool('dizpara_things_create', { name: 'Acme' })))
    assertEquals(res.status, 200)
  })
  assertEquals(limitedLog.length, 1)
  assertEquals(limitedLog[0].status, 200)
  assertEquals(limitedLog[0].tool_error_status, 429)
  assertEquals(limitedLog[0].rpc, 'tools/call dizpara_things_create')

  const boom = fakeSb()
  const boomLog = await captureWarn(async () => {
    await gateway(boom.sb)(post(callTool('dizpara_boom', {})))
  })
  assertEquals(boomLog.map((l) => l.tool_error_status), [500])

  const noScope = fakeSb({ validate: validMcp(['leads:read']) })
  const scopeLog = await captureWarn(async () => {
    await gateway(noScope.sb)(post(callTool('dizpara_things_delete', { id: 'x' })))
  })
  assertEquals(scopeLog, [])
})

Deno.test('(M4b) todo erro de tool (escopo, rate limit, validação) carrega error.request_id = X-Request-Id, como toda resposta de erro da API REST', async () => {
  const cases: Array<[ReturnType<typeof fakeSb>, Record<string, unknown>]> = [
    [fakeSb({ validate: validMcp(['leads:read']) }), callTool('dizpara_things_delete', { id: 'x' })],
    [fakeSb({ rate: { allowed: false, limited_by: 'token', limit_value: 30, remaining: 0, reset_in_seconds: 42 } }), callTool('dizpara_things_create', { name: 'A' })],
    [fakeSb(), callTool('dizpara_things_run', {})],
  ]
  for (const [fake, req] of cases) {
    const res = await gateway(fake.sb)(post(req))
    const body = await rpcJson(res)
    assertEquals(body.result?.isError, true)
    const error = toolText(body).error as { request_id: string }
    assert(error.request_id.startsWith('req_'))
    assertEquals(error.request_id, res.headers.get('x-request-id'))
  }
})

Deno.test('(M6) Origin de fora do app -> 403 HTTP puro sem tocar o banco; Origin do app ou ausente -> passa', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const withOrigin = (origin: string) => {
    const req = post(rpc('ping'))
    req.headers.set('origin', origin)
    return req
  }
  for (const evil of ['https://evil.example', 'null', 'http://localhost:5173', 'https://dizpara.com.evil.example', '']) {
    const res = await gw(withOrigin(evil))
    assertEquals(res.status, 403, evil)
    const body = await res.json() as Record<string, unknown>
    assertEquals('jsonrpc' in body, false)
    assertEquals((body.error as { code: string }).code, 'forbidden')
  }
  assertEquals(calls.length, 0)

  for (const origin of ['https://dizpara.com', 'https://www.dizpara.com', 'https://dizpara.com.br', 'https://www.dizpara.com.br', 'https://app.dizpara.com']) {
    assertEquals((await gw(withOrigin(origin))).status, 200, origin)
    // Paridade com a allowlist do app (_shared/cors.ts): corsApp ecoa exatamente as origens que aceita.
    assertEquals(corsApp(withOrigin(origin))['Access-Control-Allow-Origin'], origin, origin)
  }
  // Cliente MCP servidor-a-servidor (sem Origin): segue funcionando, é o caso normal.
  assertEquals((await gw(post(rpc('ping')))).status, 200)
})

// ─── LOW da revisão final: handler que DEVOLVE (não lança) um ApiResult não-2xx ───

Deno.test('(LOW) handler devolve ApiResult não-2xx -> isError no MESMO formato {error:{code,message,details,request_id}}, chave liberada, sem auditoria; 5xx entra no log de atenção', async () => {
  const statusRoutes = compileRoutes([
    defineRoute({
      method: 'POST', path: '/recusa', scope: 'leads:write', rateClass: 'write', idempotency: 'required', summary: 'recusa',
      handler: (ctx) => {
        ctx.audit({ action: 'nao_deveria_gravar' })
        return Promise.resolve({ status: 409, data: { motivo: 'estado inválido' } })
      },
    }),
    defineRoute({
      method: 'POST', path: '/indisponivel', scope: 'leads:write', rateClass: 'write', idempotency: 'none', summary: 'indisponivel',
      handler: () => Promise.resolve({ status: 503, data: null }),
    }),
  ])
  const statusTools = [
    tool({ name: 'dizpara_recusa', method: 'POST', path: '/recusa', scope: 'leads:write', rateClass: 'write', idempotency: 'required' }),
    tool({ name: 'dizpara_indisponivel', method: 'POST', path: '/indisponivel', scope: 'leads:write', rateClass: 'write' }),
  ]
  const { sb, calls, idem } = fakeSb()
  const gw = createMcpGateway({ sb, routes: statusRoutes, tools: statusTools, appSecret: APP_KEY, mcpBaseUrl: MCP_URL, now: () => FIXED_NOW })

  const res = await gw(post(callTool('dizpara_recusa', { a: 1 })))
  const body = await rpcJson(res)
  assertEquals(body.result?.isError, true)
  assertEquals(toolText(body), {
    error: {
      code: 'unexpected_status',
      message: 'A operação não foi concluída (a rota respondeu com status 409).',
      details: { status: 409, data: { motivo: 'estado inválido' } },
      request_id: res.headers.get('x-request-id'),
    },
  })
  const names = calls.map((c) => c.name)
  assert(names.includes('api_idempotency_release'))
  assert(!names.includes('api_idempotency_complete'))
  assert(!names.includes('log_org_event'))
  assertEquals(idem.size, 0)

  const warned = await captureWarn(async () => {
    const r = await rpcJson(await gw(post(callTool('dizpara_indisponivel', {}))))
    assertEquals((toolText(r).error as { details: unknown }).details, { status: 503 })
  })
  assertEquals(warned.map((l) => l.tool_error_status), [503])
})

// ─── Task 3 (OAuth 2.1, plano 2026-10-21-mcp-server-plan-3-oauth.md): desvio por path em
// gateway.ts intercepta /oauth/* e /.well-known/* ANTES do pipeline JSON-RPC (method!==POST->405,
// Bearer, validate_api_token) -- mas DEPOIS da chave de borda, que continua obrigatória pra
// QUALQUER path (Global Constraints do plano). A matriz completa de comportamento OAuth (DCR,
// authorize, token, revoke, well-known) está em oauth.test.ts; aqui só se prova a FIAÇÃO.

Deno.test('(OAuth) rota /.well-known/* exige x-app-key (401 ANTES do despacho OAuth), mas funciona sem Bearer nenhum e sem tocar validate_api_token/check_subscription_active/mcp_enabled_for', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)

  const semChave = await gw(oauthReq('/.well-known/oauth-protected-resource', { key: null }))
  assertEquals(semChave.status, 401)
  assertEquals(calls.length, 0)

  const res = await gw(oauthReq('/.well-known/oauth-protected-resource'))
  assertEquals(res.status, 200)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.resource, MCP_URL)
  assertEquals(body.authorization_servers, [MCP_URL])
  assert(!calls.some((c) => ['validate_api_token', 'check_subscription_active', 'mcp_enabled_for'].includes(c.name)))
})

Deno.test('(OAuth) POST /oauth/register funciona sem Authorization (DCR é aberto por design) e nunca passa por extractBearerToken/authenticateToken', async () => {
  const { sb, calls } = fakeSb()
  const res = await gateway(sb)(oauthReq('/oauth/register', {
    method: 'POST',
    body: { client_name: 'Cliente de teste', redirect_uris: ['https://example.com/callback'] },
  }))
  assertEquals(res.status, 201)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.token_endpoint_auth_method, 'none')
  assert(!calls.some((c) => c.name === 'validate_api_token'))
})

Deno.test('(OAuth) GET /oauth/authorize NÃO cai no 405 "method_not_allowed" do pipeline JSON-RPC (que só aceita POST) -- isOAuthPath intercepta antes', async () => {
  const { sb } = fakeSb()
  const challenge = 'a'.repeat(43)
  const query = `client_id=x&redirect_uri=https%3A%2F%2Fexample.com%2Fcb&code_challenge=${challenge}&code_challenge_method=S256&resource=https%3A%2F%2Fmcp.test`
  const res = await gateway(sb)(oauthReq(`/oauth/authorize?${query}`))
  // client_id "x" não existe -> erro de validação OAuth (400, formato {error,error_description}),
  // nunca o 405 de method_not_allowed do JSON-RPC (que só aceitaria POST).
  assertEquals(res.status, 400)
  const body = await res.json() as Record<string, unknown>
  assertEquals('jsonrpc' in body, false)
  assertEquals('data' in body, false) // nunca o envelope {data,error,meta} da API REST
  assertEquals(body.error, 'invalid_request')
})

Deno.test('(OAuth) ainda exige x-app-key em /oauth/register e /oauth/authorize (401 ANTES de chegar no despacho OAuth)', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const semChaveRegister = await gw(oauthReq('/oauth/register', { key: null, method: 'POST', body: { client_name: 'X', redirect_uris: ['https://x.example/cb'] } }))
  assertEquals(semChaveRegister.status, 401)
  const semChaveAuthorize = await gw(oauthReq('/oauth/authorize?client_id=x', { key: null }))
  assertEquals(semChaveAuthorize.status, 401)
  assertEquals(calls.length, 0)
})

// ─── Achado Important #1 (revisão final de segurança do Plano 3/N): CORS nos endpoints OAuth --
// assertAllowedOrigin NUNCA roda pros 6 paths OAuth/.well-known, e o preflight (OPTIONS) deles
// devolve os headers Access-Control-Allow-* de verdade (não só `Allow`, como o resto do gateway).

Deno.test('(OAuth, Important #1) Origin de um cliente de TERCEIRO (ex. https://claude.ai) NUNCA e bloqueado num path OAuth -- chega ao despacho normalmente, mesmo sendo a MESMA origem que o resto do gateway rejeitaria (sem regressao do achado M6)', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)
  const thirdPartyOrigin = 'https://claude.ai'
  const withOrigin = (req: Request) => {
    req.headers.set('origin', thirdPartyOrigin)
    return req
  }

  // .well-known: GET, sem auth nenhuma -- Origin de terceiro passa direto, sem 403.
  const wellKnown = await gw(withOrigin(oauthReq('/.well-known/oauth-protected-resource')))
  assertEquals(wellKnown.status, 200)
  assert(!calls.some((c) => c.name === 'validate_api_token'))

  // /oauth/register (POST, DCR aberto) com a MESMA origem de terceiro -- 201, nunca 403.
  const registerRes = await gw(withOrigin(oauthReq('/oauth/register', {
    method: 'POST',
    body: { client_name: 'Claude', redirect_uris: ['https://claude.ai/cb'] },
  })))
  assertEquals(registerRes.status, 201)

  // Confirma que o RESTO do pipeline (JSON-RPC normal, fora de OAuth) continua recusando essa
  // MESMA origem exatamente como antes (M6) -- a mudança é só pros 6 paths OAuth.
  const pingRejeitado = await gw(withOrigin(post(rpc('ping'))))
  assertEquals(pingRejeitado.status, 403)
  const body = await pingRejeitado.json() as Record<string, unknown>
  assertEquals((body.error as { code: string }).code, 'forbidden')
})

Deno.test('(OAuth, Important #1) OPTIONS num path OAuth devolve CORS de preflight de verdade (Access-Control-Allow-Origin/Methods/Headers), sem tocar o banco nem exigir x-app-key; preflight do resto do gateway continua so com Allow', async () => {
  const { sb, calls } = fakeSb()
  const gw = gateway(sb)

  const oauthPreflight = await gw(oauthReq('/oauth/token', { method: 'OPTIONS', key: null }))
  assertEquals(oauthPreflight.status, 204)
  assertEquals(oauthPreflight.headers.get('access-control-allow-origin'), '*')
  assertStringIncludes(oauthPreflight.headers.get('access-control-allow-methods') ?? '', 'POST')
  assertStringIncludes(oauthPreflight.headers.get('access-control-allow-headers') ?? '', 'Content-Type')
  assertStringIncludes(oauthPreflight.headers.get('access-control-allow-headers') ?? '', 'Authorization')
  assertEquals(calls.length, 0) // preflight nunca toca o banco, nem exige a chave de borda

  // Preflight do resto do gateway (JSON-RPC) continua intocado: só Allow, sem CORS nenhum.
  const jsonRpcPreflight = await gw(post(null, { method: 'OPTIONS', key: null, auth: null }))
  assertEquals(jsonRpcPreflight.status, 204)
  assertEquals(jsonRpcPreflight.headers.get('access-control-allow-origin'), null)
  assertStringIncludes(jsonRpcPreflight.headers.get('allow') ?? '', 'POST')
})
