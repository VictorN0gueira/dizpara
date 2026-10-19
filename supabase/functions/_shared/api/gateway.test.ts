// Testa a ORDEM de segurança do pipeline do gateway, sem rede: cliente supabase
// falso (registra cada chamada) + rotas de teste.

import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { createGateway } from './gateway.ts'
import { compileRoutes } from './router.ts'
import { created, ok } from './http.ts'
import { assertCanExportLeads, defineRoute } from './types.ts'

const APP_KEY = 'edge-secret-test'
const TOKEN = 'dzp_live_' + 'a'.repeat(64)
const ORG = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const TOKEN_ID = '33333333-3333-4333-8333-333333333333'

interface FakeOpts {
  validate?: unknown
  subscription?: string
  rate?: { allowed: boolean; limited_by: string | null; limit_value: number; remaining: number; reset_in_seconds: number }
  idem?: unknown
}

function fakeSb(opts: FakeOpts = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const errorLog: unknown[] = []
  const sb = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      calls.push({ name, args })
      switch (name) {
        case 'validate_api_token':
          return Promise.resolve({
            data: opts.validate ?? {
              valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
              scopes: ['leads:read', 'leads:write'], plan: 'pro',
            },
            error: null,
          })
        case 'check_subscription_active':
          return Promise.resolve({ data: opts.subscription ?? 'ok', error: null })
        case 'api_rate_limit_per_minute':
          return Promise.resolve({ data: 100, error: null })
        case 'api_check_rate_limits':
          return Promise.resolve({
            data: [opts.rate ?? { allowed: true, limited_by: null, limit_value: 100, remaining: 99, reset_in_seconds: 60 }],
            error: null,
          })
        case 'api_idempotency_begin':
          return Promise.resolve({ data: opts.idem ?? { state: 'new' }, error: null })
        default:
          return Promise.resolve({ data: null, error: null })
      }
    },
    from(table: string) {
      return { insert: (row: unknown) => { if (table === 'platform_error_log') errorLog.push(row); return Promise.resolve({ error: null }) } }
    },
  }
  return { sb, calls, errorLog }
}

let handlerRuns = 0
const routes = compileRoutes([
  defineRoute({
    method: 'GET', path: '/ping', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'ping',
    handler: () => { handlerRuns++; return Promise.resolve(ok({ pong: true })) },
  }),
  defineRoute({
    method: 'GET', path: '/open', scope: null, rateClass: 'read', idempotency: 'none', summary: 'open',
    handler: () => Promise.resolve(ok({ open: true })),
  }),
  defineRoute({
    method: 'GET', path: '/admin-only', scope: 'webhooks:manage', rateClass: 'read', idempotency: 'none', summary: 'admin',
    handler: () => { handlerRuns++; return Promise.resolve(ok({})) },
  }),
  defineRoute({
    method: 'POST', path: '/things', scope: 'leads:write', rateClass: 'write', idempotency: 'required', summary: 'create',
    handler: async (ctx) => {
      handlerRuns++
      const body = await ctx.body()
      ctx.audit({ action: 'thing_created', entityName: String(body.name ?? ''), metadata: { n: 1 } })
      return created({ id: 'thing-1' })
    },
  }),
  defineRoute({
    method: 'GET', path: '/boom', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'boom',
    handler: () => { throw new Error('SEGREDO-INTERNO tabela leads coluna x') },
  }),
])

function req(path: string, init: RequestInit & { key?: string | null; auth?: string | null } = {}): Request {
  const headers = new Headers(init.headers)
  if (init.key !== null) headers.set('x-app-key', init.key ?? APP_KEY)
  if (init.auth !== null) headers.set('authorization', init.auth ?? `Bearer ${TOKEN}`)
  return new Request(`https://api.dizpara.com/functions/v1/api-v1${path}`, { ...init, headers })
}

async function json(res: Response) {
  return await res.json() as { data: unknown; error: { code: string; message: string; details?: unknown } | null; meta: Record<string, unknown> }
}

Deno.test('OPTIONS responde 204 sem exigir auth nem tocar o banco', async () => {
  const { sb, calls } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping', { method: 'OPTIONS', key: null, auth: null }))
  assertEquals(res.status, 204)
  assertEquals(calls.length, 0)
})

