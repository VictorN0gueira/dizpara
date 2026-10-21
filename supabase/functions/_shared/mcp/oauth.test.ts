// Testa o despacho OAuth 2.1 do gateway MCP (oauth.ts) sem rede: fakeSb registra cada chamada e
// devolve respostas configuráveis pra `register_mcp_oauth_client`/`redeem_mcp_authorization_code`/
// `redeem_mcp_refresh_token`/`revoke_mcp_oauth_token` e pra leitura de `mcp_oauth_clients`.
//
// A fiação em gateway.ts (desvio por path ANTES do pipeline JSON-RPC, exigindo x-app-key mas
// NUNCA Bearer) é testada em gateway.test.ts, não aqui -- handleOAuthRoute nos testes ACIMA nem
// recebe appSecret. O fluxo fim a fim (register -> authorize -> token -> tools/call -> refresh ->
// reuso) contra o gateway REAL (createMcpGateway) é a seção "Task 6" no fim deste arquivo, com um
// SEGUNDO fakeSb dedicado (fakeE2eGateway) que também simula validate_api_token/
// check_subscription_active/mcp_enabled_for/api_check_rate_limits -- RPCs que os testes acima,
// por chamarem handleOAuthRoute isolado, nunca tocam.

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { ok } from '../api/http.ts'
import { compileRoutes } from '../api/router.ts'
import { defineRoute } from '../api/types.ts'
import { createMcpGateway } from './gateway.ts'
import { handleOAuthRoute, isOAuthPath } from './oauth.ts'
import type { McpToolDef } from './tools.generated.ts'

const APP_BASE = 'https://mcp.dizpara.com/v1'
const CLIENT_ID = 'mcp_client_abc123'
const REDIRECT_URI = 'https://client.example.com/callback'
const CODE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'

const TOKEN_SUCCESS = {
  access_token: 'dzp_mcp_' + 'a'.repeat(64),
  token_type: 'bearer',
  expires_in: 86400,
  refresh_token: 'dzp_mcp_rt_' + 'b'.repeat(64),
  scope: 'leads:read',
}

// ─── cliente supabase falso ──────────────────────────────────────────────────

// NOTA: `unknown | T` colapsaria pra `unknown` (unknown absorve qualquer outro membro de uma
// union) e a tipagem contextual do parâmetro da arrow function nos call sites se perderia (TS7006,
// implicit any) -- por isso o tipo da função devolve um objeto, nunca `unknown`.
type RpcResultOrResolver = Record<string, unknown> | ((args: Record<string, unknown>) => Record<string, unknown>)

interface FakeOauthOpts {
  clients?: Record<string, string[]>
  registerError?: { message: string; code?: string } | null
  redeemCodeResult?: RpcResultOrResolver
  redeemRefreshResult?: RpcResultOrResolver
  revokeError?: { message: string } | null
  rpcInfraError?: { message: string } | null
  /**
   * Teto de chamadas PERMITIDAS por chave de `check_rate_limit` (`mcp_oauth_token:<client_id>` /
   * `mcp_oauth_authorize:<client_id>`) antes de recusar -- simula o contador atômico real
   * (migration 116). Chave ausente aqui = sempre permitido (comportamento normal de QUALQUER
   * teste que não seja sobre rate limit -- sem isso, todo teste de /oauth/authorize e /oauth/token
   * já existente quebraria, já que `check_rate_limit` nem era chamado antes desta rodada).
   */
  rateLimitBudget?: Record<string, number>
}

function fakeSb(opts: FakeOauthOpts = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const rateLimitCounts = new Map<string, number>()
  const sb = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      calls.push({ name, args })
      switch (name) {
        case 'check_rate_limit': {
          if (opts.rpcInfraError) return Promise.resolve({ data: null, error: opts.rpcInfraError })
          const key = String(args.p_key)
          const budget = opts.rateLimitBudget?.[key]
          if (budget === undefined) return Promise.resolve({ data: true, error: null })
          const count = (rateLimitCounts.get(key) ?? 0) + 1
          rateLimitCounts.set(key, count)
          return Promise.resolve({ data: count <= budget, error: null })
        }
        case 'register_mcp_oauth_client':
          if (opts.rpcInfraError) return Promise.resolve({ data: null, error: opts.rpcInfraError })
          if (opts.registerError) return Promise.resolve({ data: null, error: opts.registerError })
          return Promise.resolve({
            data: {
              client_id: CLIENT_ID,
              client_name: args.p_client_name,
              redirect_uris: args.p_redirect_uris,
              token_endpoint_auth_method: 'none',
            },
            error: null,
          })
        case 'redeem_mcp_authorization_code': {
          if (opts.rpcInfraError) return Promise.resolve({ data: null, error: opts.rpcInfraError })
          const resolver = opts.redeemCodeResult ?? { error: 'invalid_grant' }
          const result = typeof resolver === 'function' ? resolver(args) : resolver
          return Promise.resolve({ data: result, error: null })
        }
        case 'redeem_mcp_refresh_token': {
          if (opts.rpcInfraError) return Promise.resolve({ data: null, error: opts.rpcInfraError })
          const resolver = opts.redeemRefreshResult ?? { error: 'invalid_grant' }
          const result = typeof resolver === 'function' ? resolver(args) : resolver
          return Promise.resolve({ data: result, error: null })
        }
        case 'revoke_mcp_oauth_token':
          if (opts.rpcInfraError) return Promise.resolve({ data: null, error: opts.rpcInfraError })
          if (opts.revokeError) return Promise.resolve({ data: null, error: opts.revokeError })
          return Promise.resolve({ data: null, error: null })
        default:
          return Promise.resolve({ data: null, error: null })
      }
    },
    from(table: string) {
      if (table !== 'mcp_oauth_clients') throw new Error(`fakeSb (oauth.test.ts): tabela inesperada: ${table}`)
      return {
        select: (_cols: string) => ({
          eq: (_col: string, value: string) => ({
            maybeSingle: () => {
              const uris = opts.clients?.[value]
              return Promise.resolve({ data: uris ? { redirect_uris: uris } : null, error: null })
            },
          }),
        }),
      }
    },
  }
  return { sb, calls }
}

// ─── helpers de requisição ────────────────────────────────────────────────────

interface CallInit {
  method?: string
  body?: unknown
  contentType?: string
  /** Headers extras (ex. `cf-connecting-ip`, pro rate limit por IP de /oauth/register). */
  headers?: Record<string, string>
}

function call(sb: unknown, path: string, init: CallInit = {}): Promise<Response> {
  const full = `${APP_BASE}${path}`
  const url = new URL(full)
  const headers = new Headers(init.headers)
  if (init.body !== undefined) headers.set('content-type', init.contentType ?? 'application/json')
  const req = new Request(full, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  })
  return handleOAuthRoute(sb, req, url, APP_BASE)
}

function authorizeQuery(overrides: Record<string, string | null> = {}): string {
  const params: Record<string, string> = {
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_challenge: CODE_CHALLENGE,
    code_challenge_method: 'S256',
    resource: 'https://mcp.dizpara.com',
    state: 'xyz-state',
    scope: 'leads:read',
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete params[key]
    else params[key] = value
  }
  return new URLSearchParams(params).toString()
}

// ─── isOAuthPath ──────────────────────────────────────────────────────────────

