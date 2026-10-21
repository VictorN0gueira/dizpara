// Teste direto da fronteira de autenticação (authenticateToken), sem passar pelo gateway
// inteiro: cliente supabase falso (só rpc()) + respostas de validate_api_token simuladas.
//
// Foco (migration 613): uma conexão MCP (kind='mcp') tem hash/dono reais no banco, mas não é
// um token REST -- o gateway rejeita com a MESMA mensagem/caminho de { valid: false }, nunca
// revelando que o segredo existe mas é de outro tipo.
//
// Rodar: deno test --allow-env --allow-read _shared/api/auth.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { authenticateToken, extractBearerToken, type TokenKind } from './auth.ts'
import { ApiError } from './types.ts'

const TOKEN = 'dzp_live_' + 'a'.repeat(64)
const ORG = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const TOKEN_ID = '33333333-3333-4333-8333-333333333333'

function fakeSb(validateResult: unknown) {
  return {
    rpc(name: string, _args: Record<string, unknown> = {}) {
      if (name === 'validate_api_token') return Promise.resolve({ data: validateResult, error: null })
      return Promise.resolve({ data: null, error: null })
    },
  }
}

/**
 * Chama authenticateToken esperando que ela LANCE ApiError, e devolve o erro capturado.
 * `expectedKind` omitido (undefined) exercita o parâmetro default ('api') da própria função --
 * passar `undefined` explicitamente tem o mesmo efeito que omitir o 3º argumento.
 */
async function captureError(sb: ReturnType<typeof fakeSb>, expectedKind?: TokenKind): Promise<ApiError> {
  try {
    await authenticateToken(sb, TOKEN, expectedKind)
  } catch (err) {
    assert(err instanceof ApiError, `esperava ApiError, recebeu ${String(err)}`)
    return err
  }
  throw new Error('authenticateToken deveria ter lançado ApiError')
}

Deno.test('token kind=api válido -> autentica normalmente', async () => {
  const sb = fakeSb({
    valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  })
  const result = await authenticateToken(sb, TOKEN)
  assertEquals(result.orgId, ORG)
  assertEquals(result.userId, USER)
  assertEquals(result.tokenId, TOKEN_ID)
})

Deno.test("authenticateToken rejects a token of kind 'mcp'", async () => {
  // mock de validate_api_token devolvendo { valid: true, kind: 'mcp', ... }
  const mcpErr = await captureError(fakeSb({
    valid: true, kind: 'mcp', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  }))
  // assert: authenticateToken() devolve a MESMA falha que para { valid: false }
  const invalidErr = await captureError(fakeSb({ valid: false }))
  assertEquals(mcpErr.status, invalidErr.status)
  assertEquals(mcpErr.code, invalidErr.code)
  assertEquals(mcpErr.message, invalidErr.message)
  assertEquals(mcpErr.status, 401)
})

// ACHADO (revisão final, item 3): este teste ANTES afirmava o oposto (que a ausência de "kind"
// devia cair no 401 fail-closed) -- só que isso 401'aria TODA requisição REST se auth.ts fosse
// deployado antes da migration 613 aplicar (um banco sem a coluna `kind` nem devolve essa chave
// no jsonb pra um token 'api' válido de verdade). O comportamento correto é tratar "kind
// ausente" exatamente como 'api' -- o mesmo que acontecia ANTES de a migration 613 existir.
Deno.test('token sem "kind" nenhum (banco sem a migration 613) -> autentica normalmente (kind ausente == api)', async () => {
  const sb = fakeSb({
    valid: true, token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  })
  const result = await authenticateToken(sb, TOKEN)
  assertEquals(result.orgId, ORG)
  assertEquals(result.userId, USER)
  assertEquals(result.tokenId, TOKEN_ID)
})

// ─── plan_token_limit só revela o 402 distinto pra kind='api' (achado do revisor) ────────────
// validate_api_token também devolve reason:'plan_token_limit' para uma conexão MCP (kind='mcp')
// acima do limite de mcp_connections da org (migration 613, cenário de downgrade D2/D3 do teste
// SQL). Sem checar `kind` no branch do 402, isso vazaria "este segredo é uma credencial real e
// rastreada, só está acima do limite" pra quem segura uma conexão MCP -- exatamente o que a
// checagem de `kind !== 'api'` logo abaixo deveria impedir.

Deno.test("plan_token_limit com kind='mcp' -> NÃO revela o 402 distinto; cai no 401 uniforme de token inválido", async () => {
  const mcpLimitErr = await captureError(fakeSb({
    valid: false, reason: 'plan_token_limit', limit: 1, kind: 'mcp',
  }))
  const invalidErr = await captureError(fakeSb({ valid: false }))
  assertEquals(mcpLimitErr.status, invalidErr.status)
  assertEquals(mcpLimitErr.code, invalidErr.code)
  assertEquals(mcpLimitErr.message, invalidErr.message)
  assertEquals(mcpLimitErr.status, 401)
})