Deno.test('sem x-app-key (ou errado) -> 401 e NENHUMA chamada ao banco', async () => {
  const { sb, calls } = fakeSb()
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const semChave = await gw(req('/ping', { key: null }))
  assertEquals(semChave.status, 401)
  const chaveErrada = await gw(req('/ping', { key: 'outra' }))
  assertEquals(chaveErrada.status, 401)
  assertEquals(calls.length, 0)
})

Deno.test('APP_AUTH_SECRET vazio no ambiente nega TUDO (fail-closed)', async () => {
  const { sb } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: '' })(req('/ping', { key: '' }))
  assertEquals(res.status, 401)
})

Deno.test('rota inexistente -> 404 e método errado -> 405 com Allow, sem tocar o banco', async () => {
  const { sb, calls } = fakeSb()
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const r404 = await gw(req('/nao-existe'))
  assertEquals(r404.status, 404)
  const r405 = await gw(req('/ping', { method: 'DELETE' }))
  assertEquals(r405.status, 405)
  assertEquals(r405.headers.get('allow'), 'GET')
  assertEquals(calls.length, 0)
})

Deno.test('prefixos de infraestrutura (/functions/v1/api-v1, /v1) são aceitos', async () => {
  const { sb } = fakeSb()
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const viaV1 = await gw(new Request('https://api.dizpara.com/v1/open', { headers: { 'x-app-key': APP_KEY, authorization: `Bearer ${TOKEN}` } }))
  assertEquals(viaV1.status, 200)
})

Deno.test('sem Authorization, ou token malformado -> 401 com WWW-Authenticate e SEM RPC', async () => {
  const { sb, calls } = fakeSb()
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const semAuth = await gw(req('/ping', { auth: null }))
  assertEquals(semAuth.status, 401)
  assertStringIncludes(semAuth.headers.get('www-authenticate') ?? '', 'Bearer')
  const malformado = await gw(req('/ping', { auth: 'Bearer lixo' }))
  assertEquals(malformado.status, 401)
  const outroEsquema = await gw(req('/ping', { auth: `Basic ${TOKEN}` }))
  assertEquals(outroEsquema.status, 401)
  assertEquals(calls.length, 0)
})

Deno.test('token válido no formato mas rejeitado pelo banco -> 401 com a MESMA mensagem do malformado', async () => {
  const { sb } = fakeSb({ validate: { valid: false } })
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const rejeitado = await json(await gw(req('/ping')))
  const malformado = await json(await gw(req('/ping', { auth: 'Bearer dzp_live_curto' })))
  assertEquals(rejeitado.error?.message, malformado.error?.message)
})

Deno.test('token acima do limite de tokens do plano (downgrade) -> 402 plan_limit_reached com orientação; a rota nem roda', async () => {
  handlerRuns = 0
  const { sb } = fakeSb({ validate: { valid: false, kind: 'api', reason: 'plan_token_limit', limit: 2 } })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping'))
  assertEquals(res.status, 402)
  const body = await json(res)
  assertEquals(body.error?.code, 'plan_limit_reached')
  assertStringIncludes(body.error?.message ?? '', '2 token')
  assertStringIncludes(body.error?.message ?? '', 'mais antigos')
  assertEquals(body.error?.details, { reason: 'api_tokens_over_plan_limit', limit: 2 })
  assertEquals(handlerRuns, 0)
})

Deno.test('assinatura inativa -> 403 subscription_inactive, e a rota nem roda', async () => {
  handlerRuns = 0
  const { sb } = fakeSb({ subscription: 'payment_overdue' })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping'))
  assertEquals(res.status, 403)
  assertEquals((await json(res)).error?.code, 'subscription_inactive')
  assertEquals(handlerRuns, 0)
})

Deno.test('rate limit estourado -> 429 com Retry-After e headers X-RateLimit-*, handler não roda', async () => {
  handlerRuns = 0
  const { sb } = fakeSb({ rate: { allowed: false, limited_by: 'token', limit_value: 30, remaining: 0, reset_in_seconds: 42 } })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping'))
  assertEquals(res.status, 429)
  assertEquals(res.headers.get('retry-after'), '42')
  assertEquals(res.headers.get('x-ratelimit-limit'), '30')
  assertEquals((await json(res)).error?.code, 'rate_limited')
  assertEquals(handlerRuns, 0)
})