Deno.test('isOAuthPath: reconhece os 6 paths OAuth/.well-known, com ou sem prefixo /functions/v1/mcp-v1 (ou /v1)', () => {
  const paths = [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server',
    '/oauth/register',
    '/oauth/authorize',
    '/oauth/token',
    '/oauth/revoke',
  ]
  for (const p of paths) {
    assert(isOAuthPath(p), p)
    assert(isOAuthPath(`/functions/v1/mcp-v1${p}`), p)
    assert(isOAuthPath(`/v1${p}`), p)
    assert(isOAuthPath(`${p}/`), p) // barra final tolerada, igual ao normalizePath do gateway REST
  }
})

Deno.test('isOAuthPath: NAO reconhece a raiz "/" (path do JSON-RPC principal) nem um path OAuth desconhecido', () => {
  assert(!isOAuthPath('/'))
  assert(!isOAuthPath('/functions/v1/mcp-v1'))
  assert(!isOAuthPath('/functions/v1/mcp-v1/'))
  assert(!isOAuthPath('/oauth/outro-qualquer'))
  assert(!isOAuthPath('/.well-known/outro'))
})

// ─── .well-known ──────────────────────────────────────────────────────────────

Deno.test('GET /.well-known/oauth-protected-resource -> 200 JSON com resource=mcpBaseUrl e authorization_servers=[mcpBaseUrl]', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/.well-known/oauth-protected-resource')
  assertEquals(res.status, 200)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.resource, APP_BASE)
  assertEquals(body.authorization_servers, [APP_BASE])
  assertEquals(calls.length, 0)
})

Deno.test('GET /.well-known/oauth-authorization-server -> 200 JSON com os campos do RFC 8414', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/.well-known/oauth-authorization-server')
  assertEquals(res.status, 200)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.issuer, APP_BASE)
  assertEquals(body.authorization_endpoint, `${APP_BASE}/oauth/authorize`)
  assertEquals(body.token_endpoint, `${APP_BASE}/oauth/token`)
  assertEquals(body.revocation_endpoint, `${APP_BASE}/oauth/revoke`)
  assertEquals(body.registration_endpoint, `${APP_BASE}/oauth/register`)
  assertEquals(body.code_challenge_methods_supported, ['S256'])
  assertEquals(body.token_endpoint_auth_methods_supported, ['none'])
  const grants = body.grant_types_supported as string[]
  assert(grants.includes('authorization_code'))
  assert(grants.includes('refresh_token'))
})

Deno.test('POST em qualquer .well-known -> 405 (cada rota valida o proprio metodo)', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/.well-known/oauth-authorization-server', { method: 'POST', body: {} })
  assertEquals(res.status, 405)
  assertEquals(res.headers.get('allow'), 'GET')
})

// ─── /oauth/register (DCR) ────────────────────────────────────────────────────

Deno.test('POST /oauth/register com redirect_uris validos -> 201 JSON {client_id, client_name, redirect_uris, token_endpoint_auth_method:"none"}', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'Claude', redirect_uris: [REDIRECT_URI] } })
  assertEquals(res.status, 201)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.client_name, 'Claude')
  assertEquals(body.redirect_uris, [REDIRECT_URI])
  assertEquals(body.token_endpoint_auth_method, 'none')
  assert(typeof body.client_id === 'string')
  // Desde a rodada de rate limit por IP (Minor, revisão final de segurança), o rate limit por IP
  // (check_rate_limit) roda ANTES da RPC de registro -- a ordem importa, nunca o inverso.
  assertEquals(calls, [
    { name: 'check_rate_limit', args: { p_key: 'mcp_oauth_register_ip:unknown', p_max: 5, p_window_seconds: 3600 } },
    { name: 'register_mcp_oauth_client', args: { p_client_name: 'Claude', p_redirect_uris: [REDIRECT_URI] } },
  ])
})

Deno.test('POST /oauth/register com redirect_uri invalido (recusado pela RPC) -> 400 {error:"invalid_client_metadata"}', async () => {
  const { sb } = fakeSb({ registerError: { message: 'redirect_uri inválido: javascript:alert(1)', code: 'P0001' } })
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'Claude', redirect_uris: ['javascript:alert(1)'] } })
  assertEquals(res.status, 400)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.error, 'invalid_client_metadata')
  assert(typeof body.error_description === 'string')
})

Deno.test('POST /oauth/register sem client_name ou sem redirect_uris -> 400 invalid_client_metadata SEM chamar a RPC', async () => {
  const { sb, calls } = fakeSb()
  const semNome = await call(sb, '/oauth/register', { method: 'POST', body: { redirect_uris: [REDIRECT_URI] } })
  assertEquals(semNome.status, 400)
  const semUris = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [] } })
  assertEquals(semUris.status, 400)
  const urisNaoString = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [1, 2] } })
  assertEquals(urisNaoString.status, 400)
  for (const res of [semNome, semUris, urisNaoString]) {
    assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_client_metadata')
  }
  assertEquals(calls.length, 0)
})

Deno.test('POST /oauth/register com corpo que nao e JSON valido -> 400 invalid_client_metadata', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/register', { method: 'POST', body: '{nao-e-json' })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_client_metadata')
  assertEquals(calls.length, 0)
})

Deno.test('POST /oauth/register com rate limit estourado (ERRCODE 54000) -> 429, nao 400', async () => {
  const { sb } = fakeSb({ registerError: { message: 'Muitas tentativas de registro de cliente. Tente novamente mais tarde.', code: '54000' } })
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } })
  assertEquals(res.status, 429)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_client_metadata')
})

Deno.test('POST /oauth/register com erro de INFRA na RPC (SQLSTATE que NAO e 54000 nem P0001) -> 503 server_error, NUNCA 400 invalid_client_metadata', async () => {
  // '08006' (connection_failure): um SQLSTATE real de infra, nunca gerado pelas validações de
  // negócio de register_mcp_oauth_client (que usam '54000' pro rate limit e o padrão 'P0001' pra
  // todo o resto, migration 620) -- distingue "metadado do client está errado" de "o banco caiu".
  const { sb } = fakeSb({ registerError: { message: 'conexão com o banco falhou', code: '08006' } })
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } })
  assertEquals(res.status, 503)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.error, 'server_error')
  // Nunca ecoa a message bruta da RPC pro cliente (poderia citar detalhe interno de conexão/banco).
  assert(!JSON.stringify(body).includes('conexão com o banco falhou'))
})

// ─── GET /oauth/authorize ──────────────────────────────────────────────────────

Deno.test('GET /oauth/authorize com params validos, SEM Bearer -> redireciona (302) para <frontend>/mcp/autorizar com os MESMOS params na query, incluindo scope e state', async () => {
  const { sb, calls } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(res.status, 302)
  const location = new URL(res.headers.get('location')!)
  // Fallback de frontendBaseUrl() (sem APP_URL configurada no ambiente de teste): o domínio REAL do
  // app (dizpara.com) -- NUNCA app.dizpara.com, que não existe/não resolve por DNS (achado ao vivo
  // do deploy do Bloco 10 da Fase 3, docs/runbooks/deploy-frontend-easypanel.md:38; app.dizpara.com
  // só existe na allowlist de CORS, defensivo/legado, nunca foi o domínio real do app).
  assertEquals(`${location.origin}${location.pathname}`, 'https://dizpara.com/mcp/autorizar')
  assertEquals(location.searchParams.get('client_id'), CLIENT_ID)
  assertEquals(location.searchParams.get('redirect_uri'), REDIRECT_URI)
  assertEquals(location.searchParams.get('code_challenge'), CODE_CHALLENGE)
  assertEquals(location.searchParams.get('code_challenge_method'), 'S256')
  assertEquals(location.searchParams.get('resource'), 'https://mcp.dizpara.com')
  assertEquals(location.searchParams.get('state'), 'xyz-state')
  assertEquals(location.searchParams.get('scope'), 'leads:read')
  assert(!calls.some((c) => c.name === 'validate_api_token'))
})

