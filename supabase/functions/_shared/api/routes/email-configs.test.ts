// Testes das rotas somente-leitura de configurações de e-mail (conexões SMTP).
// Foco: nenhuma credencial sai (nem smtp_password nem smtp_vault_id) e toda
// query é isolada por org.
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/email-configs.test.ts

import { assert, assertEquals, assertFalse } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { emailConfigRoutes } from './email-configs.ts'
import { compileRoutes } from '../router.ts'
import { API_SCOPES, ApiError, type ApiResult, type RouteDef } from '../types.ts'
import { callsOn, everyCallScopedToOrg, hasFilter, makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function route(method: string, path: string): RouteDef {
  const found = emailConfigRoutes.find((r) => r.method === method && r.path === path)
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
  throw new Error('esperava ApiError')
}

function selectedColumns(fake: ReturnType<typeof makeFakeSb>, table: string): string[] {
  const call = callsOn(fake, table)[0]
  return String(call.ops.find((o) => o.op === 'select')?.args[0]).split(',')
}

const configRow = (over: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'SMTP Gmail',
  provider: 'gmail',
  smtp_host: 'smtp.gmail.com',
  smtp_port: 587,
  smtp_user: 'contato@example.com',
  from_name: 'Contato',
  from_email: 'contato@example.com',
  is_verified: true,
  created_at: '2026-10-01T12:00:00.000Z',
  ...over,
})

Deno.test('rotas: compilam, escopo email:read, GET read/none, 2 rotas', () => {
  compileRoutes(emailConfigRoutes)
  assertEquals(emailConfigRoutes.length, 2)
  for (const r of emailConfigRoutes) {
    assert((API_SCOPES as readonly string[]).includes(r.scope as string))
    assertEquals([r.method, r.scope, r.rateClass, r.idempotency], ['GET', 'email:read', 'read', 'none'])
  }
  assertEquals(route('GET', '/email-configs').path, '/email-configs')
  assertEquals(route('GET', '/email-configs/:id').path, '/email-configs/:id')
})

// ─── GET /email-configs ──────────────────────────────────────────────────────

// Credenciais/colunas internas de email_configs que NUNCA podem sair pela API --
// ver o comentário da whitelist em email-configs.ts (EMAIL_CONFIG_COLUMNS) pra por quê.
const FORBIDDEN_COLUMNS = ['smtp_password', 'gmail_refresh_token', 'smtp_vault_id', 'smtp_pass', 'org_id', '*']

// As 10 colunas exatas que a whitelist expõe, NA ORDEM que EMAIL_CONFIG_COLUMNS
// declara. Comparar por igualdade de conjunto/ordem (não só presença/ausência
// individual) pega o caso de alguém adicionar uma coluna nova à whitelist sem
// atualizar este teste -- presença/ausência isolada não pegaria isso.
const EXPECTED_COLUMNS = [
  'id', 'name', 'provider', 'smtp_host', 'smtp_port', 'smtp_user',
  'from_name', 'from_email', 'is_verified', 'created_at',
]

Deno.test('GET /email-configs: lista da org, sem smtp_password nem nenhuma credencial', async () => {
  const rows = [configRow(), configRow({ id: OTHER_ID, name: 'SMTP Outlook', provider: 'outlook' })]
  const fake = makeFakeSb({ tables: { email_configs: [{ data: rows }] } })
  const { ctx } = makeTestContext({ fake, path: '/email-configs' })

  const res = await route('GET', '/email-configs').handler(ctx)
  const items = res.data as Array<Record<string, unknown>>

  assertEquals(items.length, 2)
  assertEquals(res.meta?.has_more, false)
  const serialized = JSON.stringify(items)
  for (const forbidden of ['smtp_password', 'gmail_refresh_token', 'smtp_vault_id', 'smtp_pass']) {
    assertFalse(serialized.includes(forbidden), `vazou coluna proibida: ${forbidden}`)
  }
  assertFalse(items.some((i) => 'org_id' in i), 'org_id não deve aparecer')

  const [call] = callsOn(fake, 'email_configs')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  const columns = selectedColumns(fake, 'email_configs')
  for (const forbidden of FORBIDDEN_COLUMNS) assertFalse(columns.includes(forbidden), `coluna proibida na SELECT: ${forbidden}`)
  // Igualdade EXATA (não só "contém as esperadas"): pega coluna nova adicionada à
  // whitelist sem passar por este teste.
  assertEquals(columns, EXPECTED_COLUMNS)
})

Deno.test('GET /email-configs: ordena por created_at/id ascendente e aplica teto de 100, sem paginação por cursor', async () => {
  const fake = makeFakeSb({ tables: { email_configs: [{ data: [configRow()] }] } })
  const { ctx } = makeTestContext({ fake })

  await route('GET', '/email-configs').handler(ctx)

  const [call] = callsOn(fake, 'email_configs')
  assertEquals(call.ops.filter((o) => o.op === 'order').map((o) => o.args), [
    ['created_at', { ascending: true }],
    ['id', { ascending: true }],
  ])
  assert(hasFilter(call, 'limit', 100))
})

Deno.test('GET /email-configs: org sem conexão -> lista vazia', async () => {
  const fake = makeFakeSb({ tables: { email_configs: [{ data: [] }] } })
  const { ctx } = makeTestContext({ fake })
  const res = await route('GET', '/email-configs').handler(ctx)
  assertEquals(res.data, [])
  assertEquals(res.meta?.has_more, false)
})

// ─── GET /email-configs/:id ──────────────────────────────────────────────────

Deno.test('GET /email-configs/:id: detalhe sem credencial; outra org -> 404; id malformado -> 400', async () => {
  const fake = makeFakeSb({ tables: { email_configs: [{ data: configRow() }] } })
  const { ctx } = makeTestContext({ fake, params: { id: ID } })

  const res = await route('GET', '/email-configs/:id').handler(ctx)
  const data = res.data as Record<string, unknown>

  assertEquals(data.id, ID)
  assertFalse('smtp_password' in data)
  assertFalse('smtp_vault_id' in data)
  assertFalse('org_id' in data)
  const [call] = callsOn(fake, 'email_configs')
  assert(hasFilter(call, 'eq', 'id', ID))
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  const columns = selectedColumns(fake, 'email_configs')
  for (const forbidden of FORBIDDEN_COLUMNS) assertFalse(columns.includes(forbidden), forbidden)

  // outra org / inexistente -> 404
  const missing = makeFakeSb({ tables: { email_configs: [{ data: null }] } })
  const { ctx: c2 } = makeTestContext({ fake: missing, params: { id: ID } })
  assertEquals((await apiError(() => route('GET', '/email-configs/:id').handler(c2))).status, 404)
  assert(hasFilter(callsOn(missing, 'email_configs')[0], 'eq', 'org_id', TEST_ORG))

  // id malformado -> 400, sem tocar o banco
  const malformed = makeFakeSb()
  const { ctx: c3 } = makeTestContext({ fake: malformed, params: { id: '1; drop table' } })
  assertEquals((await apiError(() => route('GET', '/email-configs/:id').handler(c3))).status, 400)
  assertEquals(malformed.calls.length, 0)
})
