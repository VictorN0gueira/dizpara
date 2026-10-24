// Testes de GET /analytics/summary (métricas agregadas de campanhas, leads
// por dia/estado e score -- os widgets de leads excluem leads LGPD/Radar,
// mesma contagem de GET /leads, não do Dashboard -- ver migration 630).
//
// A rota chama 4 RPCs `api_*` (migration 629), NÃO as RPCs niládicas que o
// Dashboard usa (`campaign_stats`, `get_leads_by_day_30`,
// `get_leads_by_state_30`, `lead_score_stats`) -- ver o comentário no topo
// de analytics.ts para o porquê (my_org_id()/auth.uid() não existem sob o
// cliente service_role deste gateway).
//
// Rodar: deno test --allow-env --allow-read _shared/api/routes/analytics.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { analyticsRoutes } from './analytics.ts'
import { compileRoutes } from '../router.ts'
import { brtDateKey } from '../../brt-time.ts'
import { API_SCOPES, ApiError, type ApiResult, type RouteDef } from '../types.ts'
import { makeFakeSb, makeTestContext, TEST_ORG } from '../test-utils.ts'

function route(): RouteDef {
  const found = analyticsRoutes.find((r) => r.method === 'GET' && r.path === '/analytics/summary')
  if (!found) throw new Error('rota não encontrada: GET /analytics/summary')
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

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Mesmo cálculo de analytics.ts: os 30 dias da janela, mais antigo primeiro, em ISO (Brasília). */
function expectedDateWindow(): string[] {
  const now = new Date()
  const days: string[] = []
  for (let i = 29; i >= 0; i--) days.push(brtDateKey(new Date(now.getTime() - i * MS_PER_DAY)))
  return days
}

function ddmm(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
}

const CAMPAIGN_STATS_OK = { total: 10, concluidas: 7, totalEnviados: 120, totalFailed: 3 }
const LEAD_SCORE_STATS_OK = { total: 80, avg: 55, hot: 10, warm: 40, cold: 30 }

Deno.test('rotas: compilam, escopo analytics:read, GET read/none, 1 rota', () => {
  compileRoutes(analyticsRoutes)
  assertEquals(analyticsRoutes.length, 1)
  const r = route()
  assert((API_SCOPES as readonly string[]).includes(r.scope as string))
  assertEquals([r.method, r.path, r.scope, r.rateClass, r.idempotency], [
    'GET', '/analytics/summary', 'analytics:read', 'read', 'none',
  ])
})

// ─── Caso 1: feliz ────────────────────────────────────────────────────────────

Deno.test('GET /analytics/summary: caso feliz -- os 4 campos preenchidos, 30 dias completos', async () => {
  const window = expectedDateWindow()
  const oldest = window[0]
  const today = window[29]
  const dayRows = [
    { date: ddmm(oldest), leads: 4 },
    { date: ddmm(today), leads: 9 },
  ]
  const fake = makeFakeSb({
    rpc: {
      api_campaign_stats: { data: CAMPAIGN_STATS_OK },
      api_leads_by_day_30: { data: dayRows },
      api_leads_by_state_30: { data: [{ state: 'SP', count: 50 }, { state: 'RJ', count: 20 }] },
      api_lead_score_stats: { data: LEAD_SCORE_STATS_OK },
    },
  })
  const { ctx } = makeTestContext({ fake, path: '/analytics/summary' })

  const res = await route().handler(ctx)
  const data = res.data as {
    campaigns: Record<string, number>
    leads_by_day: Array<{ date: string; leads: number }>
    leads_by_state: Array<{ state: string; count: number }>
    lead_score: Record<string, number>
  }

  assertEquals(data.campaigns, { sent_total: 120, failed_total: 3, concluded: 7 })
  assertEquals(data.lead_score, { hot: 10, warm: 40, cold: 30, total: 80, avg: 55 })
  assertEquals(data.leads_by_state, [{ state: 'SP', count: 50 }, { state: 'RJ', count: 20 }])

  assertEquals(data.leads_by_day.length, 30)
  assertEquals(data.leads_by_day.map((d) => d.date), window)
  assertEquals(data.leads_by_day[0], { date: oldest, leads: 4 })
  assertEquals(data.leads_by_day[29], { date: today, leads: 9 })
  // As outras 28 entradas (sem lead na RPC) são zero -- nunca `undefined`.
  const others = data.leads_by_day.slice(1, 29)
  assert(others.every((d) => d.leads === 0), 'dia sem lead devolvido pela RPC deveria ser 0')

  // As 4 RPCs foram chamadas com o org_id do token, em paralelo.
  for (const name of ['api_campaign_stats', 'api_leads_by_day_30', 'api_leads_by_state_30', 'api_lead_score_stats']) {
    const call = fake.rpcCalls.find((c) => c.name === name)
    assert(call, `RPC não chamada: ${name}`)
    assertEquals(call!.args, { p_org_id: TEST_ORG })
  }
})

// ─── Caso 2: organização nova (campaign_stats/lead_score_stats nulos) ────────

Deno.test('GET /analytics/summary: organização nova -- campaign_stats e lead_score_stats nulos viram zeros, não erro', async () => {
  const fake = makeFakeSb({
    rpc: {
      api_campaign_stats: { data: null },
      api_leads_by_day_30: { data: [] },
      api_leads_by_state_30: { data: [] },
      api_lead_score_stats: { data: null },
    },
  })
  const { ctx } = makeTestContext({ fake })

  const res = await route().handler(ctx)
  const data = res.data as {
    campaigns: Record<string, number>
    leads_by_day: Array<{ leads: number }>
    leads_by_state: unknown[]
    lead_score: Record<string, number>
  }

  assertEquals(data.campaigns, { sent_total: 0, failed_total: 0, concluded: 0 })
  assertEquals(data.lead_score, { hot: 0, warm: 0, cold: 0, total: 0, avg: 0 })
  assertEquals(data.leads_by_state, [])
  assertEquals(data.leads_by_day.length, 30)
  assert(data.leads_by_day.every((d) => d.leads === 0))
})

Deno.test('GET /analytics/summary: campaign_stats/lead_score_stats como linha vazia ({}) também vira zeros', async () => {
  const fake = makeFakeSb({
    rpc: {
      api_campaign_stats: { data: {} },
      api_leads_by_day_30: { data: [] },
      api_leads_by_state_30: { data: [] },
      api_lead_score_stats: { data: {} },
    },
  })
  const { ctx } = makeTestContext({ fake })
  const res = await route().handler(ctx)
  const data = res.data as { campaigns: Record<string, number>; lead_score: Record<string, number> }
  assertEquals(data.campaigns, { sent_total: 0, failed_total: 0, concluded: 0 })
  assertEquals(data.lead_score, { hot: 0, warm: 0, cold: 0, total: 0, avg: 0 })
})

// ─── Caso 3: get_leads_by_day_30 com só 5 dos 30 dias ────────────────────────

Deno.test('GET /analytics/summary: api_leads_by_day_30 devolve só 5 dos 30 dias -- resposta tem 30, 25 zeradas', async () => {
  const window = expectedDateWindow()
  const fiveDays = window.slice(-5) // os 5 mais recentes (inclui hoje)
  const dayRows = fiveDays.map((iso, i) => ({ date: ddmm(iso), leads: i + 1 }))
  const fake = makeFakeSb({
    rpc: {
      api_campaign_stats: { data: CAMPAIGN_STATS_OK },
      api_leads_by_day_30: { data: dayRows },
      api_leads_by_state_30: { data: [] },
      api_lead_score_stats: { data: LEAD_SCORE_STATS_OK },
    },
  })
  const { ctx } = makeTestContext({ fake })

  const res = await route().handler(ctx)
  const data = res.data as { leads_by_day: Array<{ date: string; leads: number }> }

  assertEquals(data.leads_by_day.length, 30)
  const zeroed = data.leads_by_day.filter((d) => d.leads === 0)
  assertEquals(zeroed.length, 25)
  // Os 5 dias informados batem exatamente com o que a RPC mandou.
  const filled = data.leads_by_day.filter((d) => d.leads !== 0)
  assertEquals(filled.length, 5)
  assertEquals(filled.map((d) => d.date), fiveDays)
  assertEquals(filled.map((d) => d.leads), [1, 2, 3, 4, 5])
})

// ─── Caso 4: qualquer uma das 4 RPCs falhando -> 503, sem resposta parcial ──

const RPC_NAMES = ['api_campaign_stats', 'api_leads_by_day_30', 'api_leads_by_state_30', 'api_lead_score_stats']

for (const failing of RPC_NAMES) {
  Deno.test(`GET /analytics/summary: ${failing} falhando -> 503 upstream_error, nenhuma formatação parcial`, async () => {
    const okRpc = { api_campaign_stats: { data: CAMPAIGN_STATS_OK }, api_leads_by_day_30: { data: [] }, api_leads_by_state_30: { data: [] }, api_lead_score_stats: { data: LEAD_SCORE_STATS_OK } }
    const fake = makeFakeSb({
      rpc: { ...okRpc, [failing]: { data: null, error: { code: 'XX000', message: 'conexão perdida' } } },
    })
    const { ctx } = makeTestContext({ fake })

    const err = await apiError(() => route().handler(ctx))
    assertEquals([err.status, err.code], [503, 'upstream_error'])

    // As 4 RPCs foram tentadas em paralelo (Promise.all) antes do erro ser detectado,
    // mas NENHUMA consulta a tabela (`fake.calls`) foi feita -- a rota é só RPC.
    assertEquals(fake.calls.length, 0)
    assertEquals(fake.rpcCalls.length, 4)
  })
}