Deno.test('GET /oauth/authorize respeita APP_URL quando configurada (mesmo padrão de create-checkout-session/create-portal-session, docs/ENV.md)', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const original = Deno.env.get('APP_URL')
  Deno.env.set('APP_URL', 'https://app-de-teste.example')
  try {
    const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
    assertEquals(res.status, 302)
    const location = new URL(res.headers.get('location')!)
    assertEquals(`${location.origin}${location.pathname}`, 'https://app-de-teste.example/mcp/autorizar')
  } finally {
    if (original === undefined) Deno.env.delete('APP_URL')
    else Deno.env.set('APP_URL', original)
  }
})

Deno.test('GET /oauth/authorize sem scope/state (opcionais) -> redireciona sem esses params na query', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery({ scope: null, state: null })}`)
  assertEquals(res.status, 302)
  const location = new URL(res.headers.get('location')!)
  assertEquals(location.searchParams.get('scope'), null)
  assertEquals(location.searchParams.get('state'), null)
})

Deno.test('GET /oauth/authorize com redirect_uri que NAO bate com o client registrado -> NUNCA redireciona (erro JSON, nao 302) -- Open Redirect', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: ['https://outro-destino.example/cb'] } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(res.status, 400)
  assertEquals(res.headers.get('location'), null)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_request')
})

Deno.test('GET /oauth/authorize com client_id desconhecido -> NUNCA redireciona', async () => {
  const { sb } = fakeSb({ clients: {} })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(res.status, 400)
  assertEquals(res.headers.get('location'), null)
})

Deno.test('GET /oauth/authorize com code_challenge_method != S256 ou ausente -> erro, nao redireciona', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const plain = await call(sb, `/oauth/authorize?${authorizeQuery({ code_challenge_method: 'plain' })}`)
  assertEquals(plain.status, 400)
  assertEquals(plain.headers.get('location'), null)
  const ausente = await call(sb, `/oauth/authorize?${authorizeQuery({ code_challenge_method: null })}`)
  assertEquals(ausente.status, 400)
  assertEquals(ausente.headers.get('location'), null)
  const semChallenge = await call(sb, `/oauth/authorize?${authorizeQuery({ code_challenge: null })}`)
  assertEquals(semChallenge.status, 400)
})

Deno.test('GET /oauth/authorize sem resource -> erro, nao redireciona (RFC 8707 obrigatorio)', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery({ resource: null })}`)
  assertEquals(res.status, 400)
  assertEquals(res.headers.get('location'), null)
})

Deno.test('GET /oauth/authorize sem client_id ou sem redirect_uri -> 400 JSON, nunca redireciona', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const semClient = await call(sb, `/oauth/authorize?${authorizeQuery({ client_id: null })}`)
  assertEquals(semClient.status, 400)
  assertEquals(semClient.headers.get('location'), null)
  const semRedirect = await call(sb, `/oauth/authorize?${authorizeQuery({ redirect_uri: null })}`)
  assertEquals(semRedirect.status, 400)
  assertEquals(semRedirect.headers.get('location'), null)
})

Deno.test('GET /oauth/authorize com response_type diferente de "code" -> erro, nao redireciona', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}&response_type=token`)
  assertEquals(res.status, 400)
  assertEquals(res.headers.get('location'), null)
})

Deno.test('POST /oauth/authorize -> 405 (so GET)', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`, { method: 'POST', body: {} })
  assertEquals(res.status, 405)
})

Deno.test('GET /oauth/authorize com client_id estourando o rate limit -> 429 {error:"slow_down"} com Retry-After, NUNCA redireciona (Important, revisao de seguranca 2026-10-21)', async () => {
  const key = `mcp_oauth_authorize:${CLIENT_ID}`
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] }, rateLimitBudget: { [key]: 1 } })
  const first = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(first.status, 302)
  const second = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(second.status, 429)
  assertEquals(second.headers.get('location'), null)
  const body = await second.json() as Record<string, unknown>
  assertEquals(body.error, 'slow_down')
  assertEquals(second.headers.get('retry-after'), String(5 * 60))
})

Deno.test('GET /oauth/authorize com client_id DESCONHECIDO nunca chama check_rate_limit (confirma client antes de gastar a chave de rate limit)', async () => {
  const { sb, calls } = fakeSb({ clients: {} })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(res.status, 400)
  assert(!calls.some((c) => c.name === 'check_rate_limit'))
})

Deno.test('GET /oauth/authorize com erro de INFRA no check_rate_limit -> 503 server_error (fail-closed)', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] }, rpcInfraError: { message: 'contador fora do ar' } })
  const res = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(res.status, 503)
  assertEquals((await res.json() as Record<string, unknown>).error, 'server_error')
})

// ─── POST /oauth/token ─────────────────────────────────────────────────────────

Deno.test('POST /oauth/token grant_type=authorization_code com code/code_verifier/client_id/redirect_uri/resource corretos -> 200 {access_token, token_type:"bearer", expires_in, refresh_token, scope}', async () => {
  const { sb, calls } = fakeSb({ redeemCodeResult: TOKEN_SUCCESS })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code',
      code: 'codigo-de-autorizacao',
      code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      resource: 'https://mcp.dizpara.com',
    },
  })
  assertEquals(res.status, 200)
  assertEquals(await res.json(), TOKEN_SUCCESS)
  const rpcCall = calls.find((c) => c.name === 'redeem_mcp_authorization_code')!
  assertEquals(rpcCall.args.p_code, 'codigo-de-autorizacao')
  assertEquals(rpcCall.args.p_client_id, CLIENT_ID)
  assertEquals(rpcCall.args.p_redirect_uri, REDIRECT_URI)
  assertEquals(rpcCall.args.p_resource, 'https://mcp.dizpara.com')
})

Deno.test('POST /oauth/token com code_verifier errado -> 400 {error:"invalid_grant"} (Review Focus #1)', async () => {
  const { sb } = fakeSb({ redeemCodeResult: { error: 'invalid_grant' } })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code', code: 'codigo', code_verifier: 'verifier-errado-com-43-ou-mais-caracteres-aqui',
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'https://mcp.dizpara.com',
    },
  })
  assertEquals(res.status, 400)
  const body = await res.json() as Record<string, unknown>
  assertEquals(body.error, 'invalid_grant')
  // A mensagem NUNCA revela qual campo bateu errado (genérica, igual pra qualquer causa).
  assert(!JSON.stringify(body).toLowerCase().includes('verifier incorreto'))
})

Deno.test('POST /oauth/token com redirect_uri diferente do usado em /oauth/authorize -> 400 invalid_grant (Review Focus #2)', async () => {
  const { sb } = fakeSb({
    redeemCodeResult: (args) => (args.p_redirect_uri === REDIRECT_URI ? TOKEN_SUCCESS : { error: 'invalid_grant' }),
  })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code', code: 'codigo', code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
      client_id: CLIENT_ID, redirect_uri: 'https://outro-destino.example/cb', resource: 'https://mcp.dizpara.com',
    },
  })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_grant')
})

