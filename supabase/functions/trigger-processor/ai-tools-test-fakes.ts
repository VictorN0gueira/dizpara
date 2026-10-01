// Fakes compartilhados pelos testes das tools da IA qualificadora. NÃO é
// deployado: nenhum arquivo de produção importa este módulo, e a Task 23
// sobe só a lista explícita de arquivos de produção.
import type { ActiveStage } from './ai-tools-schema.ts'
import type { AiToolExecutionContext, AiToolLead } from './ai-tools-executors.ts'

export type FakeDbResult = { data: unknown; error: { message: string; code?: string } | null }

export const TEST_STAGES: ActiveStage[] = [
  { status: 'novo', label: 'Novo', kind: 'entrada' },
  { status: 'em_contato', label: 'Em Contato', kind: 'em_andamento' },
  { status: 'qualificado', label: 'Qualificado', kind: 'ganho' },
  { status: 'descartado', label: 'Descartado', kind: 'perda' },
  { status: 'custom_ab12cd34', label: 'Proposta enviada', kind: 'em_andamento' },
]

export function makeLead(overrides: Partial<AiToolLead> = {}): AiToolLead {
  return {
    id: 'lead-1',
    org_id: 'org-1',
    name: 'Padaria do Zé',
    status: 'em_contato',
    tags: [],
    email: null,
    phone: null,
    city: null,
    category: null,
    notes: null,
    ...overrides,
  }
}

export interface FakeCalls {
  updates: Array<Record<string, unknown>>
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>
  inserts: Array<{ table: string; row: Record<string, unknown> }>
}

// leadUpdates/rpc: filas consumidas em ordem (1 item por tentativa); fila
// vazia devolve sucesso padrão. customStageActive controla a resposta que
// isAllowedLeadStatus recebe de pipeline_stages pra slugs customizados.
export function makeFakeSupabase(opts: {
  leadUpdates?: FakeDbResult[]
  rpc?: Record<string, FakeDbResult[]>
  customStageActive?: boolean
  // Fila pra simular retry da re-checagem de estágio customizado em
  // execMoverEstagio (1 item consumido por tentativa) -- tem prioridade
  // sobre `customStageActive` quando informada.
  pipelineStageChecks?: FakeDbResult[]
} = {}) {
  const calls: FakeCalls = { updates: [], rpcs: [], inserts: [] }
  const leadQueue = [...(opts.leadUpdates ?? [])]
  const pipelineStageQueue = [...(opts.pipelineStageChecks ?? [])]
  const rpcQueues: Record<string, FakeDbResult[]> = {}
  for (const [fn, results] of Object.entries(opts.rpc ?? {})) rpcQueues[fn] = [...results]
  const next = (queue: FakeDbResult[] | undefined, fallback: FakeDbResult) =>
    queue && queue.length > 0 ? queue.shift() as FakeDbResult : fallback

  // deno-lint-ignore no-explicit-any
  const client: any = {
    from(table: string) {
      if (table === 'leads') {
        return {
          update(values: Record<string, unknown>) {
            calls.updates.push(values)
            const result = next(leadQueue, { data: { id: 'lead-1' }, error: null })
            // deno-lint-ignore no-explicit-any
            const chain: any = {}
            chain.eq = () => chain
            chain.neq = () => chain
            chain.select = () => chain
            chain.maybeSingle = () => Promise.resolve(result)
            return chain
          },
        }
      }
      if (table === 'pipeline_stages') {
        // deno-lint-ignore no-explicit-any
        const chain: any = {}
        chain.select = () => chain
        chain.eq = () => chain
        chain.is = () => chain
        chain.maybeSingle = () => Promise.resolve(next(pipelineStageQueue, {
          data: opts.customStageActive ? { status: 'custom_ab12cd34' } : null,
          error: null,
        }))
        return chain
      }
      return {
        insert(row: Record<string, unknown>) {
          calls.inserts.push({ table, row })
          return Promise.resolve({ error: null })
        },
      }
    },
    rpc(fn: string, args: Record<string, unknown>) {
      calls.rpcs.push({ fn, args })
      return Promise.resolve(next(rpcQueues[fn], { data: { tags: ['x'], changed: true }, error: null }))
    },
  }
  return { client, calls }
}

export function makeCtx(overrides: Partial<AiToolExecutionContext> = {}) {
  const statusEvents: Array<[string, string]> = []
  const sleeps: number[] = []
  const ctx: AiToolExecutionContext = {
    activeStages: TEST_STAGES,
    onStatusChanged: (oldStatus, newStatus) => {
      statusEvents.push([oldStatus, newStatus])
      return Promise.resolve()
    },
    retry: {
      sleep: (ms) => {
        sleeps.push(ms)
        return Promise.resolve()
      },
    },
    ...overrides,
  }
  return { ctx, statusEvents, sleeps }
}
