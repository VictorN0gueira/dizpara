import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { checkAndConsumeAiQuota } from './aiQuota.ts'

// Fake Supabase client — segue o mesmo padrão de campaign-events.test.ts
// (from().insert() gravando chamadas num array), estendido com rpc() pra
// simular a resposta da RPC increment_ai_quota.
function makeFakeSupabase(
  rpcResult: { data: unknown; error: { message: string } | null },
  insertResult: { error: Error | null } = { error: null },
) {
  const rpcCalls: unknown[] = []
  const insertCalls: { table: string; payload: Record<string, unknown> }[] = []
  return {
    rpcCalls,
    insertCalls,
    rpc(fn: string, args: unknown) {
      rpcCalls.push({ fn, args })
      return Promise.resolve(rpcResult)
    },
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          insertCalls.push({ table, payload })
          return Promise.resolve(insertResult)
        },
      }
    },
  }
}

Deno.test('checkAndConsumeAiQuota - ok:true sem notify_80/notify_100 nao insere notificacao', async () => {
  const sb = makeFakeSupabase({
    data: { ok: true, count: 3, limit: 100, plan: 'pro', notify_80: false, notify_100: false },
    error: null,
  })

  // deno-lint-ignore no-explicit-any
  const result = await checkAndConsumeAiQuota(sb as any, 'org-1')

  assertEquals(result, { ok: true, count: 3, limit: 100, plan: 'pro', from_extras: undefined, extra_remaining: undefined })
  assertEquals(sb.rpcCalls, [{ fn: 'increment_ai_quota', args: { p_org_id: 'org-1', p_weight: 1 } }])
  assertEquals(sb.insertCalls.length, 0)
})

Deno.test('checkAndConsumeAiQuota - ok:true com notify_80 insere notificacao de 80%', async () => {
  const sb = makeFakeSupabase({
    data: { ok: true, count: 80, limit: 100, plan: 'pro', notify_80: true, notify_100: false },
    error: null,
  })

  // deno-lint-ignore no-explicit-any
  const result = await checkAndConsumeAiQuota(sb as any, 'org-1', 2)

  assertEquals(result.ok, true)
  assertEquals(sb.rpcCalls, [{ fn: 'increment_ai_quota', args: { p_org_id: 'org-1', p_weight: 2 } }])
  assertEquals(sb.insertCalls.length, 1)
  assertEquals(sb.insertCalls[0].table, 'notifications')
  assertEquals(sb.insertCalls[0].payload.org_id, 'org-1')
  assertEquals(sb.insertCalls[0].payload.title, '⚠️ Cota de IA em 80%')
  assertEquals(
    sb.insertCalls[0].payload.body,
    'Você usou 80 de 100 qualificações desta semana (plano pro). Restam apenas 20. Considere fazer upgrade para aumentar o limite.',
  )
})

Deno.test('checkAndConsumeAiQuota - ok:false com notify_100 insere notificacao de esgotamento e chama fetch de e-mail', async () => {
  const sb = makeFakeSupabase({
    data: { ok: false, reason: 'quota_exceeded', count: 100, limit: 100, plan: 'pro', notify_100: true },
    error: null,
  })

  const originalFetch = globalThis.fetch
  const fetchCalls: { url: string; init: RequestInit }[] = []
  globalThis.fetch = ((url: string, init: RequestInit) => {
    fetchCalls.push({ url, init })
    return Promise.resolve(new Response(null, { status: 200 }))
  }) as typeof fetch

  try {
    // deno-lint-ignore no-explicit-any
    const result = await checkAndConsumeAiQuota(sb as any, 'org-1')

    assertEquals(result.ok, false)
    assertEquals(result.reason, 'quota_exceeded')
    assertEquals(result.count, 100)
    assertEquals(result.limit, 100)

    // Insert da notificação de esgotamento
    assertEquals(sb.insertCalls.length, 1)
    assertEquals(sb.insertCalls[0].table, 'notifications')
    assertEquals(sb.insertCalls[0].payload.title, '🚫 Cota de IA esgotada esta semana')

    // notifyQuotaExhausted dispara o fetch (fire-and-forget) — aguarda um
    // microtask/macrotask pra dar tempo da Promise interna resolver antes
    // de checar a chamada.
    await new Promise((resolve) => setTimeout(resolve, 0))
    assertEquals(fetchCalls.length, 1)
    const body = JSON.parse(fetchCalls[0].init.body as string)
    assertEquals(body.type, 'ai_quota_exhausted')
    assertEquals(body.org_id, 'org-1')
    assertEquals(body.weekly_limit, 100)
    assertEquals(body.plan, 'pro')
  } finally {
    globalThis.fetch = originalFetch
  }
})

Deno.test('checkAndConsumeAiQuota - erro na RPC retorna ok:false sem lancar excecao', async () => {
  const sb = makeFakeSupabase({ data: null, error: { message: 'conexao perdida' } })

  // deno-lint-ignore no-explicit-any
  const result = await checkAndConsumeAiQuota(sb as any, 'org-1')

  assertEquals(result, { ok: false, count: 0, limit: 0, reason: 'quota_rpc_error' })
  assertEquals(sb.insertCalls.length, 0)
})

Deno.test('checkAndConsumeAiQuota - data nulo (sem erro) retorna ok:false sem lancar excecao', async () => {
  const sb = makeFakeSupabase({ data: null, error: null })

  // deno-lint-ignore no-explicit-any
  const result = await checkAndConsumeAiQuota(sb as any, 'org-1')

  assertEquals(result, { ok: false, count: 0, limit: 0, reason: 'quota_rpc_error' })
})