Deno.test('POST /oauth/token grant_type=authorization_code sem resource -> 400 invalid_request (RFC 8707), sem chamar redeem_mcp_authorization_code', async () => {
  const { sb, calls } = fakeSb({ redeemCodeResult: TOKEN_SUCCESS })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code', code: 'codigo', code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI,
    },
  })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_request')
  // client_id está presente (só resource falta) -- a checagem de rate limit por client_id roda
  // ANTES do grant handler validar os campos obrigatórios, então ela SIM chama check_rate_limit;
  // o que este teste garante é que a RPC de troca de verdade (redeem_mcp_authorization_code) nunca
  // é alcançada com um corpo incompleto.
  assert(!calls.some((c) => c.name === 'redeem_mcp_authorization_code'))
})

Deno.test('POST /oauth/token grant_type=refresh_token com refresh_token valido -> 200 novo access_token+refresh_token', async () => {
  const { sb, calls } = fakeSb({ redeemRefreshResult: TOKEN_SUCCESS })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: { grant_type: 'refresh_token', refresh_token: 'dzp_mcp_rt_valido', client_id: CLIENT_ID },
  })
  assertEquals(res.status, 200)
  assertEquals(await res.json(), TOKEN_SUCCESS)
  const rpcCall = calls.find((c) => c.name === 'redeem_mcp_refresh_token')!
  assertEquals(rpcCall.args.p_refresh_token, 'dzp_mcp_rt_valido')
  assertEquals(rpcCall.args.p_client_id, CLIENT_ID)
})

Deno.test('POST /oauth/token grant_type=refresh_token com refresh_token ja rotacionado (replay) -> 400 invalid_grant (Review Focus #4)', async () => {
  const { sb } = fakeSb({ redeemRefreshResult: { error: 'invalid_grant' } })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: { grant_type: 'refresh_token', refresh_token: 'dzp_mcp_rt_ja_usado', client_id: CLIENT_ID },
  })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_grant')
})

Deno.test('POST /oauth/token grant_type nao suportado -> 400 {error:"unsupported_grant_type"}', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/oauth/token', { method: 'POST', body: { grant_type: 'client_credentials' } })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'unsupported_grant_type')
})

Deno.test('POST /oauth/token sem grant_type nenhum -> 400 unsupported_grant_type', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/oauth/token', { method: 'POST', body: {} })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'unsupported_grant_type')
})

Deno.test('POST /oauth/token com erro de INFRA na RPC (nao de negocio) -> 503, nunca invalid_grant', async () => {
  const { sb } = fakeSb({ rpcInfraError: { message: 'conexão perdida com o banco' } })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code', code: 'c', code_verifier: 'v'.repeat(45),
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'r',
    },
  })
  assertEquals(res.status, 503)
  assertEquals((await res.json() as Record<string, unknown>).error, 'server_error')
})

Deno.test('POST /oauth/token aceita application/x-www-form-urlencoded (formato PRIMARIO, RFC 6749 §3.2), nao so JSON', async () => {
  const { sb } = fakeSb({ redeemCodeResult: TOKEN_SUCCESS })
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: 'codigo',
    code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    resource: 'https://mcp.dizpara.com',
  }).toString()
  const res = await call(sb, '/oauth/token', { method: 'POST', body, contentType: 'application/x-www-form-urlencoded' })
  assertEquals(res.status, 200)
  assertEquals(await res.json(), TOKEN_SUCCESS)
})

Deno.test('GET /oauth/token -> 405 (so POST)', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/oauth/token', { method: 'GET' })
  assertEquals(res.status, 405)
  assertEquals(res.headers.get('allow'), 'POST')
})

Deno.test('POST /oauth/token com client_id estourando o rate limit -> 429 {error:"slow_down"} com Retry-After, ANTES de despachar pro grant handler (Important, revisao de seguranca 2026-10-21)', async () => {
  const key = `mcp_oauth_token:${CLIENT_ID}`
  const { sb, calls } = fakeSb({ redeemCodeResult: TOKEN_SUCCESS, rateLimitBudget: { [key]: 2 } })
  const body = {
    grant_type: 'authorization_code',
    code: 'codigo',
    code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    resource: 'https://mcp.dizpara.com',
  }
  assertEquals((await call(sb, '/oauth/token', { method: 'POST', body })).status, 200)
  assertEquals((await call(sb, '/oauth/token', { method: 'POST', body })).status, 200)
  const third = await call(sb, '/oauth/token', { method: 'POST', body })
  assertEquals(third.status, 429)
  const errBody = await third.json() as Record<string, unknown>
  assertEquals(errBody.error, 'slow_down')
  assertEquals(third.headers.get('retry-after'), String(5 * 60))
  // a 3a tentativa nunca chegou a chamar redeem_mcp_authorization_code -- barrada ANTES.
  assertEquals(calls.filter((c) => c.name === 'redeem_mcp_authorization_code').length, 2)
})

Deno.test('POST /oauth/token sem client_id (corpo invalido) nunca chama check_rate_limit -- nao ha chave de recurso caro sendo gasto', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/token', { method: 'POST', body: { grant_type: 'authorization_code', code: 'c' } })
  assertEquals(res.status, 400)
  assert(!calls.some((c) => c.name === 'check_rate_limit'))
})

Deno.test('POST /oauth/token com erro de INFRA no check_rate_limit -> 503 server_error, antes de qualquer RPC de redeem (fail-closed)', async () => {
  const { sb, calls } = fakeSb({ rpcInfraError: { message: 'contador fora do ar' } })
  const res = await call(sb, '/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code', code: 'c', code_verifier: 'v'.repeat(45),
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'r',
    },
  })
  assertEquals(res.status, 503)
  assertEquals((await res.json() as Record<string, unknown>).error, 'server_error')
  assert(!calls.some((c) => c.name === 'redeem_mcp_authorization_code'))
})

Deno.test('rate limit de /oauth/token e /oauth/authorize sao INDEPENDENTES por rota, mesmo client_id (chaves com prefixo diferente)', async () => {
  const tokenKey = `mcp_oauth_token:${CLIENT_ID}`
  const { sb } = fakeSb({
    clients: { [CLIENT_ID]: [REDIRECT_URI] },
    redeemCodeResult: TOKEN_SUCCESS,
    rateLimitBudget: { [tokenKey]: 1 },
  })
  const body = {
    grant_type: 'authorization_code', code: 'c', code_verifier: 'v'.repeat(45),
    client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'r',
  }
  assertEquals((await call(sb, '/oauth/token', { method: 'POST', body })).status, 200)
  assertEquals((await call(sb, '/oauth/token', { method: 'POST', body })).status, 429)
  // /oauth/authorize usa outra chave (mcp_oauth_authorize:<client_id>) -- sem orçamento configurado
  // pra ELA, continua liberado mesmo com o de /oauth/token já estourado.
  assertEquals((await call(sb, `/oauth/authorize?${authorizeQuery()}`)).status, 302)
})

// ─── POST /oauth/revoke ────────────────────────────────────────────────────────

Deno.test('POST /oauth/revoke com um token valido -> 200 vazio', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/revoke', { method: 'POST', body: { token: 'dzp_mcp_' + 'a'.repeat(64) } })
  assertEquals(res.status, 200)
  assertEquals(await res.text(), '')
  assertEquals(calls, [{
    name: 'revoke_mcp_oauth_token',
    args: { p_token: 'dzp_mcp_' + 'a'.repeat(64), p_token_type_hint: null },
  }])
})

Deno.test('POST /oauth/revoke com application/x-www-form-urlencoded tambem funciona (RFC 7009 §2.1)', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/oauth/revoke', {
    method: 'POST',
    body: 'token=dzp_mcp_rt_algum-token-de-teste-aqui',
    contentType: 'application/x-www-form-urlencoded',
  })
  assertEquals(res.status, 200)
})

