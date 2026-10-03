// Infraestrutura compartilhada pelos testes das rotas de leads (leads.test.ts e
// leads-actions.test.ts): executa o handler direto, sem gateway, com o banco
// falso de test-utils.ts e o `fetch` interceptado pra capturar os eventos de
// automação (nenhuma rede). Não é um teste -- só é importado por testes.

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { type ApiError as ApiErrorType, ApiError, type ApiResult, type AuditEntry, type RouteDef } from '../types.ts'
import {
  everyCallScopedToOrg,
  type FakeSb,
  type FakeSbScript,
  hasFilter,
  insertsCarryOrg,
  makeFakeSb,
  makeTestContext,
  type RecordedCall,
  TEST_ORG,
  TEST_USER,
} from '../test-utils.ts'
import { leadRoutes } from './leads.ts'

export const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const ID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const OTHER_USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
export const NIL_UUID = '00000000-0000-0000-0000-000000000000'

Deno.env.set('SUPABASE_URL', 'http://kong.test:8000')
Deno.env.set('INTERNAL_FUNCTION_TOKEN', 'internal-token-test')

// ─── infraestrutura de teste ─────────────────────────────────────────────────
export type AutomationBody = { event: string; org_id: string; lead_id: string } & Record<string, unknown>

export interface RunOptions {
  params?: Record<string, string>
  query?: string
  body?: Record<string, unknown>
  script?: FakeSbScript
  setup?: (fake: FakeSb) => void
  /** Escopos do token do teste. Padrão: os dois que as rotas de lead usam (leads:write + pipeline:write). */
  scopes?: string[]
  /** O dono do token pode exportar leads? Padrão true; false testa a trava das listagens em massa. */
  canExportLeads?: boolean
}

export interface Outcome {
  result: ApiResult | null
  error: ApiError | null
  audits: AuditEntry[]
  fake: FakeSb
  events: AutomationBody[]
}

function routeFor(method: string, path: string): RouteDef {
  const route = leadRoutes.find((r) => r.method === method && r.path === path)
  if (!route) throw new Error(`rota ${method} ${path} não existe`)
  return route
}

/** Executa o handler direto (sem gateway), com fetch interceptado pra capturar os eventos de automação. */
export async function exec(method: string, path: string, opts: RunOptions = {}): Promise<Outcome> {
  const fake = makeFakeSb(opts.script)
  opts.setup?.(fake)
  const { ctx, audits } = makeTestContext({
    fake, method, path, params: opts.params, query: opts.query, body: opts.body,
    scopes: opts.scopes ?? ['leads:read', 'leads:write', 'pipeline:write'],
    canExportLeads: opts.canExportLeads,
  })
  const events: AutomationBody[] = []
  const original = globalThis.fetch
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    events.push(JSON.parse(String(init?.body)) as AutomationBody)
    return Promise.resolve(new Response('{}', { status: 200 }))
  }) as typeof fetch
  try {
    const result = await routeFor(method, path).handler(ctx)
    return { result, error: null, audits, fake, events }
  } catch (e) {
    if (e instanceof ApiError) return { result: null, error: e, audits, fake, events }
    throw e
  } finally {
    globalThis.fetch = original
  }
}

export function success(outcome: Outcome): ApiResult {
  if (outcome.error) throw new Error(`esperava sucesso, veio ${outcome.error.status} ${outcome.error.code}: ${outcome.error.message}`)
  return outcome.result!
}

export function failure(outcome: Outcome, status: number, code?: string): ApiErrorType {
  if (!outcome.error) throw new Error(`esperava erro ${status}, veio sucesso (${outcome.result?.status})`)
  assertEquals(outcome.error.status, status, `${outcome.error.code}: ${outcome.error.message}`)
  if (code) assertEquals(outcome.error.code, code)
  return outcome.error
}

export function invalidFields(outcome: Outcome): string[] {
  const error = failure(outcome, 400, 'invalid_request')
  return ((error.details as Array<{ field: string }> | undefined) ?? []).map((d) => d.field)
}

export const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Lead ${id.slice(0, 4)}`, status: 'novo', tags: [], created_at: '2026-10-01T12:00:00.000000+00:00', ...extra,
})

export const opsOf = (call: RecordedCall, op: string) => call.ops.filter((o) => o.op === op)
export const argsOf = (call: RecordedCall, op: string) => opsOf(call, op).map((o) => o.args)
export const eventNames = (o: Outcome) => o.events.map((e) => e.event)

/** Isolação: toda consulta filtra org_id; lead_favorites é por usuário (sem org_id) e checada à parte. */
export function assertIsolated(o: Outcome, userScoped = ['lead_favorites']) {
  assert(everyCallScopedToOrg(o.fake, TEST_ORG, userScoped), 'toda consulta deveria filtrar por org_id')
  for (const call of o.fake.calls.filter((c) => userScoped.includes(c.table))) {
    const isInsert = call.ops.some((x) => x.op === 'upsert')
    assert(isInsert || hasFilter(call, 'eq', 'user_id', TEST_USER), 'lead_favorites deve filtrar pelo dono do token')
  }
  assert(insertsCarryOrg({ ...o.fake, calls: o.fake.calls.filter((c) => !userScoped.includes(c.table)) }, TEST_ORG))
}

