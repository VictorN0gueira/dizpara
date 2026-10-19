// Testes de POST /v1/leads/search. A collect-leads é simulada interceptando
// `globalThis.fetch` (nenhuma rede, nenhum Google, nenhum banco): o que se
// prova aqui é o CONTRATO do gateway -- o que ele manda, o que aceita do
// cliente, como traduz cada falha e que nenhuma regra de cota é reimplementada
// (a rota nunca toca o banco; todo gasto passa pela collect-leads).
//
// Rodar com: deno test --allow-env --allow-read _shared/api/routes/lead-capture.test.ts

import { assert, assertEquals, assertFalse, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { createGateway } from '../gateway.ts'
import { compileRoutes } from '../router.ts'
import { ApiError } from '../types.ts'
import { callsOn, everyCallScopedToOrg, hasFilter, insertsCarryOrg, makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'
import { COLLECT_LEADS_TIMEOUT_MS, leadCaptureRoutes } from './lead-capture.ts'

const route = leadCaptureRoutes[0]

const TEST_ENV: Record<string, string> = {
  SUPABASE_URL: 'http://kong.test:8000/',
  INTERNAL_FUNCTION_TOKEN: 'internal-token-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
}

const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const COLLECT_OK = {
  inserted: 2,
  inserted_ids: [ID_A, ID_B],
  skipped: 3,
  consumed_slots: 5,
  quota_remaining: 95,
  // Telemetria interna: NÃO pode aparecer na resposta ao cliente.
  api_calls_used: 2,
  cache_hits: 1,
  auto_expanded: true,
  queries_tried: 3,
  google_api_degraded: false,
}

interface FetchCall {
  url: string
  init: RequestInit
  body: Record<string, unknown>
}

interface Harness {
  calls: FetchCall[]
  errorLogs: string[]
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/**
 * Troca fetch, console.error e as variáveis de ambiente pelo tempo de `run`
 * (e restaura tudo no finally -- os testes não vazam estado uns pros outros).
 */
async function withCollectLeads<T>(
  respond: (call: FetchCall) => Response | Promise<Response>,
  run: (h: Harness) => Promise<T>,
  env: Record<string, string | undefined> = TEST_ENV,
): Promise<T> {
  const realFetch = globalThis.fetch
  const realConsoleError = console.error
  const previousEnv = Object.keys(TEST_ENV).map((key) => [key, Deno.env.get(key)] as const)
  const harness: Harness = { calls: [], errorLogs: [] }

  for (const key of Object.keys(TEST_ENV)) {
    const value = env[key]
    if (value === undefined) Deno.env.delete(key)
    else Deno.env.set(key, value)
  }
  console.error = (...args: unknown[]) => {
    harness.errorLogs.push(args.map(String).join(' '))
  }
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      init: init ?? {},
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    }
    harness.calls.push(call)
    return Promise.resolve(respond(call))
  }) as typeof fetch

  try {
    return await run(harness)
  } finally {
    globalThis.fetch = realFetch
    console.error = realConsoleError
    for (const [key, value] of previousEnv) {
      if (value === undefined) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
}

function search(body: Record<string, unknown>) {
  return makeTestContext({
    method: 'POST',
    path: '/leads/search',
    body,
    scopes: ['leads:capture'],
    idempotencyKey: 'idem-1',
  })
}

async function expectApiError(promise: Promise<unknown>, status: number, code: string): Promise<ApiError> {
  const err = await assertRejects(() => promise, ApiError)
  assertEquals(err.status, status)
  assertEquals(err.code, code)
  return err
}

const NEVER_CALLED = (): Response => {
  throw new Error('collect-leads não deveria ter sido chamada')
}

// ─── declaração da rota ───────────────────────────────────────────────────────

Deno.test('rota declarada: POST /leads/search, leads:capture, classe send, idempotência obrigatória', () => {
  assertEquals(leadCaptureRoutes.length, 1)
  assertEquals(route.method, 'POST')
  assertEquals(route.path, '/leads/search')
  assertEquals(route.scope, 'leads:capture')
  assertEquals(route.rateClass, 'send')
  assertEquals(route.idempotency, 'required')
})

// ─── caminho feliz ────────────────────────────────────────────────────────────

Deno.test('sucesso: chama a collect-leads em modo interno com o org_id do TOKEN e devolve resumo enxuto', async () => {
  await withCollectLeads(() => jsonResponse(200, COLLECT_OK), async ({ calls }) => {
    const { ctx, audits, fake } = search({ query: '  Dentista  ', location: 'Recife - PE', max_results: 30 })
    const result = await route.handler(ctx)

    // Exatamente 1 chamada externa: nada de trigger-processor aqui (a
    // collect-leads já dispara o lead_created de cada lead novo).
    assertEquals(calls.length, 1)
    const call = calls[0]
    assertEquals(call.url, 'http://kong.test:8000/functions/v1/collect-leads')
    assertEquals(call.init.method, 'POST')
    const headers = call.init.headers as Record<string, string>
    assertEquals(headers['X-Internal-Token'], 'internal-token-test')
    assertEquals(headers['Authorization'], 'Bearer service-role-test')
    assertEquals(headers['Content-Type'], 'application/json')
    assert(call.init.signal instanceof AbortSignal, 'a chamada precisa ter timeout (AbortSignal)')
    // Corpo = exatamente os 3 campos validados + org_id do token.
    assertEquals(call.body, { query: 'Dentista', location: 'Recife - PE', maxResults: 30, org_id: TEST_ORG })

    assertEquals(result.status, 200)
    assertEquals(result.data, {
      query: 'Dentista',
      location: 'Recife - PE',
      max_results: 30,
      inserted: 2,
      duplicates: 3,
      lead_ids: [ID_A, ID_B],
      quota_consumed: 5,
      quota_remaining: 95,
      google_api_degraded: false,
    })

    assertEquals(audits, [{
      action: 'lead_search_executed',
      entityName: 'Dentista',
      metadata: { location: 'Recife - PE', requested: 30, inserted: 2, duplicates: 3, quota_consumed: 5 },
    }])
    // A rota não escreve/lê nada direto: todo gasto passa pela collect-leads.
    assertEquals(fake.calls.length, 0)
    assertEquals(fake.rpcCalls.length, 0)
    assert(everyCallScopedToOrg(fake, TEST_ORG))
    assert(insertsCarryOrg(fake, TEST_ORG))
  })
})

Deno.test('sem max_results usa o default da collect-leads (20) de forma explícita', async () => {
  await withCollectLeads(() => jsonResponse(200, COLLECT_OK), async ({ calls }) => {
    const { ctx } = search({ query: 'Academia', location: 'Olinda' })
    const result = await route.handler(ctx)
    assertEquals(calls[0].body.maxResults, 20)
    assertEquals((result.data as Record<string, unknown>).max_results, 20)
  })
})

Deno.test('só duplicados: 0 novos, mas a cota gasta aparece (duplicado também consome)', async () => {
  const reply = { ...COLLECT_OK, inserted: 0, inserted_ids: [], skipped: 7, consumed_slots: 7, quota_remaining: 93 }
  await withCollectLeads(() => jsonResponse(200, reply), async () => {
    const { ctx, audits } = search({ query: 'Academia', location: 'Olinda' })
    const data = (await route.handler(ctx)).data as Record<string, unknown>
    assertEquals(data.inserted, 0)
    assertEquals(data.duplicates, 7)
    assertEquals(data.quota_consumed, 7)
    assertEquals(data.quota_remaining, 93)
    assertEquals(data.lead_ids, [])
    assertEquals(audits.length, 1)
  })
})

Deno.test('google_api_degraded é repassado e telemetria interna nunca vaza', async () => {
  await withCollectLeads(() => jsonResponse(200, { ...COLLECT_OK, google_api_degraded: true }), async () => {
    const { ctx } = search({ query: 'Academia', location: 'Olinda' })
    const data = (await route.handler(ctx)).data as Record<string, unknown>
    assertEquals(data.google_api_degraded, true)
    for (const internal of ['api_calls_used', 'cache_hits', 'queries_tried', 'auto_expanded', 'inserted_ids', 'consumed_slots']) {
      assertFalse(internal in data, `campo interno vazou: ${internal}`)
    }
  })
})

Deno.test('lead_ids: descarta o que não é UUID e limita ao teto', async () => {
  const mixed = { ...COLLECT_OK, inserted_ids: [ID_A, 'nao-e-uuid', 42, null, ID_B] }
  await withCollectLeads(() => jsonResponse(200, mixed), async () => {
    const { ctx } = search({ query: 'Academia', location: 'Olinda' })
    assertEquals(((await route.handler(ctx)).data as Record<string, unknown>).lead_ids, [ID_A, ID_B])
  })

  const many = { ...COLLECT_OK, inserted_ids: Array.from({ length: 600 }, () => crypto.randomUUID()) }
  await withCollectLeads(() => jsonResponse(200, many), async () => {
    const { ctx } = search({ query: 'Academia', location: 'Olinda' })
    assertEquals((((await route.handler(ctx)).data as Record<string, unknown>).lead_ids as string[]).length, 500)
  })
})

// ─── validação do corpo (nada chega à collect-leads) ──────────────────────────

Deno.test('campos que o cliente não pode controlar -> 400 "campo desconhecido" e nenhuma chamada', async () => {
  const forbidden: Array<[string, unknown]> = [
    ['org_id', '99999999-9999-4999-8999-999999999999'],
    ['radar_monitor_id', ID_A],
    ['radius', 5000],
    ['maxResults', 10],
    ['created_by', ID_A],
    ['user_id', ID_A],
    ['status', 'novo'],
  ]
  await withCollectLeads(NEVER_CALLED, async ({ calls }) => {
    for (const [field, value] of forbidden) {
      const { ctx, audits } = search({ query: 'Dentista', location: 'Recife', [field]: value })
      const err = await expectApiError(route.handler(ctx), 400, 'invalid_request')
      const details = err.details as Array<{ field: string; message: string }>
      assert(details.some((d) => d.field === field && d.message === 'campo desconhecido.'), `${field} deveria ser recusado`)
      assertEquals(audits.length, 0)
    }
    assertEquals(calls.length, 0)
  })
})

Deno.test('valores inválidos -> 400 e nenhuma chamada à collect-leads', async () => {
  const invalid: Array<[string, Record<string, unknown>]> = [
    ['query ausente', { location: 'Recife' }],
    ['location ausente', { query: 'Dentista' }],
    ['query curta demais', { query: 'a', location: 'Recife' }],
    ['location curta demais', { query: 'Dentista', location: 'r' }],
    ['query grande demais', { query: 'x'.repeat(501), location: 'Recife' }],
    ['location grande demais', { query: 'Dentista', location: 'x'.repeat(501) }],
    ['query não-texto', { query: 123, location: 'Recife' }],
    ['query com caractere de controle', { query: 'Dentista\u0000', location: 'Recife' }],
    ['max_results zero', { query: 'Dentista', location: 'Recife', max_results: 0 }],
    ['max_results negativo', { query: 'Dentista', location: 'Recife', max_results: -1 }],
    ['max_results acima do teto da UI', { query: 'Dentista', location: 'Recife', max_results: 501 }],
    ['max_results fracionário', { query: 'Dentista', location: 'Recife', max_results: 5.5 }],
    ['max_results em texto', { query: 'Dentista', location: 'Recife', max_results: '20' }],
    ['max_results nulo', { query: 'Dentista', location: 'Recife', max_results: null }],
    ['corpo vazio', {}],
  ]
  await withCollectLeads(NEVER_CALLED, async ({ calls }) => {
    for (const [label, body] of invalid) {
      const { ctx, audits } = search(body)
      await expectApiError(route.handler(ctx), 400, 'invalid_request')
      assertEquals(audits.length, 0, label)
    }
    assertEquals(calls.length, 0)
  })
})

Deno.test('max_results nos limites (1 e 500) é aceito', async () => {
  await withCollectLeads(() => jsonResponse(200, COLLECT_OK), async ({ calls }) => {
    for (const n of [1, 500]) {
      const { ctx } = search({ query: 'Dentista', location: 'Recife', max_results: n })
      await route.handler(ctx)
    }
    assertEquals(calls.map((c) => c.body.maxResults), [1, 500])
  })
})

// ─── falhas da collect-leads ──────────────────────────────────────────────────

Deno.test('402 de cota mensal esgotada -> 402 quota_exceeded só com números, sem repassar o texto', async () => {
  const upstream = {
    error: 'Cota esgotada. TEXTO-INTERNO-QUE-NAO-PODE-VAZAR',
    quota_remaining: 0,
    plan_remaining: 0,
    extras_remaining: 0,
    reset_in_days: 12,
  }
  await withCollectLeads(() => jsonResponse(402, upstream), async () => {
    const { ctx, audits } = search({ query: 'Dentista', location: 'Recife' })
    const err = await expectApiError(route.handler(ctx), 402, 'quota_exceeded')
    assertEquals(err.details, {
      reason: 'monthly_quota_exhausted',
      quota_remaining: 0,
      plan_remaining: 0,
      extras_remaining: 0,
      reset_in_days: 12,
    })
    assertFalse(err.message.includes('TEXTO-INTERNO'))
    assertEquals(audits.length, 0)
  })
})

Deno.test('402 de reserva recusada (cota insuficiente) também é quota_exceeded', async () => {
  const upstream = { error: 'cota insuficiente', quota_remaining: 4, plan_remaining: 1, extras_remaining: 3, reset_in_days: 2 }
  await withCollectLeads(() => jsonResponse(402, upstream), async () => {
    const { ctx } = search({ query: 'Dentista', location: 'Recife', max_results: 50 })
    const err = await expectApiError(route.handler(ctx), 402, 'quota_exceeded')
    assertEquals((err.details as Record<string, unknown>).quota_remaining, 4)
  })
})

Deno.test('402 de base cheia (storage_exhausted) -> 402 plan_limit_reached', async () => {
  const upstream = { error: 'Base de leads no limite. TEXTO-INTERNO', storage_exhausted: true }
  await withCollectLeads(() => jsonResponse(402, upstream), async () => {
    const { ctx, audits } = search({ query: 'Dentista', location: 'Recife' })
    const err = await expectApiError(route.handler(ctx), 402, 'plan_limit_reached')
    assertEquals(err.details, { reason: 'storage_exhausted' })
    assertFalse(err.message.includes('TEXTO-INTERNO'))
    assertEquals(audits.length, 0)
  })
})

Deno.test('400 da collect-leads -> 400 invalid_request genérico', async () => {
  await withCollectLeads(() => jsonResponse(400, { error: 'query é obrigatória TEXTO-INTERNO' }), async () => {
    const { ctx } = search({ query: 'Dentista', location: 'Recife' })
    const err = await expectApiError(route.handler(ctx), 400, 'invalid_request')
    assertFalse(err.message.includes('TEXTO-INTERNO'))
  })
})

Deno.test('401/403/404/413/500 da collect-leads -> 503 upstream_error, detalhe só no log do servidor', async () => {
  for (const status of [401, 403, 404, 413, 500, 503]) {
    await withCollectLeads(() => jsonResponse(status, { error: 'SEGREDO-INTERNO tabela leads' }), async ({ errorLogs }) => {
      const { ctx, audits } = search({ query: 'Dentista', location: 'Recife' })
      const err = await expectApiError(route.handler(ctx), 503, 'upstream_error')
      assertFalse(err.message.includes('SEGREDO-INTERNO'))
      assertEquals(audits.length, 0)
      assert(errorLogs.some((l) => l.includes(String(status)) && l.includes('SEGREDO-INTERNO')), `status ${status} deveria ser logado`)
    })
  }
})

Deno.test('timeout da chamada -> 202 processing (NÃO erro: a Idempotency-Key fica gravada e o retry não paga de novo)', async () => {
  for (const name of ['TimeoutError', 'AbortError']) {
    await withCollectLeads(() => Promise.reject(new DOMException('The signal has been aborted', name)) as unknown as Response, async () => {
      const { ctx, audits } = search({ query: 'Dentista', location: 'Recife' })
      const result = await route.handler(ctx)
      assertEquals(result.status, 202)
      const data = result.data as Record<string, unknown>
      assertEquals(data.status, 'processing')
      assert(String(data.message).includes('GET /me'))
      assert(String(data.message).includes('Não repita'))
      assertEquals(audits.length, 1)
      assertEquals(audits[0].metadata?.timed_out, true)
    })
  }
  // O teto precisa ficar abaixo dos 60 s de workerTimeoutMs do roteador de Edge Functions.
  assert(COLLECT_LEADS_TIMEOUT_MS <= 50_000)
})

Deno.test('falha de rede -> 503 sem expor host/porta do erro', async () => {
  const boom = () => Promise.reject(new TypeError('error sending request for url (http://10.0.0.5:8000): ECONNREFUSED')) as unknown as Response
  await withCollectLeads(boom, async ({ errorLogs }) => {
    const { ctx } = search({ query: 'Dentista', location: 'Recife' })
    const err = await expectApiError(route.handler(ctx), 503, 'upstream_error')
    assertFalse(err.message.includes('ECONNREFUSED'))
    assertFalse(err.message.includes('10.0.0.5'))
    assert(errorLogs.some((l) => l.includes('ECONNREFUSED')))
  })
})

Deno.test('resposta que não é JSON (proxy devolvendo HTML), sem reserva aberta no ledger -> 503 (nada foi cobrado, o retry é seguro)', async () => {
  await withCollectLeads(() => new Response('<html>502 Bad Gateway</html>', { status: 502 }), async () => {
    const { ctx } = search({ query: 'Dentista', location: 'Recife' })
    await expectApiError(route.handler(ctx), 503, 'upstream_error')
  })
})

Deno.test('200 que não é JSON ou malformado (campos de cota ausentes/negativos) -> 202 processing: a collect-leads JÁ cobrou, então a chave fica gravada', async () => {
  const malformed: Array<() => Response> = [
    () => new Response('<html>ok?</html>', { status: 200 }),
    () => jsonResponse(200, { inserted: 1 }),
    () => jsonResponse(200, { ...COLLECT_OK, inserted: -1 }),
    () => jsonResponse(200, { ...COLLECT_OK, skipped: 'muitos' }),
    () => jsonResponse(200, { ...COLLECT_OK, consumed_slots: undefined }),
    () => jsonResponse(200, { ...COLLECT_OK, quota_remaining: 1.5 }),
  ]
  for (const reply of malformed) {
    await withCollectLeads(reply, async () => {
      const { ctx, audits } = search({ query: 'Dentista', location: 'Recife' })
      const result = await route.handler(ctx)
      assertEquals(result.status, 202)
      const data = result.data as Record<string, unknown>
      assertEquals(data.status, 'processing')
      assertFalse('inserted' in data) // nunca um resumo inventado
      assertEquals(audits.length, 1)
      assertEquals(audits[0].metadata?.unconfirmed, true)
    })
  }
})

// ─── resposta ambígua: a cota pode ter sido reservada (ledger lead_reservations) ───

const OPEN_RESERVATION = { tables: { lead_reservations: [{ data: [{ id: 'r1' }] }] } }

function searchWithLedger(script: Parameters<typeof makeFakeSb>[0]) {
  const fake = makeFakeSb(script)
  const built = makeTestContext({
    fake, method: 'POST', path: '/leads/search', body: { query: 'Dentista', location: 'Recife' },
    scopes: ['leads:capture'], idempotencyKey: 'idem-1',
  })
  return { ...built, fake }
}

Deno.test('falha de rede COM reserva aberta no ledger -> 202 processing (o retry cobraria de novo); consulta presa à org', async () => {
  const boom = () => Promise.reject(new TypeError('connection reset')) as unknown as Response
  await withCollectLeads(boom, async () => {
    const { ctx, audits, fake } = searchWithLedger(OPEN_RESERVATION)
    const result = await route.handler(ctx)
    assertEquals(result.status, 202)
    assertEquals((result.data as Record<string, unknown>).status, 'processing')
    assertEquals(audits[0].metadata?.unconfirmed, true)
    const ledger = callsOn(fake, 'lead_reservations')
    assertEquals(ledger.length, 1)
    assert(hasFilter(ledger[0], 'eq', 'org_id', TEST_ORG))
    assert(ledger[0].ops.some((o) => o.op === 'gte' && o.args[0] === 'reserved_at'))
  })
})

Deno.test('5xx sem {error} (Kong/runtime) COM reserva aberta -> 202; SEM reserva -> 503', async () => {
  for (const status of [502, 504, 546]) {
    await withCollectLeads(() => new Response('<html>gateway</html>', { status }), async () => {
      const { ctx } = searchWithLedger(OPEN_RESERVATION)
      assertEquals((await route.handler(ctx)).status, 202)
    })
    await withCollectLeads(() => new Response('<html>gateway</html>', { status }), async () => {
      const { ctx } = searchWithLedger({ tables: { lead_reservations: [{ data: [] }] } })
      await expectApiError(route.handler(ctx), 503, 'upstream_error')
    })
  }
})

Deno.test('500 da collect-leads COM {error} (ela já estornou a reserva) -> 503 mesmo havendo reserva no ledger', async () => {
  await withCollectLeads(() => jsonResponse(500, { error: 'falha interna' }), async () => {
    const { ctx, fake } = searchWithLedger(OPEN_RESERVATION)
    await expectApiError(route.handler(ctx), 503, 'upstream_error')
    assertEquals(callsOn(fake, 'lead_reservations').length, 0)
  })
})

Deno.test('ledger ilegível na dúvida -> 202 (nunca libera a chave sem ter certeza de que nada foi cobrado)', async () => {
  const boom = () => Promise.reject(new TypeError('connection reset')) as unknown as Response
  await withCollectLeads(boom, async () => {
    const { ctx } = searchWithLedger({ tables: { lead_reservations: [{ error: { code: 'XX000', message: 'db down' } }] } })
    assertEquals((await route.handler(ctx)).status, 202)
  })
})

Deno.test('variáveis de ambiente ausentes -> 503 sem chamar nada (fail-closed)', async () => {
  for (const missing of Object.keys(TEST_ENV)) {
    await withCollectLeads(NEVER_CALLED, async ({ calls, errorLogs }) => {
      const { ctx } = search({ query: 'Dentista', location: 'Recife' })
      await expectApiError(route.handler(ctx), 503, 'upstream_error')
      assertEquals(calls.length, 0)
      assert(errorLogs.some((l) => l.includes(missing)))
    }, { ...TEST_ENV, [missing]: undefined })
  }
})

// ─── pelo gateway de verdade: escopo, idempotência e replay ──────────────────

const APP_KEY = 'edge-secret-test'
const API_TOKEN = 'dzp_live_' + 'b'.repeat(64)
const GW_USER = '22222222-2222-4222-8222-222222222222'
const GW_TOKEN_ID = '33333333-3333-4333-8333-333333333333'

function gatewayFor(opts: { scopes: string[]; idem?: unknown }) {
  const rpcs: string[] = []
  const sb = {
    rpc(name: string, _args: Record<string, unknown> = {}) {
      rpcs.push(name)
      switch (name) {
        case 'validate_api_token':
          return Promise.resolve({
            data: { valid: true, kind: 'api', token_id: GW_TOKEN_ID, org_id: TEST_ORG, user_id: GW_USER, scopes: opts.scopes, plan: 'pro' },
            error: null,
          })
        case 'check_subscription_active':
          return Promise.resolve({ data: 'ok', error: null })
        case 'api_rate_limit_per_minute':
          return Promise.resolve({ data: 100, error: null })
        case 'api_check_rate_limits':
          return Promise.resolve({
            data: [{ allowed: true, limited_by: null, limit_value: 100, remaining: 99, reset_in_seconds: 60 }],
            error: null,
          })
        case 'api_idempotency_begin':
          return Promise.resolve({ data: opts.idem ?? { state: 'new' }, error: null })
        default:
          return Promise.resolve({ data: null, error: null })
      }
    },
    from: () => ({ insert: () => Promise.resolve({ error: null }) }),
  }
  const handle = createGateway({ sb, routes: compileRoutes(leadCaptureRoutes), appSecret: APP_KEY })
  return { handle, rpcs }
}

function gatewayRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://api.dizpara.com/v1/leads/search', {
    method: 'POST',
    headers: { 'x-app-key': APP_KEY, authorization: `Bearer ${API_TOKEN}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query: 'Dentista', location: 'Recife', max_results: 10 }),
  })
}

Deno.test('gateway: sem Idempotency-Key -> 400 e a collect-leads (que debita cota) NÃO é chamada', async () => {
  await withCollectLeads(NEVER_CALLED, async ({ calls }) => {
    const { handle } = gatewayFor({ scopes: ['leads:capture'] })
    const res = await handle(gatewayRequest())
    assertEquals(res.status, 400)
    assertEquals((await res.json()).error.code, 'idempotency_key_required')
    assertEquals(calls.length, 0)
  })
})

Deno.test('gateway: token sem o escopo leads:capture -> 403 e nada é debitado', async () => {
  await withCollectLeads(NEVER_CALLED, async ({ calls }) => {
    const { handle } = gatewayFor({ scopes: ['leads:read', 'leads:write'] })
    const res = await handle(gatewayRequest({ 'idempotency-key': 'k-1' }))
    assertEquals(res.status, 403)
    assertEquals((await res.json()).error.code, 'insufficient_scope')
    assertEquals(calls.length, 0)
  })
})

Deno.test('gateway: com escopo e chave -> 200, 1 só chamada à collect-leads e auditoria gravada', async () => {
  await withCollectLeads(() => jsonResponse(200, COLLECT_OK), async ({ calls }) => {
    const { handle, rpcs } = gatewayFor({ scopes: ['leads:capture'] })
    const res = await handle(gatewayRequest({ 'idempotency-key': 'k-2' }))
    assertEquals(res.status, 200)
    const payload = await res.json()
    assertEquals(payload.data.inserted, 2)
    assertEquals(payload.data.quota_consumed, 5)
    assertEquals(calls.length, 1)
    assertEquals(calls[0].body.org_id, TEST_ORG)
    assert(rpcs.includes('log_org_event'), 'a auditoria precisa ser gravada')
    assert(rpcs.includes('api_idempotency_complete'), 'a resposta precisa ser guardada pra replay')
  })
})

Deno.test('gateway: repetição com a mesma Idempotency-Key devolve a resposta guardada SEM nova cobrança', async () => {
  await withCollectLeads(NEVER_CALLED, async ({ calls }) => {
    const stored = { state: 'replay', status: 200, body: { data: { inserted: 2, quota_consumed: 5 }, meta: null } }
    const { handle } = gatewayFor({ scopes: ['leads:capture'], idem: stored })
    const res = await handle(gatewayRequest({ 'idempotency-key': 'k-3' }))
    assertEquals(res.status, 200)
    assertEquals(res.headers.get('idempotent-replay'), 'true')
    assertEquals(calls.length, 0)
  })
})

Deno.test('gateway: 402 de cota vira HTTP 402 com error.code quota_exceeded e a chave é liberada', async () => {
  const upstream = { error: 'Cota esgotada', quota_remaining: 0, reset_in_days: 3 }
  await withCollectLeads(() => jsonResponse(402, upstream), async () => {
    const { handle, rpcs } = gatewayFor({ scopes: ['leads:capture'] })
    const res = await handle(gatewayRequest({ 'idempotency-key': 'k-4' }))
    assertEquals(res.status, 402)
    assertEquals((await res.json()).error.code, 'quota_exceeded')
    assert(rpcs.includes('api_idempotency_release'))
    assertFalse(rpcs.includes('log_org_event'), 'erro não gera auditoria de sucesso')
  })
})