Deno.test('POST /oauth/revoke com token desconhecido -> AINDA 200 vazio (RFC 7009 §2.2, nunca erro por token desconhecido)', async () => {
  const { sb } = fakeSb() // revoke_mcp_oauth_token nunca falha por token desconhecido -- default do fakeSb já é sucesso
  const res = await call(sb, '/oauth/revoke', { method: 'POST', body: { token: 'token-que-nao-existe-em-lugar-nenhum' } })
  assertEquals(res.status, 200)
})

Deno.test('POST /oauth/revoke sem o parametro token -> 400 invalid_request (erro de PROTOCOLO, nao "token desconhecido")', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/revoke', { method: 'POST', body: {} })
  assertEquals(res.status, 400)
  assertEquals((await res.json() as Record<string, unknown>).error, 'invalid_request')
  assertEquals(calls.length, 0)
})

// ─── Achado Important #1 (revisão final de segurança do Plano 3/N): CORS -- toda resposta OAuth
// (sucesso, erro E redirect) inclui Access-Control-Allow-Origin, pro caso de um cliente OAuth
// público trocar o code/token via fetch() do navegador do usuário (a fiação de gateway.ts, que
// garante que estes paths nunca passam por assertAllowedOrigin, está em gateway.test.ts).

Deno.test('(CORS, Important #1) toda resposta das 6 rotas OAuth/.well-known inclui Access-Control-Allow-Origin: * -- sucesso, erro de protocolo e redirect', async () => {
  const { sb } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] }, redeemCodeResult: TOKEN_SUCCESS })

  const protectedResource = await call(sb, '/.well-known/oauth-protected-resource')
  assertEquals(protectedResource.status, 200)
  assertEquals(protectedResource.headers.get('access-control-allow-origin'), '*')

  const authServer = await call(sb, '/.well-known/oauth-authorization-server')
  assertEquals(authServer.headers.get('access-control-allow-origin'), '*')

  const registerOk = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } })
  assertEquals(registerOk.status, 201)
  assertEquals(registerOk.headers.get('access-control-allow-origin'), '*')

  const registerErr = await call(sb, '/oauth/register', { method: 'POST', body: {} })
  assertEquals(registerErr.status, 400)
  assertEquals(registerErr.headers.get('access-control-allow-origin'), '*')

  const authorizeOk = await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  assertEquals(authorizeOk.status, 302)
  assertEquals(authorizeOk.headers.get('access-control-allow-origin'), '*')

  const authorizeErr = await call(sb, `/oauth/authorize?${authorizeQuery({ client_id: null })}`)
  assertEquals(authorizeErr.status, 400)
  assertEquals(authorizeErr.headers.get('access-control-allow-origin'), '*')

  const tokenOk = await call(sb, '/oauth/token', {
    method: 'POST',
    body: { grant_type: 'authorization_code', code: 'c', code_verifier: 'v'.repeat(45), client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'r' },
  })
  assertEquals(tokenOk.status, 200)
  assertEquals(tokenOk.headers.get('access-control-allow-origin'), '*')

  const tokenErr = await call(sb, '/oauth/token', { method: 'POST', body: {} })
  assertEquals(tokenErr.status, 400)
  assertEquals(tokenErr.headers.get('access-control-allow-origin'), '*')

  const revokeOk = await call(sb, '/oauth/revoke', { method: 'POST', body: { token: 't'.repeat(30) } })
  assertEquals(revokeOk.status, 200)
  assertEquals(revokeOk.headers.get('access-control-allow-origin'), '*')

  const revokeErr = await call(sb, '/oauth/revoke', { method: 'POST', body: {} })
  assertEquals(revokeErr.status, 400)
  assertEquals(revokeErr.headers.get('access-control-allow-origin'), '*')

  const methodErr = await call(sb, '/oauth/token', { method: 'GET' })
  assertEquals(methodErr.status, 405)
  assertEquals(methodErr.headers.get('access-control-allow-origin'), '*')
})

Deno.test('(CORS, Important #1) resposta OAuth NUNCA inclui Access-Control-Allow-Credentials (incompativel com "*")', async () => {
  const { sb } = fakeSb()
  const res = await call(sb, '/.well-known/oauth-protected-resource')
  assertEquals(res.headers.get('access-control-allow-credentials'), null)
})

// ─── Achado Minor #2 (revisão final de segurança do Plano 3/N, decisão do dono): rate limit por IP
// de /oauth/register -- camada ADICIONAL ao balde GLOBAL (20/h) que register_mcp_oauth_client já
// aplica internamente (migration 620, NÃO tocada). Chave `cf-connecting-ip`, nunca client_id (DCR
// ainda não tem um -- é o que esta chamada está criando).

Deno.test('(Rate limit por IP, Minor #2) 6 chamadas de /oauth/register com o MESMO cf-connecting-ip -> a 6a falha com 429 slow_down, mesmo com o balde GLOBAL da RPC ainda com espaço sobrando', async () => {
  const ip = '203.0.113.7'
  const key = `mcp_oauth_register_ip:${ip}`
  const { sb, calls } = fakeSb({ rateLimitBudget: { [key]: 5 } })
  const body = { client_name: 'Cliente repetido', redirect_uris: [REDIRECT_URI] }
  for (let i = 0; i < 5; i++) {
    const res = await call(sb, '/oauth/register', { method: 'POST', body, headers: { 'cf-connecting-ip': ip } })
    assertEquals(res.status, 201, `tentativa ${i + 1}`)
  }
  const sixth = await call(sb, '/oauth/register', { method: 'POST', body, headers: { 'cf-connecting-ip': ip } })
  assertEquals(sixth.status, 429)
  const sixthBody = await sixth.json() as Record<string, unknown>
  assertEquals(sixthBody.error, 'slow_down')
  assertEquals(sixth.headers.get('retry-after'), String(3600))
  // A 6a tentativa nunca chega a chamar a RPC de registro de verdade (que teria o balde GLOBAL,
  // 20/h -- não modelado neste fake, provado em SQL na migration 620): bloqueada ANTES, só pela
  // camada de IP deste arquivo.
  assertEquals(calls.filter((c) => c.name === 'register_mcp_oauth_client').length, 5)
})

Deno.test('(Rate limit por IP, Minor #2) sem cf-connecting-ip (header ausente) AINDA e rate-limitado -- cai num balde compartilhado "unknown", nunca pula a checagem', async () => {
  const key = 'mcp_oauth_register_ip:unknown'
  const { sb } = fakeSb({ rateLimitBudget: { [key]: 1 } })
  const body = { client_name: 'Sem IP', redirect_uris: [REDIRECT_URI] }
  const first = await call(sb, '/oauth/register', { method: 'POST', body })
  assertEquals(first.status, 201)
  const second = await call(sb, '/oauth/register', { method: 'POST', body })
  assertEquals(second.status, 429)
})

Deno.test('(Rate limit por IP, Minor #2) cf-connecting-ip DIFERENTES -> contadores INDEPENDENTES, nunca compartilham balde', async () => {
  const keyA = 'mcp_oauth_register_ip:203.0.113.1'
  const { sb } = fakeSb({ rateLimitBudget: { [keyA]: 1 } })
  const body = { client_name: 'X', redirect_uris: [REDIRECT_URI] }
  assertEquals((await call(sb, '/oauth/register', { method: 'POST', body, headers: { 'cf-connecting-ip': '203.0.113.1' } })).status, 201)
  assertEquals((await call(sb, '/oauth/register', { method: 'POST', body, headers: { 'cf-connecting-ip': '203.0.113.1' } })).status, 429)
  // Outro IP sem orçamento configurado nesta tabela -> comportamento padrão (sempre permitido),
  // não contaminado pelo estouro do primeiro IP.
  assertEquals((await call(sb, '/oauth/register', { method: 'POST', body, headers: { 'cf-connecting-ip': '198.51.100.2' } })).status, 201)
})

