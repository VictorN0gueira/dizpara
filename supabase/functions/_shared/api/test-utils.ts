// Utilitários de TESTE dos módulos de rota da API pública (não é importado em
// produção). Um cliente supabase falso que:
//   - grava cada cadeia de chamadas (`from('leads').select(..).eq('org_id', X)...`)
//     pra o teste PROVAR que todo handler filtrou por org_id (a isolação
//     entre organizações é responsabilidade do handler neste gateway);
//   - devolve respostas roteirizadas (FIFO por tabela) ou um default vazio;
//   - responde `rpc(nome, args)` com valor/função roteirizados e grava a chamada.

import type { ApiContext, AuditEntry } from './types.ts'

export interface ScriptedResponse {
  data?: unknown
  error?: { code?: string; message?: string; hint?: string | null; details?: string | null } | null
}

export interface RecordedOp {
  op: string
  args: unknown[]
}

export interface RecordedCall {
  table: string
  ops: RecordedOp[]
}

export interface FakeSbScript {
  /** Respostas FIFO por tabela (a cada query terminal consumida). */
  tables?: Record<string, ScriptedResponse[]>
  /** Resposta por nome de RPC: ScriptedResponse fixa ou função (args) => ScriptedResponse. */
  rpc?: Record<string, ScriptedResponse | ((args: Record<string, unknown>) => ScriptedResponse)>
}

export interface FakeSb {
  // deno-lint-ignore no-explicit-any
  sb: any
  calls: RecordedCall[]
  rpcCalls: Array<{ name: string; args: Record<string, unknown> }>
}

export function makeFakeSb(script: FakeSbScript = {}): FakeSb {
  const queues: Record<string, ScriptedResponse[]> = {}
  for (const [table, responses] of Object.entries(script.tables ?? {})) queues[table] = [...responses]
  const calls: RecordedCall[] = []
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []

  function builder(table: string) {
    const record: RecordedCall = { table, ops: [] }
    calls.push(record)
    // deno-lint-ignore no-explicit-any
    const proxy: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
            const next = queues[table]?.shift() ?? { data: [], error: null }
            return Promise.resolve({ data: next.data ?? null, error: next.error ?? null }).then(resolve, reject)
          }
        }
        return (...args: unknown[]) => {
          record.ops.push({ op: prop, args })
          return proxy
        }
      },
    })
    return proxy
  }

  const sb = {
    from: (table: string) => builder(table),
    rpc: (name: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ name, args })
      const entry = script.rpc?.[name]
      const res = typeof entry === 'function' ? entry(args) : entry ?? { data: null, error: null }
      return Promise.resolve({ data: res.data ?? null, error: res.error ?? null })
    },
  }
  return { sb, calls, rpcCalls }
}

/** Chamadas feitas numa tabela. */
export function callsOn(fake: FakeSb, table: string): RecordedCall[] {
  return fake.calls.filter((c) => c.table === table)
}

/** A cadeia aplicou `.op(...args)`? Ex.: hasFilter(call, 'eq', 'org_id', ORG). */
export function hasFilter(call: RecordedCall, op: string, ...args: unknown[]): boolean {
  return call.ops.some((o) => o.op === op && args.every((a, i) => o.args[i] === a))
}

/**
 * Toda query ao banco filtrou por org_id? (isolação entre organizações.)
 * INSERT/UPSERT não filtram -- a org vai no payload; use `insertsCarryOrg` pra checar isso.
 */
export function everyCallScopedToOrg(fake: FakeSb, orgId: string, ignoreTables: string[] = []): boolean {
  return fake.calls
    .filter((c) => !ignoreTables.includes(c.table))
    .every((c) => hasFilter(c, 'eq', 'org_id', orgId) || c.ops.some((o) => o.op === 'insert' || o.op === 'upsert'))
}

/** Todo insert/upsert carrega org_id = orgId (linha única ou lista)? */
export function insertsCarryOrg(fake: FakeSb, orgId: string): boolean {
  return fake.calls.every((c) =>
    c.ops.filter((o) => o.op === 'insert' || o.op === 'upsert').every((o) => {
      const payload = o.args[0]
      const rows = Array.isArray(payload) ? payload : [payload]
      return rows.every((r) => (r as Record<string, unknown>)?.org_id === orgId)
    })
  )
}

export const TEST_ORG = '11111111-1111-4111-8111-111111111111'
export const TEST_USER = '22222222-2222-4222-8222-222222222222'
export const TEST_TOKEN = '33333333-3333-4333-8333-333333333333'

export interface TestContextOptions {
  fake?: FakeSb
  method?: string
  path?: string
  query?: string
  params?: Record<string, string>
  body?: Record<string, unknown>
  scopes?: string[]
  plan?: string
  idempotencyKey?: string | null
  /** Default true (dono pode exportar); passe false pra testar a trava de listagem em massa. */
  canExportLeads?: boolean
}

/** Monta um ApiContext pra chamar `route.handler(ctx)` direto, sem passar pelo gateway. */
export function makeTestContext(opts: TestContextOptions = {}): { ctx: ApiContext; audits: AuditEntry[]; fake: FakeSb } {
  const fake = opts.fake ?? makeFakeSb()
  const audits: AuditEntry[] = []
  const url = new URL(`https://api.dizpara.com/v1${opts.path ?? '/'}${opts.query ? `?${opts.query}` : ''}`)
  const ctx: ApiContext = {
    requestId: 'req_test',
    orgId: TEST_ORG,
    userId: TEST_USER,
    tokenId: TEST_TOKEN,
    plan: opts.plan ?? 'pro',
    // Padrão = token que também lê leads (as listagens em massa exigem `leads:read` além do escopo da rota); os testes de
    // menor privilégio passam `scopes` explícitos.
    scopes: new Set(opts.scopes ?? ['leads:read']),
    canExportLeads: opts.canExportLeads ?? true,
    sb: fake.sb,
    req: new Request(url, { method: opts.method ?? 'GET' }),
    url,
    params: opts.params ?? {},
    query: url.searchParams,
    idempotencyKey: opts.idempotencyKey ?? null,
    body: () => Promise.resolve(opts.body ?? {}),
    audit: (entry) => {
      audits.push(entry)
    },
  }
  return { ctx, audits, fake }
}

/**
 * Stub de `Deno.resolveDns` para testes que passam por `classifyWebhookHost` (o guard de destino de webhook).
 * `table` mapeia host -> IPs de registro A (AAAA devolve sempre vazio). O original é restaurado no fim.
 */
export async function withDns<T>(table: Record<string, string[]>, fn: () => Promise<T>): Promise<T> {
  const original = Deno.resolveDns
  // deno-lint-ignore no-explicit-any
  ;(Deno as any).resolveDns = (host: string, type: string) => Promise.resolve(type === 'A' ? (table[host] ?? []) : [])
  try {
    return await fn()
  } finally {
    // deno-lint-ignore no-explicit-any
    ;(Deno as any).resolveDns = original
  }
}
