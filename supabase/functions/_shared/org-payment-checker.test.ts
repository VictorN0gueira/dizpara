import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { createOrgPaymentChecker } from './org-payment-checker.ts'

// Cron de sincronização de grupos (e qualquer rotina de servidor que itera várias orgs): só gasta com a org
// em dia. A decisão é a MESMA do restante do sistema — `check_subscription_active` devolvendo exatamente 'ok'
// — e falha fechada: erro na consulta também pula (Fase A3c, 2026-10-04).

function fakeClient(responses: Record<string, { data: unknown; error: { message: string } | null }>) {
  const calls: string[] = []
  return {
    calls,
    client: {
      // deno-lint-ignore no-explicit-any
      rpc: (fn: string, args: any) => {
        calls.push(`${fn}:${args.p_org_id}`)
        return Promise.resolve(responses[args.p_org_id] ?? { data: null, error: { message: 'sem resposta' } })
      },
    },
  }
}

Deno.test('org-payment-checker - só o veredito "ok" libera', async () => {
  const { client } = fakeClient({ a: { data: 'ok', error: null } })
  assertEquals(await createOrgPaymentChecker(client)('a'), true)
})

Deno.test('org-payment-checker - qualquer outro veredito bloqueia', async () => {
  for (const status of ['payment_overdue', 'canceled', 'suspended', 'no_subscription', 'algo_novo']) {
    const { client } = fakeClient({ a: { data: status, error: null } })
    assertEquals(await createOrgPaymentChecker(client)('a'), false, status)
  }
})

Deno.test('org-payment-checker - erro na consulta bloqueia (falha fechada)', async () => {
  const { client } = fakeClient({ a: { data: null, error: { message: 'timeout' } } })
  assertEquals(await createOrgPaymentChecker(client)('a'), false)
})

Deno.test('org-payment-checker - resposta vazia (sem erro) bloqueia', async () => {
  const { client } = fakeClient({ a: { data: null, error: null } })
  assertEquals(await createOrgPaymentChecker(client)('a'), false)
})

Deno.test('org-payment-checker - consulta uma vez por org (uma org pode ter várias instâncias)', async () => {
  const { client, calls } = fakeClient({ a: { data: 'ok', error: null }, b: { data: 'canceled', error: null } })
  const isPaid = createOrgPaymentChecker(client)
  assertEquals(await isPaid('a'), true)
  assertEquals(await isPaid('a'), true)
  assertEquals(await isPaid('b'), false)
  assertEquals(await isPaid('b'), false)
  assertEquals(calls, ['check_subscription_active:a', 'check_subscription_active:b'])
})

Deno.test('org-payment-checker - cada verificador novo começa sem cache (uma execução do cron não herda a anterior)', async () => {
  const { client, calls } = fakeClient({ a: { data: 'ok', error: null } })
  await createOrgPaymentChecker(client)('a')
  await createOrgPaymentChecker(client)('a')
  assertEquals(calls.length, 2)
})