Deno.test('(Rate limit por IP, Minor #2) corpo malformado (sem client_name/redirect_uris) NUNCA chama check_rate_limit -- so uma tentativa de DCR com formato valido gasta a chave de IP', async () => {
  const { sb, calls } = fakeSb()
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { redirect_uris: [REDIRECT_URI] } })
  assertEquals(res.status, 400)
  assert(!calls.some((c) => c.name === 'check_rate_limit'))
})

Deno.test('(Rate limit por IP, Minor #2) erro de INFRA no check_rate_limit por IP -> 503 server_error, ANTES de qualquer RPC de registro (fail-closed)', async () => {
  const { sb, calls } = fakeSb({ rpcInfraError: { message: 'contador fora do ar' } })
  const res = await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } })
  assertEquals(res.status, 503)
  assertEquals((await res.json() as Record<string, unknown>).error, 'server_error')
  assert(!calls.some((c) => c.name === 'register_mcp_oauth_client'))
})

// ─── invariantes de fiação (confirmadas aqui pelo lado de oauth.ts; o lado de gateway.ts -- a
// exigência de x-app-key -- está em gateway.test.ts) ────────────────────────────────────────────

Deno.test('nenhuma rota OAuth/.well-known chama validate_api_token (nunca passam por extractBearerToken/authenticateToken)', async () => {
  const { sb, calls } = fakeSb({ clients: { [CLIENT_ID]: [REDIRECT_URI] } })
  await call(sb, '/.well-known/oauth-protected-resource')
  await call(sb, '/.well-known/oauth-authorization-server')
  await call(sb, '/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } })
  await call(sb, `/oauth/authorize?${authorizeQuery()}`)
  await call(sb, '/oauth/token', {
    method: 'POST',
    body: { grant_type: 'authorization_code', code: 'c', code_verifier: 'v'.repeat(45), client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, resource: 'r' },
  })
  await call(sb, '/oauth/revoke', { method: 'POST', body: { token: 't'.repeat(30) } })
  assert(!calls.some((c) => c.name === 'validate_api_token'))
  assert(!calls.some((c) => c.name === 'check_subscription_active'))
  assert(!calls.some((c) => c.name === 'mcp_enabled_for'))
})

// ─── Task 6: fluxo OAuth completo fim a fim contra o gateway REAL (createMcpGateway) ────────────
//
// Os testes acima provam cada rota OAuth ISOLADA via handleOAuthRoute (sem appSecret, sem Bearer,
// sem tools) -- aqui o PIPELINE INTEIRO roda (createMcpGateway, gateway.ts): x-app-key -> desvio
// OAuth (DCR/authorize/token) -> Bearer + validate_api_token -> tools/call -> handler REST,
// fechando o loop que o cabeçalho deste arquivo citava como "fora do escopo" das provas acima.
//
// O fakeSb usado aqui (fakeE2eGateway) é um SEGUNDO fake, independente do `fakeSb()` do resto do
// arquivo: precisa simular TAMBÉM validate_api_token/check_subscription_active/mcp_enabled_for/
// api_check_rate_limits (que handleOAuthRoute isolado nunca chama), com ESTADO MUTÁVEL -- um
// Map<access_token em texto plano, linha de api_tokens> -- pra provar que revogar uma conexão
// (reuso de code, replay de refresh, rotação normal de refresh) de fato tira o acesso de um
// tools/call seguinte, não só "a RPC de troca recusa de novo".
//
// A lógica SQL de PKCE/hash/cadeia de revogação JÁ foi provada em mcp_oauth_test.sql (Tasks 1-2,
// 82/82 no dry-run contra produção) -- o fake aqui SIMULA o resultado dessas RPCs (sem reverificar
// PKCE de verdade: não é o ponto desta task) pra testar a INTEGRAÇÃO gateway<->oauth<->tools/call.

const E2E_ORG = '55555555-5555-4555-8555-555555555555'
const E2E_USER = '66666666-6666-4666-8666-666666666666'
const E2E_RESOURCE = 'https://mcp.dizpara.com'
const E2E_APP_KEY = 'mcp-e2e-edge-secret'

/**
 * `dzp_mcp_` + 64 hex: o ÚNICO formato que extractBearerToken (_shared/api/auth.ts) aceita ANTES
 * de sequer chamar validate_api_token -- um access_token "de mentira" com outro shape nunca
 * chegaria à RPC, então o fake tem que gerar algo que passe por essa barreira de formato também.
 */
function e2eAccessToken(n: number): string {
  return `dzp_mcp_${n.toString(16).padStart(64, '0')}`
}
function e2eRefreshToken(n: number): string {
  return `dzp_mcp_rt_${n.toString(16).padStart(64, '0')}`
}

interface E2eCodeRow {
  used: boolean
  clientId: string
  redirectUri: string
  resource: string
  scopes: string[]
  /** access_token emitido pela troca bem-sucedida -- revogado se o MESMO código for reusado (Review Focus #3). */
  issuedAccessToken: string | null
}

interface E2eRefreshRow {
  used: boolean
  clientId: string
  /** access_token da conexão ATUAL -- revogado se este refresh token for reusado (replay, Review Focus #4). */
  accessToken: string
  scopes: string[]
}

/**
 * Segundo fakeSb deste arquivo (Task 6). `issueAuthorizationCode` simula o que o FRONTEND
 * (McpConsentPage, Task 5) faria depois de `create_mcp_connection` + `create_mcp_authorization_code`
 * terem rodado de verdade com a sessão do usuário -- essa emissão em si já foi testada em SQL
 * (Tasks 1-2) e em McpConsentPage.test.tsx (Task 5); o que falta provar é a TROCA por token e o
 * `tools/call` seguinte, que é o foco real desta task.
 */
function fakeE2eGateway() {
  let clientCounter = 0
  let tokenCounter = 0
  const clients = new Map<string, string[]>()
  const tokens = new Map<string, Record<string, unknown>>()
  const codes = new Map<string, E2eCodeRow>()
  const refreshTokens = new Map<string, E2eRefreshRow>()
  const reply = (data: unknown) => Promise.resolve({ data, error: null })

  function issueConnection(scopes: string[]): { accessToken: string; refreshToken: string } {
    tokenCounter++
    const accessToken = e2eAccessToken(tokenCounter)
    const refreshToken = e2eRefreshToken(tokenCounter)
    tokens.set(accessToken, {
      valid: true,
      kind: 'mcp',
      token_id: `e2e-token-${tokenCounter}`,
      org_id: E2E_ORG,
      user_id: E2E_USER,
      scopes,
      plan: 'pro',
    })
    return { accessToken, refreshToken }
  }

  function tokenSuccessBody(pair: { accessToken: string; refreshToken: string }, scopes: string[]) {
    return {
      access_token: pair.accessToken,
      token_type: 'bearer',
      expires_in: 86400,
      refresh_token: pair.refreshToken,
      scope: scopes.join(' '),
    }
  }

  const sb = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      switch (name) {
        case 'check_rate_limit':
          // Rate limit de /oauth/authorize e /oauth/token (checkOAuthRateLimit, oauth.ts): sempre
          // libera aqui -- não é o foco deste teste (já coberto nos testes de rate limit acima).
          return reply(true)
        case 'register_mcp_oauth_client': {
          clientCounter++
          const clientId = `mcp_client_e2e_${clientCounter}`
          clients.set(clientId, args.p_redirect_uris as string[])
          return reply({
            client_id: clientId,
            client_name: args.p_client_name,
            redirect_uris: args.p_redirect_uris,
            token_endpoint_auth_method: 'none',
          })
        }
        case 'validate_api_token': {
          const row = tokens.get(String(args.p_token))
          return reply(row ?? { valid: false })
        }
        case 'check_subscription_active':
          return reply('ok')
        case 'mcp_enabled_for':
          return reply(true)
        case 'api_rate_limit_per_minute':
          // enforceRateLimit (_shared/api/rate-limit.ts) consulta o teto POR PLANO/CLASSE antes de
          // checar o contador -- sem isto, qualquer tools/call falha com 503 antes mesmo de chegar
          // em api_check_rate_limits (achado ao rodar este teste pela 1ª vez).
          return reply(100)
        case 'api_check_rate_limits':
          return reply([{ allowed: true, limited_by: null, limit_value: 1000, remaining: 999, reset_in_seconds: 60 }])
        case 'redeem_mcp_authorization_code': {
          const code = codes.get(String(args.p_code))
          if (
            !code || code.clientId !== args.p_client_id || code.redirectUri !== args.p_redirect_uri ||
            code.resource !== args.p_resource
          ) {
            return reply({ error: 'invalid_grant' })
          }
          if (code.used) {
            // Review Focus #3: reuso do MESMO código revoga a conexão que a 1ª troca já emitiu.
            if (code.issuedAccessToken) tokens.delete(code.issuedAccessToken)
            return reply({ error: 'invalid_grant' })
          }
          code.used = true
          const pair = issueConnection(code.scopes)
          code.issuedAccessToken = pair.accessToken
          refreshTokens.set(pair.refreshToken, {
            used: false,
            clientId: code.clientId,
            accessToken: pair.accessToken,
            scopes: code.scopes,
          })
          return reply(tokenSuccessBody(pair, code.scopes))
        }
        case 'redeem_mcp_refresh_token': {
          const rt = refreshTokens.get(String(args.p_refresh_token))
          if (!rt || rt.clientId !== args.p_client_id) return reply({ error: 'invalid_grant' })
          if (rt.used) {
            // Review Focus #4: replay de um refresh token já rotacionado revoga a conexão corrente.
            tokens.delete(rt.accessToken)
            return reply({ error: 'invalid_grant' })
          }
          rt.used = true
          tokens.delete(rt.accessToken) // rotação: a conexão ANTERIOR é sempre revogada (Global Constraints)
          const pair = issueConnection(rt.scopes)
          refreshTokens.set(pair.refreshToken, {
            used: false,
            clientId: rt.clientId,
            accessToken: pair.accessToken,
            scopes: rt.scopes,
          })
          return reply(tokenSuccessBody(pair, rt.scopes))
        }
        case 'revoke_mcp_oauth_token':
          return reply(null)
        default:
          return reply(null)
      }
    },
    from(table: string) {
      if (table !== 'mcp_oauth_clients') throw new Error(`fakeE2eGateway: tabela inesperada: ${table}`)
      return {
        select: (_cols: string) => ({
          eq: (_col: string, value: string) => ({
            maybeSingle: () => {
              const uris = clients.get(value)
              return Promise.resolve({ data: uris ? { redirect_uris: uris } : null, error: null })
            },
          }),
        }),
      }
    },
  }

  function issueAuthorizationCode(opts: { clientId: string; redirectUri: string; resource: string; scopes: string[] }): string {
    const code = `e2e-code-${crypto.randomUUID()}`
    codes.set(code, {
      used: false,
      clientId: opts.clientId,
      redirectUri: opts.redirectUri,
      resource: opts.resource,
      scopes: opts.scopes,
      issuedAccessToken: null,
    })
    return code
  }

  return { sb, issueAuthorizationCode }
}