Deno.test('rate limit por ORG tem mensagem própria', async () => {
  const { sb } = fakeSb({ rate: { allowed: false, limited_by: 'org', limit_value: 60, remaining: 0, reset_in_seconds: 10 } })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping'))
  assertEquals(res.status, 429)
  assertStringIncludes((await json(res)).error?.message ?? '', 'organização')
})

Deno.test('escopo ausente no token -> 403 insufficient_scope e o handler NÃO roda', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/admin-only'))
  assertEquals(res.status, 403)
  const body = await json(res)
  assertEquals(body.error?.code, 'insufficient_scope')
  assertEquals((body.error?.details as { required_scope: string }).required_scope, 'webhooks:manage')
  assertEquals(handlerRuns, 0)
})

Deno.test('rota com scope null aceita qualquer token válido', async () => {
  const { sb } = fakeSb({ validate: { valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER, scopes: ['org:read'], plan: 'basico' } })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/open'))
  assertEquals(res.status, 200)
})

Deno.test('sucesso: envelope {data, error:null, meta.request_id} + headers X-RateLimit e X-Request-Id', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/ping'))
  assertEquals(res.status, 200)
  const body = await json(res)
  assertEquals(body.data, { pong: true })
  assertEquals(body.error, null)
  assert(String(body.meta.request_id).startsWith('req_'))
  assertEquals(res.headers.get('x-request-id'), body.meta.request_id)
  assertEquals(res.headers.get('x-ratelimit-remaining'), '99')
  assertEquals(res.headers.get('cache-control'), 'no-store')
})

Deno.test('rota idempotency=required sem header -> 400 idempotency_key_required', async () => {
  handlerRuns = 0
  const { sb } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/things', { method: 'POST', body: '{"name":"x"}' }))
  assertEquals(res.status, 400)
  assertEquals((await json(res)).error?.code, 'idempotency_key_required')
  assertEquals(handlerRuns, 0)
})

Deno.test('POST com Idempotency-Key: begin -> handler -> complete + auditoria atribuída ao DONO do token', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(
    req('/things', { method: 'POST', body: '{"name":"Acme"}', headers: { 'idempotency-key': 'k-123' } }),
  )
  assertEquals(res.status, 201)
  assertEquals(handlerRuns, 1)
  const names = calls.map((c) => c.name)
  assert(names.indexOf('api_idempotency_begin') < names.indexOf('api_idempotency_complete'))
  const audit = calls.find((c) => c.name === 'log_org_event')!
  assertEquals(audit.args.p_org_id, ORG)
  assertEquals(audit.args.p_actor_id, USER)
  assertEquals(audit.args.p_event_type, 'api_thing_created')
  assertEquals(audit.args.p_entity_name, 'Acme')
  const meta = audit.args.p_metadata as Record<string, unknown>
  assertEquals(meta.token_id, TOKEN_ID)
  assertEquals(meta.via, 'api')
  assert(String(meta.request_id).startsWith('req_'))
})

Deno.test('replay de Idempotency-Key devolve a resposta guardada SEM executar o handler', async () => {
  handlerRuns = 0
  const { sb, calls } = fakeSb({ idem: { state: 'replay', status: 201, body: { data: { id: 'thing-1' }, meta: null } } })
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(
    req('/things', { method: 'POST', body: '{"name":"Acme"}', headers: { 'idempotency-key': 'k-123' } }),
  )
  assertEquals(res.status, 201)
  assertEquals(res.headers.get('idempotent-replay'), 'true')
  assertEquals((await json(res)).data, { id: 'thing-1' })
  assertEquals(handlerRuns, 0)
  assertEquals(calls.some((c) => c.name === 'log_org_event'), false)
})

Deno.test('mesma Idempotency-Key com corpo diferente -> 422; ainda em andamento -> 409', async () => {
  const mk = (state: string) => createGateway({ sb: fakeSb({ idem: { state } }).sb, routes, appSecret: APP_KEY })
  const init = { method: 'POST', body: '{"name":"x"}', headers: { 'idempotency-key': 'k' } }
  assertEquals((await mk('mismatch')(req('/things', init))).status, 422)
  assertEquals((await mk('in_progress')(req('/things', init))).status, 409)
})

