// Testes das rotas de pipeline da API pública.

import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { pipelineRoutes } from './pipeline.ts'
import { ApiError } from '../types.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  type FakeSb,
  hasFilter,
  makeFakeSb,
  makeTestContext,
  type RecordedCall,
  TEST_ORG,
} from '../test-utils.ts'

function findRoute(path: string) {
  const route = pipelineRoutes.find((r) => r.path === path)
  if (!route) throw new Error(`rota ${path} não encontrada`)
  return route
}

const stageRows = [
  { status: 'novo', label: 'Novo', color: '#09C0E0', position: 0, is_system: true, kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', color: '#008BFE', position: 1, is_system: true, kind: 'em_andamento' },
  { status: 'custom_ab12cd34', label: 'Orçamento enviado', color: '#F59E0B', position: 2, is_system: false, kind: 'em_andamento' },
  { status: 'descartado', label: 'Descartado', color: '#a1a1aa', position: 3, is_system: true, kind: 'perda' },
]

/**
 * O fake do framework não devolve `count` (usado por `select(..., {head:true})`).
 * Este wrapper monta um builder próprio SÓ para a tabela `leads`, grava a cadeia
 * de chamadas no mesmo `calls` do fake (pra `everyCallScopedToOrg` enxergar) e
 * responde `count` conforme o valor de `.eq('status', X)`.
 */
function withLeadCounts(base: FakeSb, countByStatus: Record<string, number>, errorOn?: string): FakeSb {
  const sb = {
    rpc: base.sb.rpc,
    from: (table: string) => {
      if (table !== 'leads') return base.sb.from(table)
      const record: RecordedCall = { table, ops: [] }
      base.calls.push(record)
      // deno-lint-ignore no-explicit-any
      const proxy: any = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
              const status = record.ops.find((o) => o.op === 'eq' && o.args[0] === 'status')?.args[1] as string
              const res = errorOn === status
                ? { data: null, count: null, error: { code: 'XX000', message: 'falha em public.leads (índice idx_leads_secret)' } }
                : { data: null, count: countByStatus[status] ?? 0, error: null }
              return Promise.resolve(res).then(resolve, reject)
            }
          }
          return (...args: unknown[]) => {
            record.ops.push({ op: prop, args })
            return proxy
          }
        },
      })
      return proxy
    },
  }
  return { sb, calls: base.calls, rpcCalls: base.rpcCalls }
}

// ─── declaração das rotas ────────────────────────────────────────────────────

Deno.test('pipeline: rotas declaradas com escopo pipeline:read, classe read e sem idempotência', () => {
  assertEquals(pipelineRoutes.length, 2)
  for (const route of pipelineRoutes) {
    assertEquals(route.method, 'GET')
    assertEquals(route.scope, 'pipeline:read')
    assertEquals(route.rateClass, 'read')
    assertEquals(route.idempotency, 'none')
  }
})

// ─── GET /pipeline/stages ────────────────────────────────────────────────────

Deno.test('GET /pipeline/stages: devolve etapas ativas com key/label/kind/position e escopadas por org', async () => {
  const fake = makeFakeSb({ tables: { pipeline_stages: [{ data: stageRows }] } })
  const { ctx } = makeTestContext({ fake, path: '/pipeline/stages' })

  const res = await findRoute('/pipeline/stages').handler(ctx)

  assertEquals(res.status, 200)
  const data = res.data as Array<Record<string, unknown>>
  assertEquals(data.map((s) => s.key), ['novo', 'em_contato', 'custom_ab12cd34', 'descartado'])
  assertEquals(data[2], {
    key: 'custom_ab12cd34',
    label: 'Orçamento enviado',
    color: '#F59E0B',
    kind: 'custom',
    category: 'em_andamento',
    position: 2,
  })
  assertEquals(data[0].kind, 'system')
  assertEquals((res.meta?.system_status_keys as string[]).includes('vendido'), true)

  const [call] = callsOn(fake, 'pipeline_stages')
  assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(call, 'is', 'deleted_at', null))
  assert(hasFilter(call, 'order', 'position'))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /pipeline/stages: não vaza org_id nem deleted_at nem colunas fora da lista', async () => {
  const fake = makeFakeSb({ tables: { pipeline_stages: [{ data: stageRows }] } })
  const { ctx } = makeTestContext({ fake })
  await findRoute('/pipeline/stages').handler(ctx)

  const select = callsOn(fake, 'pipeline_stages')[0].ops.find((o) => o.op === 'select')
  assertEquals(select?.args[0], 'status,label,color,position,is_system,kind')
})