// Rota+tool de teste MÍNIMA (mesmo padrão de gateway.test.ts): só precisa provar que um tools/call
// de verdade chega a um handler REST de verdade -- o catálogo real (MCP_TOOLS x allRoutes) já é
// exercitado em gateway.test.ts, não precisa ser duplicado aqui.
let e2eHandlerRuns = 0
const e2eRoutes = compileRoutes([
  defineRoute({
    method: 'GET',
    path: '/me',
    scope: null,
    rateClass: 'read',
    idempotency: 'none',
    summary: 'me (teste E2E)',
    handler: () => {
      e2eHandlerRuns++
      return Promise.resolve(ok({ org: E2E_ORG }))
    },
  }),
])
const e2eTool: McpToolDef = {
  name: 'dizpara_me_get',
  description: 'me (teste E2E)',
  inputSchema: { type: 'object', properties: {}, required: [] },
  category: 'read',
  scope: null,
  rateClass: 'read',
  idempotency: 'none',
  method: 'GET',
  path: '/me',
  pathParams: [],
  queryParams: [],
  bodyParams: [],
}

function e2eGateway(sb: unknown): (req: Request) => Promise<Response> {
  return createMcpGateway({ sb, routes: e2eRoutes, tools: [e2eTool], appSecret: E2E_APP_KEY, mcpBaseUrl: APP_BASE })
}

