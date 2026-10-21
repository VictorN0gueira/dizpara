// Testa o despacho OAuth 2.1 do gateway MCP (oauth.ts) sem rede: fakeSb registra cada chamada e
// devolve respostas configuráveis pra `register_mcp_oauth_client`/`redeem_mcp_authorization_code`/
// `redeem_mcp_refresh_token`/`revoke_mcp_oauth_token` e pra leitura de `mcp_oauth_clients`.
//
// A fiação em gateway.ts (desvio por path ANTES do pipeline JSON-RPC, exigindo x-app-key mas
// NUNCA Bearer) é testada em gateway.test.ts, não aqui -- handleOAuthRoute nem recebe appSecret.
// O fluxo fim a fim (register -> authorize -> token -> tools/call -> refresh -> revoke) contra o
// gateway real é a Task 6 do plano (fora do escopo desta task).

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { handleOAuthRoute, isOAuthPath } from './oauth.ts'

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
}

function call(sb: unknown, path: string, init: CallInit = {}): Promise<Response> {
  const full = `${APP_BASE}${path}`
  const url = new URL(full)
  const headers = new Headers()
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
  assertEquals(calls, [{ name: 'register_mcp_oauth_client', args: { p_client_name: 'Claude', p_redirect_uris: [REDIRECT_URI] } }])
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