Deno.test('handler que falha libera a Idempotency-Key e NÃO grava auditoria', async () => {
  const { sb, calls } = fakeSb()
  const falha = compileRoutes([
    defineRoute({
      method: 'POST', path: '/falha', scope: 'leads:write', rateClass: 'write', idempotency: 'optional', summary: 'falha',
      handler: (ctx) => { ctx.audit({ action: 'x' }); throw new Error('quebrou') },
    }),
  ])
  const res = await createGateway({ sb, routes: falha, appSecret: APP_KEY })(
    req('/falha', { method: 'POST', body: '{}', headers: { 'idempotency-key': 'k-9' } }),
  )
  assertEquals(res.status, 500)
  const names = calls.map((c) => c.name)
  assert(names.includes('api_idempotency_release'))
  assert(!names.includes('api_idempotency_complete'))
  assert(!names.includes('log_org_event'))
})

Deno.test('erro inesperado -> 500 genérico, SEM vazar a mensagem interna, e vai pro platform_error_log', async () => {
  const { sb, errorLog } = fakeSb()
  const res = await createGateway({ sb, routes, appSecret: APP_KEY })(req('/boom'))
  assertEquals(res.status, 500)
  const text = JSON.stringify(await json(res))
  assert(!text.includes('SEGREDO-INTERNO'))
  assert(!text.includes('tabela'))
  assertEquals(errorLog.length, 1)
})

Deno.test('JSON inválido -> 400; corpo acima do teto -> 413', async () => {
  const { sb } = fakeSb()
  const gw = createGateway({ sb, routes, appSecret: APP_KEY })
  const invalido = await gw(req('/things', { method: 'POST', body: '{nao-e-json', headers: { 'idempotency-key': 'k-1' } }))
  assertEquals(invalido.status, 400)
  const grande = await gw(req('/things', {
    method: 'POST', body: JSON.stringify({ name: 'x'.repeat(1_100_000) }), headers: { 'idempotency-key': 'k-2' },
  }))
  assertEquals(grande.status, 413)
})

// ─── can_export_leads (migration 579) ────────────────────────────────────────
// O gateway repassa a permissão de exportar leads do dono do token (validate_api_token)
// pro handler, FAIL-CLOSED: só `true` literal libera a listagem em massa.

const exportRoutes = compileRoutes([
  defineRoute({
    method: 'GET', path: '/bulk', scope: 'leads:read', rateClass: 'read', idempotency: 'none', summary: 'bulk',
    handler: (ctx) => {
      assertCanExportLeads(ctx)
      return Promise.resolve(ok({ rows: 1 }))
    },
  }),
])

const validWith = (extra: Record<string, unknown>) => ({
  valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER, scopes: ['leads:read'], plan: 'pro', ...extra,
})

Deno.test('can_export_leads=true -> a listagem em massa passa', async () => {
  const { sb } = fakeSb({ validate: validWith({ can_export_leads: true }) })
  const res = await createGateway({ sb, routes: exportRoutes, appSecret: APP_KEY })(req('/bulk'))
  assertEquals(res.status, 200)
})

Deno.test('can_export_leads=false -> 403 forbidden com required_permission, e a resposta não leva dado nenhum', async () => {
  const { sb } = fakeSb({ validate: validWith({ can_export_leads: false }) })
  const res = await createGateway({ sb, routes: exportRoutes, appSecret: APP_KEY })(req('/bulk'))
  assertEquals(res.status, 403)
  const body = await json(res)
  assertEquals(body.error?.code, 'forbidden')
  assertEquals((body.error?.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(body.data, null)
})

Deno.test('can_export_leads ausente (banco sem a 579) ou com valor estranho -> nega (fail-closed)', async () => {
  for (const extra of [{}, { can_export_leads: null }, { can_export_leads: 'true' }, { can_export_leads: 1 }]) {
    const { sb } = fakeSb({ validate: validWith(extra) })
    const res = await createGateway({ sb, routes: exportRoutes, appSecret: APP_KEY })(req('/bulk'))
    assertEquals(res.status, 403, JSON.stringify(extra))
  }
})