Deno.test("plan_token_limit com kind='api' continua revelando o 402 plan_limit_reached (não regrediu)", async () => {
  const apiLimitErr = await captureError(fakeSb({
    valid: false, reason: 'plan_token_limit', limit: 2, kind: 'api',
  }))
  assertEquals(apiLimitErr.status, 402)
  assertEquals(apiLimitErr.code, 'plan_limit_reached')
})

// ─── TOKEN_RE barra dzp_mcp_ antes de tocar o banco (achado "Important" item 3 da revisão) ────
// Essa fronteira já existia (TOKEN_RE só casa com dzp_live_ + 64 hex), mas nunca tinha teste
// travando-a: uma conexão MCP (prefixo dzp_mcp_) nunca deveria sequer chegar a validate_api_token
// pela rota REST -- extractBearerToken já rejeita pelo FORMATO, barato, sem gastar uma chamada de
// RPC. Esse teste não depende de fakeSb nenhum -- é puramente sobre o regex.
function makeRequest(authHeader: string | null): Request {
  const headers = new Headers()
  if (authHeader !== null) headers.set('authorization', authHeader)
  return new Request('https://api.dizpara.com/v1/leads', { headers })
}

Deno.test('extractBearerToken rejeita token dzp_mcp_ (formato de conexão MCP) antes de ir ao banco', () => {
  const mcpToken = 'dzp_mcp_' + 'a'.repeat(64)
  const err = assertThrows(
    () => extractBearerToken(makeRequest(`Bearer ${mcpToken}`)),
    ApiError,
  )
  assertEquals(err.status, 401)
})

Deno.test('extractBearerToken aceita o formato dzp_live_ + 64 hex (token de API de verdade)', () => {
  assertEquals(extractBearerToken(makeRequest(`Bearer ${TOKEN}`)), TOKEN)
})

// ─── Plano 2/N: extractBearerToken/authenticateToken parametrizados por kind ('api' | 'mcp') ──
// O gateway MCP (construído numa task posterior, não neste arquivo) vai chamar as DUAS funções
// passando expectedKind='mcp' -- esta seção prova que (a) o novo 2º/3º argumento funciona pro
// caso mcp e (b) os dois call sites existentes de gateway.ts (que chamam sem esse argumento)
// continuam se comportando exatamente como antes, já que o valor-padrão é 'api'.

const MCP_TOKEN = 'dzp_mcp_' + 'a'.repeat(64)

Deno.test('extractBearerToken(req, "mcp") aceita dzp_mcp_<64hex> e rejeita dzp_live_<64hex>', () => {
  assertEquals(extractBearerToken(makeRequest(`Bearer ${MCP_TOKEN}`), 'mcp'), MCP_TOKEN)
  const err = assertThrows(
    () => extractBearerToken(makeRequest(`Bearer ${TOKEN}`), 'mcp'),
    ApiError,
  )
  assertEquals(err.status, 401)
})

Deno.test('authenticateToken(sb, token, "mcp") aceita kind="mcp" e rejeita kind="api" (mesma mensagem 401)', async () => {
  const sbMcp = fakeSb({
    valid: true, kind: 'mcp', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  })
  const result = await authenticateToken(sbMcp, TOKEN, 'mcp')
  assertEquals(result.orgId, ORG)
  assertEquals(result.userId, USER)
  assertEquals(result.tokenId, TOKEN_ID)

  // Um token kind='api' de verdade, batendo no gateway MCP (expectedKind='mcp'): mesma
  // mensagem/caminho de { valid: false } -- nunca revela que o segredo existe mas é do outro tipo.
  const apiKindErr = await captureError(fakeSb({
    valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  }), 'mcp')
  const invalidErr = await captureError(fakeSb({ valid: false }))
  assertEquals(apiKindErr.status, invalidErr.status)
  assertEquals(apiKindErr.code, invalidErr.code)
  assertEquals(apiKindErr.message, invalidErr.message)
  assertEquals(apiKindErr.status, 401)
})

Deno.test('authenticateToken default (sem 3º argumento) continua exigindo kind="api" — regressão', async () => {
  // Mesmos dois call sites de gateway.ts: authenticateToken(sb, token), sem 3º argumento.
  const sbApi = fakeSb({
    valid: true, kind: 'api', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  })
  const result = await authenticateToken(sbApi, TOKEN)
  assertEquals(result.tokenId, TOKEN_ID)

  // Uma conexão MCP batendo no gateway REST (sem passar expectedKind) continua rejeitada.
  const mcpErr = await captureError(fakeSb({
    valid: true, kind: 'mcp', token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  }))
  assertEquals(mcpErr.status, 401)
})

