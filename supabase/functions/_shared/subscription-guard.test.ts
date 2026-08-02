// Fase 20.4: cobertura pro gate de assinatura — antes sem nenhum teste,
// apesar de ser chamado no início de toda edge function acionada pelo
// usuário (billing, whatsapp, e-mail, etc.).
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { requireActiveSubscription, SUBSCRIPTION_ERROR_MESSAGES } from './subscription-guard.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabase(rpcResult: { data: unknown; error: unknown }): any {
  return {
    rpc: (_fn: string, _args: unknown) => Promise.resolve(rpcResult),
  }
}

Deno.test('requireActiveSubscription - deixa passar (retorna null) quando a RPC diz "ok"', async () => {
  const supabase = fakeSupabase({ data: 'ok', error: null })
  const guard = await requireActiveSubscription(supabase, 'org-1')
  assertEquals(guard, null)
})

Deno.test('requireActiveSubscription - bloqueia com 403 e a mensagem certa pra cada código conhecido', async () => {
  for (const [code, message] of Object.entries(SUBSCRIPTION_ERROR_MESSAGES)) {
    const supabase = fakeSupabase({ data: code, error: null })
    const guard = await requireActiveSubscription(supabase, 'org-1')
    assertEquals(guard?.status, 403)
    const body = await guard!.json()
    assertEquals(body.error, message)
    assertEquals(body.code, code)
  }
})

Deno.test('requireActiveSubscription - código desconhecido cai na mensagem genérica, não quebra', async () => {
  const supabase = fakeSupabase({ data: 'algum_codigo_futuro', error: null })
  const guard = await requireActiveSubscription(supabase, 'org-1')
  assertEquals(guard?.status, 403)
  const body = await guard!.json()
  assertEquals(body.error, 'Acesso não autorizado.')
})

Deno.test('requireActiveSubscription - fail-closed: erro na RPC bloqueia com 503 em vez de deixar passar', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'timeout de conexão' } })
  const guard = await requireActiveSubscription(supabase, 'org-1')
  assertEquals(guard?.status, 503)
  const body = await guard!.json()
  assertEquals(body.error, 'Erro ao verificar assinatura. Tente novamente.')
})