Deno.test('GET /pipeline/stages: org sem nenhuma etapa ativa cai nos 4 padrões (igual à UI)', async () => {
  const fake = makeFakeSb({ tables: { pipeline_stages: [{ data: [] }] } })
  const { ctx } = makeTestContext({ fake })

  const res = await findRoute('/pipeline/stages').handler(ctx)

  const data = res.data as Array<{ key: string; kind: string }>
  assertEquals(data.map((s) => s.key), ['novo', 'em_contato', 'qualificado', 'descartado'])
  assert(data.every((s) => s.kind === 'system'))
})

Deno.test('GET /pipeline/stages: erro de banco vira 500 genérico sem vazar nome de tabela', async () => {
  const fake = makeFakeSb({
    tables: { pipeline_stages: [{ error: { code: 'XX000', message: 'relation "pipeline_stages" is broken' } }] },
  })
  const { ctx } = makeTestContext({ fake })

  const err = await assertRejects(() => findRoute('/pipeline/stages').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 500)
  assertEquals((err as ApiError).message.includes('pipeline_stages'), false)
})

// ─── GET /pipeline/summary ───────────────────────────────────────────────────

Deno.test('GET /pipeline/summary: uma contagem por etapa (sem trazer linhas), total e isolação por org', async () => {
  const base = makeFakeSb({ tables: { pipeline_stages: [{ data: stageRows }] } })
  const fake = withLeadCounts(base, { novo: 12, em_contato: 5, custom_ab12cd34: 3, descartado: 1 })
  const { ctx } = makeTestContext({ fake })

  const res = await findRoute('/pipeline/summary').handler(ctx)

  assertEquals(res.data, [
    { key: 'novo', label: 'Novo', position: 0, lead_count: 12 },
    { key: 'em_contato', label: 'Em Contato', position: 1, lead_count: 5 },
    { key: 'custom_ab12cd34', label: 'Orçamento enviado', position: 2, lead_count: 3 },
    { key: 'descartado', label: 'Descartado', position: 3, lead_count: 1 },
  ])
  assertEquals(res.meta?.total_leads, 21)

  const leadCalls = callsOn(fake, 'leads')
  assertEquals(leadCalls.length, 4)
  for (const call of leadCalls) {
    assert(hasFilter(call, 'eq', 'org_id', TEST_ORG))
    assert(hasFilter(call, 'or', 'radar_status.is.null,radar_status.eq.aceito'))
    // LGPD (QA 2026-10-03): a contagem tem que bater com GET /leads?status=, que esconde o anonimizado
    assert(hasFilter(call, 'is', 'lgpd_erased_at', null))
    const select = call.ops.find((o) => o.op === 'select')
    assertEquals(select?.args[0], 'id')
    assertEquals(select?.args[1], { count: 'exact', head: true })
  }
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /pipeline/summary: etapa sem leads conta 0', async () => {
  const base = makeFakeSb({ tables: { pipeline_stages: [{ data: stageRows.slice(0, 2) }] } })
  const fake = withLeadCounts(base, { novo: 2 })
  const { ctx } = makeTestContext({ fake })

  const res = await findRoute('/pipeline/summary').handler(ctx)

  assertEquals((res.data as Array<{ lead_count: number }>).map((s) => s.lead_count), [2, 0])
  assertEquals(res.meta?.total_leads, 2)
})

Deno.test('GET /pipeline/summary: falha numa contagem aborta com 500 genérico (nunca devolve total parcial)', async () => {
  const base = makeFakeSb({ tables: { pipeline_stages: [{ data: stageRows }] } })
  const fake = withLeadCounts(base, { novo: 1 }, 'em_contato')
  const { ctx } = makeTestContext({ fake })

  const err = await assertRejects(() => findRoute('/pipeline/summary').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 500)
  assertEquals((err as ApiError).message.includes('idx_leads_secret'), false)
})
