// Fase 20.4: cobertura pro helper de auth admin — antes sem nenhum teste,
// apesar de ser o gate de todas as Edge Functions de SuperAdmin. `requireAdmin`
// em si cria seus próprios clients Supabase reais (createClient interno, sem
// injeção) e não é testável sem rede — a cobertura aqui foca nas funções puras
// (isValidUuid/isValidEmail/corsHeaders/AdminAuthError) e nas que aceitam um
// AdminContext injetável (auditLog/isTargetPlatformAdmin), usando um
// adminClient fake.
import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  isValidUuid,
  isValidEmail,
  corsHeaders,
  AdminAuthError,
  auditLog,
  isTargetPlatformAdmin,
  type AdminContext,
} from './admin-auth.ts'

Deno.test('isValidUuid - aceita UUID v4 bem formado', () => {
  assertEquals(isValidUuid('550e8400-e29b-41d4-a716-446655440000'), true)
})

Deno.test('isValidUuid - rejeita não-string e string fora do formato', () => {
  assertEquals(isValidUuid('nao-e-um-uuid'), false)
  assertEquals(isValidUuid(123), false)
  assertEquals(isValidUuid(undefined), false)
  assertEquals(isValidUuid(null), false)
})

Deno.test('isValidEmail - aceita email bem formado', () => {
  assertEquals(isValidEmail('user@example.com'), true)
})

Deno.test('isValidEmail - rejeita lixo que passaria num .includes("@") ingênuo', () => {
  assertEquals(isValidEmail('@'), false)
  assertEquals(isValidEmail('foo@'), false)
  assertEquals(isValidEmail('@bar.com'), false)
  assertEquals(isValidEmail('sem-arroba'), false)
})

Deno.test('isValidEmail - rejeita email acima de 254 caracteres', () => {
  const long = 'a'.repeat(250) + '@a.co'
  assertEquals(isValidEmail(long), false)
})

Deno.test('corsHeaders - reflete origin HTTPS de subdomínio dizpara.com', () => {
  const req = new Request('https://x.test', { headers: { origin: 'https://app.dizpara.com' } })
  assertEquals(corsHeaders(req)['Access-Control-Allow-Origin'], 'https://app.dizpara.com')
})

Deno.test('corsHeaders - reflete localhost em qualquer porta (dev)', () => {
  const req = new Request('https://x.test', { headers: { origin: 'http://localhost:5173' } })
  assertEquals(corsHeaders(req)['Access-Control-Allow-Origin'], 'http://localhost:5173')
})

Deno.test('corsHeaders - omite Allow-Origin pra origem de fora da allowlist (browser bloqueia)', () => {
  const req = new Request('https://x.test', { headers: { origin: 'https://evil.example.com' } })
  assertEquals('Access-Control-Allow-Origin' in corsHeaders(req), false)
})

Deno.test('corsHeaders - omite Allow-Origin em chamada server-to-server (sem header origin)', () => {
  const req = new Request('https://x.test')
  assertEquals('Access-Control-Allow-Origin' in corsHeaders(req), false)
})

Deno.test('AdminAuthError - carrega status HTTP e mensagem', () => {
  const err = new AdminAuthError(403, 'Acesso negado')
  assertEquals(err.status, 403)
  assertEquals(err.message, 'Acesso negado')
})

function fakeAdminContext(overrides: {
  insertResult?: { data: { id: string } | null; error: unknown }
  countResult?: { count: number | null }
} = {}): AdminContext {
  const insertResult = overrides.insertResult ?? { data: { id: 'audit-1' }, error: null }
  const countResult = overrides.countResult ?? { count: 0 }
  const adminClient = {
    from(_table: string) {
      return {
        insert(_row: unknown) {
          return { select: (_cols: string) => ({ single: () => Promise.resolve(insertResult) }) }
        },
        select(_cols: string, _opts: unknown) {
          return { eq: (_col: string, _val: unknown) => Promise.resolve(countResult) }
        },
      }
    },
    // deno-lint-ignore no-explicit-any
  } as any
  return { adminId: 'admin-1', adminEmail: 'admin@dizpara.com', ipAddress: '1.2.3.4', adminClient }
}

Deno.test('auditLog - retorna o id gravado quando o insert tem sucesso', async () => {
  const ctx = fakeAdminContext()
  const id = await auditLog(ctx, { action: 'test_action' })
  assertEquals(id, 'audit-1')
})

Deno.test('auditLog - nunca falha silenciosamente: lança se o insert do audit falhar', async () => {
  const ctx = fakeAdminContext({ insertResult: { data: null, error: { message: 'db indisponível' } } })
  await assertRejects(() => auditLog(ctx, { action: 'test_action' }))
})

Deno.test('isTargetPlatformAdmin - true quando existe linha em platform_admins', async () => {
  const ctx = fakeAdminContext({ countResult: { count: 1 } })
  assertEquals(await isTargetPlatformAdmin(ctx, 'user-1'), true)
})

Deno.test('isTargetPlatformAdmin - false quando count é 0 ou null', async () => {
  assertEquals(await isTargetPlatformAdmin(fakeAdminContext({ countResult: { count: 0 } }), 'user-1'), false)
  assertEquals(await isTargetPlatformAdmin(fakeAdminContext({ countResult: { count: null } }), 'user-1'), false)
})
