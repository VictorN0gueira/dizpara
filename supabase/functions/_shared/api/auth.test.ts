// Teste direto da fronteira de autenticação (authenticateToken), sem passar pelo gateway
// inteiro: cliente supabase falso (só rpc()) + respostas de validate_api_token simuladas.
//
// Foco (migration 613): uma conexão MCP (kind='mcp') tem hash/dono reais no banco, mas não é
// um token REST -- o gateway rejeita com a MESMA mensagem/caminho de { valid: false }, nunca
// revelando que o segredo existe mas é de outro tipo.
//
// Rodar: deno test --allow-env --allow-read _shared/api/auth.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { authenticateToken } from './auth.ts'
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

/** Chama authenticateToken esperando que ela LANCE ApiError, e devolve o erro capturado. */
async function captureError(sb: ReturnType<typeof fakeSb>): Promise<ApiError> {
  try {
    await authenticateToken(sb, TOKEN)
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

Deno.test('token sem "kind" nenhum (banco sem a migration 613) -> mesma falha de token inválido (fail-closed)', async () => {
  const semKindErr = await captureError(fakeSb({
    valid: true, token_id: TOKEN_ID, org_id: ORG, user_id: USER,
    scopes: ['leads:read'], plan: 'pro',
  }))
  const invalidErr = await captureError(fakeSb({ valid: false }))
  assertEquals(semKindErr.status, invalidErr.status)
  assertEquals(semKindErr.code, invalidErr.code)
  assertEquals(semKindErr.message, invalidErr.message)
})