/** Requisição pra uma rota OAuth/.well-known através do gateway REAL (exige x-app-key, diferente de `call()` acima). */
function e2eOauthReq(path: string, init: { method?: string; body?: unknown; contentType?: string } = {}): Request {
  const headers = new Headers({ 'x-app-key': E2E_APP_KEY })
  if (init.body !== undefined) headers.set('content-type', init.contentType ?? 'application/json')
  return new Request(`${APP_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  })
}

/** Requisição JSON-RPC tools/call de verdade, com x-app-key + Authorization: Bearer <access_token>. */
function e2eToolsCallReq(accessToken: string, toolName: string, args: Record<string, unknown> = {}): Request {
  return new Request(APP_BASE, {
    method: 'POST',
    headers: new Headers({
      'x-app-key': E2E_APP_KEY,
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    }),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } }),
  })
}

interface E2eRpcBody {
  jsonrpc: string
  id: unknown
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}

Deno.test('(Task 6) fluxo completo: register -> authorize(redirect) -> token(code) -> tools/call com o access_token emitido funciona igual a uma conexao criada pela tela', async () => {
  e2eHandlerRuns = 0
  const { sb, issueAuthorizationCode } = fakeE2eGateway()
  const gw = e2eGateway(sb)

  // 1. DCR: o cliente MCP (Claude.ai/ChatGPT) se registra pela 1ª vez.
  const regRes = await gw(e2eOauthReq('/oauth/register', {
    method: 'POST',
    body: { client_name: 'Cliente de Teste E2E', redirect_uris: [REDIRECT_URI] },
  }))
  assertEquals(regRes.status, 201)
  const { client_id: clientId } = await regRes.json() as { client_id: string }

  // 2. /oauth/authorize redireciona pra tela de consentimento do FRONTEND (Task 5) com os mesmos
  //    parâmetros -- a aprovação em si (create_mcp_connection + create_mcp_authorization_code) roda
  //    do lado do frontend, com a sessão do usuário, fora do alcance de um teste de Edge Function
  //    (já coberta por McpConsentPage.test.tsx); aqui só confirmamos que o redirect de verdade
  //    acontece, através do MESMO pipeline (x-app-key -> isOAuthPath -> handleAuthorize).
  const authorizeQs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: CODE_CHALLENGE,
    code_challenge_method: 'S256',
    resource: E2E_RESOURCE,
    state: 'estado-123',
    scope: 'leads:read',
  }).toString()
  const authorizeRes = await gw(e2eOauthReq(`/oauth/authorize?${authorizeQs}`))
  assertEquals(authorizeRes.status, 302)
  const consentUrl = new URL(authorizeRes.headers.get('location')!)
  assertEquals(consentUrl.searchParams.get('client_id'), clientId)
  assertEquals(consentUrl.searchParams.get('redirect_uri'), REDIRECT_URI)

  // 3. Simula o que a tela de consentimento faria a seguir (create_mcp_connection +
  //    create_mcp_authorization_code, já testadas em SQL nas Tasks 1-2): um código pronto pra ser
  //    trocado por este client/redirect_uri/resource.
  const code = issueAuthorizationCode({ clientId, redirectUri: REDIRECT_URI, resource: E2E_RESOURCE, scopes: ['leads:read'] })

  // 4. /oauth/token troca o código por um access_token -- a MESMA RPC (redeem_mcp_authorization_code)
  //    que um cliente MCP real chamaria.
  const tokenRes = await gw(e2eOauthReq('/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code',
      code,
      code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      resource: E2E_RESOURCE,
    },
  }))
  assertEquals(tokenRes.status, 200)
  const tokenBody = await tokenRes.json() as { access_token: string; refresh_token: string; token_type: string }
  assertEquals(tokenBody.token_type, 'bearer')

  // 5. tools/call DE VERDADE com o access_token emitido -- o MESMO pipeline (validate_api_token ->
  //    requireActiveSubscription -> requireMcpEnabled -> dispatch) que validaria um token dzp_mcp_...
  //    criado por create_mcp_connection (tela de "API e Integrações"): nenhum código especial pra
  //    "tokens vindos de OAuth" existe em gateway.ts -- é exatamente isso que este teste prova.
  const callRes = await gw(e2eToolsCallReq(tokenBody.access_token, 'dizpara_me_get'))
  assertEquals(callRes.status, 200)
  const callBody = await callRes.json() as E2eRpcBody
  assertEquals(callBody.result?.isError, undefined)
  const content = callBody.result?.content as Array<{ type: string; text: string }>
  assertEquals(JSON.parse(content[0].text), { org: E2E_ORG })
  assertEquals(e2eHandlerRuns, 1)
})

Deno.test('(Task 6) apos refresh bem-sucedido, o access_token ANTERIOR nao funciona mais em tools/call (conexao revogada)', async () => {
  e2eHandlerRuns = 0
  const { sb, issueAuthorizationCode } = fakeE2eGateway()
  const gw = e2eGateway(sb)

  const regRes = await gw(e2eOauthReq('/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } }))
  const { client_id: clientId } = await regRes.json() as { client_id: string }
  const code = issueAuthorizationCode({ clientId, redirectUri: REDIRECT_URI, resource: E2E_RESOURCE, scopes: ['leads:read'] })
  const tokenRes = await gw(e2eOauthReq('/oauth/token', {
    method: 'POST',
    body: {
      grant_type: 'authorization_code',
      code,
      code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      resource: E2E_RESOURCE,
    },
  }))
  const { access_token: originalAccessToken, refresh_token: refreshToken } = await tokenRes.json() as {
    access_token: string
    refresh_token: string
  }

  // O token original funciona ANTES do refresh.
  const before = await gw(e2eToolsCallReq(originalAccessToken, 'dizpara_me_get'))
  assertEquals(before.status, 200)
  assertEquals(((await before.json()) as E2eRpcBody).result?.isError, undefined)
  assertEquals(e2eHandlerRuns, 1)

  // Refresh: rotaciona pra um access_token NOVO e revoga a conexão anterior (Global Constraints do
  // plano: "cada refresh bem-sucedido também cria uma conexão MCP NOVA... e revoga a anterior").
  const refreshRes = await gw(e2eOauthReq('/oauth/token', {
    method: 'POST',
    body: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId },
  }))
  assertEquals(refreshRes.status, 200)
  const { access_token: newAccessToken } = await refreshRes.json() as { access_token: string }
  assert(newAccessToken !== originalAccessToken)

  // O token ORIGINAL agora falha -- erro de AUTENTICAÇÃO (antes de identificar a tool: a conexão nem
  // existe mais pro gateway), 401 HTTP puro, NUNCA um isError dentro de HTTP 200.
  const afterOld = await gw(e2eToolsCallReq(originalAccessToken, 'dizpara_me_get'))
  assertEquals(afterOld.status, 401)
  assertEquals(e2eHandlerRuns, 1) // o handler não rodou de novo

  // O token NOVO funciona normalmente -- a rotação não quebrou a conexão, só trocou de token.
  const afterNew = await gw(e2eToolsCallReq(newAccessToken, 'dizpara_me_get'))
  assertEquals(afterNew.status, 200)
  assertEquals(((await afterNew.json()) as E2eRpcBody).result?.isError, undefined)
  assertEquals(e2eHandlerRuns, 2)
})

Deno.test('(Task 6) apos reuso de authorization_code (Review Focus #3), o access_token da 1a troca TAMBEM para de funcionar em tools/call', async () => {
  e2eHandlerRuns = 0
  const { sb, issueAuthorizationCode } = fakeE2eGateway()
  const gw = e2eGateway(sb)

  const regRes = await gw(e2eOauthReq('/oauth/register', { method: 'POST', body: { client_name: 'X', redirect_uris: [REDIRECT_URI] } }))
  const { client_id: clientId } = await regRes.json() as { client_id: string }
  const code = issueAuthorizationCode({ clientId, redirectUri: REDIRECT_URI, resource: E2E_RESOURCE, scopes: ['leads:read'] })
  const tokenRequestBody = {
    grant_type: 'authorization_code',
    code,
    code_verifier: 'verifier-valido-com-pelo-menos-43-caracteres-aqui',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    resource: E2E_RESOURCE,
  }

  const firstRes = await gw(e2eOauthReq('/oauth/token', { method: 'POST', body: tokenRequestBody }))
  assertEquals(firstRes.status, 200)
  const { access_token: firstAccessToken } = await firstRes.json() as { access_token: string }

  // O access_token da 1ª troca funciona.
  const before = await gw(e2eToolsCallReq(firstAccessToken, 'dizpara_me_get'))
  assertEquals(before.status, 200)
  assertEquals(e2eHandlerRuns, 1)

  // Reuso do MESMO código: falha com invalid_grant (a lógica em si já está coberta por X6 em
  // mcp_oauth_test.sql e por outro teste mais acima neste arquivo) -- o foco aqui é o EFEITO
  // colateral no gateway MCP, não a resposta de /oauth/token em si.
  const reuseRes = await gw(e2eOauthReq('/oauth/token', { method: 'POST', body: tokenRequestBody }))
  assertEquals(reuseRes.status, 400)
  assertEquals((await reuseRes.json() as Record<string, unknown>).error, 'invalid_grant')

  // O access_token emitido pela 1ª troca TAMBÉM para de funcionar: o reuso revogou a conexão que
  // ele representa (OAuth 2.1 trata reuso de código como sinal de vazamento).
  const after = await gw(e2eToolsCallReq(firstAccessToken, 'dizpara_me_get'))
  assertEquals(after.status, 401)
  assertEquals(e2eHandlerRuns, 1) // o handler não rodou de novo
})