Deno.test('plan_token_limit com kind="mcp" e expectedKind="mcp" devolve 402 com texto de "conexões MCP"', async () => {
  const sb = fakeSb({ valid: false, reason: 'plan_token_limit', limit: 3, kind: 'mcp' })
  let mcpLimitErr: ApiError | undefined
  try {
    await authenticateToken(sb, TOKEN, 'mcp')
  } catch (err) {
    assert(err instanceof ApiError, `esperava ApiError, recebeu ${String(err)}`)
    mcpLimitErr = err
  }
  if (!mcpLimitErr) throw new Error('authenticateToken deveria ter lançado ApiError')
  assertEquals(mcpLimitErr.status, 402)
  assertEquals(mcpLimitErr.code, 'plan_limit_reached')
  assert(
    mcpLimitErr.message.includes('conexão(ões) MCP'),
    `mensagem deveria citar "conexão(ões) MCP", recebeu: ${mcpLimitErr.message}`,
  )
  assert(
    !mcpLimitErr.message.includes('token(s) de API'),
    `mensagem não deveria citar "token(s) de API" pra expectedKind='mcp', recebeu: ${mcpLimitErr.message}`,
  )
  assertEquals((mcpLimitErr.details as { reason?: string } | undefined)?.reason, 'mcp_connections_over_plan_limit')
  assertEquals((mcpLimitErr.details as { limit?: number } | undefined)?.limit, 3)
})

// ─── achado M5: a frase do 402 é inteira por kind (concordância), e a de API não mudou ─────────

async function planLimitError(kind: TokenKind, limit: number): Promise<ApiError> {
  try {
    await authenticateToken(fakeSb({ valid: false, reason: 'plan_token_limit', limit, kind }), TOKEN, kind)
  } catch (err) {
    assert(err instanceof ApiError, `esperava ApiError, recebeu ${String(err)}`)
    return err
  }
  throw new Error('authenticateToken deveria ter lançado ApiError')
}

Deno.test('402 plan_token_limit kind="api": texto EXATO de antes, byte a byte (a API REST em produção não muda)', async () => {
  const err = await planLimitError('api', 2)
  assertEquals(
    err.message,
    'Seu plano permite 2 token(s) de API ativo(s) e este token excede o limite (valem os mais antigos). ' +
      'Revogue tokens que não usa em "API e Integrações" ou faça upgrade do plano.',
  )
})

Deno.test('402 plan_token_limit kind="mcp": frase inteira no feminino ("conexão"), sem "token" em lugar nenhum', async () => {
  const err = await planLimitError('mcp', 1)
  assertEquals(
    err.message,
    'Seu plano permite 1 conexão(ões) MCP ativa(s) e esta conexão excede o limite (valem as mais antigas). ' +
      'Revogue as conexões que não usa em "API e Integrações" ou faça upgrade do plano.',
  )
  assert(!/token/i.test(err.message), `não deveria falar em token: ${err.message}`)
  assert(!err.message.includes('ativo(s)'), `concordância: ${err.message}`)
})

// ─── LOW da revisão final: banco SEM a migration 613 (sem `kind`) batendo no gateway MCP ───────
// O fallback de `kind` ausente é 'api' (fixo, não expectedKind): num banco antigo nenhuma conexão
// MCP pode existir (a coluna nem existe), então o gateway MCP tem que NEGAR -- com a mesma
// mensagem/caminho de token inválido -- e nunca tratar a ausência como "é do tipo que eu espero".
Deno.test('authenticateToken(sb, token, "mcp") com resposta SEM "kind" (banco anterior à migration 613) -> 401 igual a token inválido', async () => {
  const noKindErr = await captureError(fakeSb({
    valid: true, token_id: TOKEN_ID, org_id: ORG, user_id: USER, scopes: ['leads:read'], plan: 'pro',
  }), 'mcp')
  const invalidErr = await captureError(fakeSb({ valid: false }), 'mcp')
  assertEquals(noKindErr.status, 401)
  assertEquals(noKindErr.code, invalidErr.code)
  assertEquals(noKindErr.message, invalidErr.message)

  // E um plan_token_limit sem `kind` também nunca vira o 402 de conexões MCP.
  const noKindLimitErr = await captureError(fakeSb({ valid: false, reason: 'plan_token_limit', limit: 1 }), 'mcp')
  assertEquals(noKindLimitErr.status, 401)
})
