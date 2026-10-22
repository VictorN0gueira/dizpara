// Infraestrutura compartilhada pelos testes de campanhas (campaigns.test.ts e
// campaigns-create.test.ts): ids estáveis, o fake de Edge Function (send-whatsapp/
// send-email mockados via `fetch`) e o fixture de ActionRow usado pelas ações
// (dispatch/pause/resume/restart e, agora, a criação com dispatch:true). Não é um
// teste -- só é importado por testes.

import { ApiError, type ApiResult } from '../types.ts'
import { makeFakeSb, type FakeSbScript } from '../test-utils.ts'

export const CID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const IID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const STEP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const SERVICE_KEY = 'service-key-de-teste'
// Rodar o teste não pode depender de Deno.env real: tudo é setado aqui.
export const ENV = { SUPABASE_URL: 'https://edge.test', SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }

export async function apiError(run: () => Promise<ApiResult>): Promise<ApiError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof ApiError) return e
    throw e
  }
  throw new Error('esperava ApiError, mas a rota respondeu com sucesso')
}

/** Mesma ideia de `apiError`, mas pra chamadas que não devolvem ApiResult (helpers privados
 *  como resolveRecipientLeadIds, que devolvem string[] ou lançam). */
export async function thrownApiError(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof ApiError) return e
    throw e
  }
  throw new Error('esperava ApiError, mas não houve erro')
}

export interface FetchCall {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** Troca fetch + env por um falso durante `run` e devolve as chamadas feitas. */
export async function withEdge(
  respond: (call: FetchCall) => Response | Promise<Response>,
  run: (calls: FetchCall[]) => Promise<void>,
  env: Record<string, string> = ENV,
): Promise<void> {
  const original = globalThis.fetch
  const previous = Object.fromEntries(Object.keys(ENV).map((k) => [k, Deno.env.get(k)]))
  const calls: FetchCall[] = []
  for (const key of Object.keys(ENV)) {
    if (key in env) Deno.env.set(key, env[key])
    else Deno.env.delete(key)
  }
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    }
    calls.push(call)
    return Promise.resolve(respond(call))
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** ActionRow (campaigns-actions.ts) de uma campanha whatsapp em rascunho, pronta pra disparar. */
export function campaignRow(over: Record<string, unknown> = {}) {
  return {
    id: CID, name: 'Black Friday', channel: 'whatsapp', campaign_type: 'prospecting', status: 'rascunho',
    total_recipients: 10, whatsapp_instance_id: IID, email_config_id: null, ...over,
  }
}

export interface ActionScript {
  role?: string | null
  campaign?: Record<string, unknown> | null
  instance?: Record<string, unknown> | null
  configs?: unknown[]
  steps?: unknown[]
  rpc?: FakeSbScript['rpc']
}

/** Script das rotas de ação: profiles -> campaigns[carga, update, releitura] -> instância/steps. */
export function actionFake(opts: ActionScript = {}) {
  const role = opts.role === undefined ? 'owner' : opts.role
  const campaign = 'campaign' in opts ? opts.campaign : campaignRow()
  const instance = 'instance' in opts ? opts.instance : { id: IID, status: 'connected' }
  return makeFakeSb({
    tables: {
      profiles: [{ data: role === null ? null : { role } }],
      campaigns: [
        { data: campaign },
        { data: null },
        { data: { status: 'enviando', pause_reason: null, sent_count: 0, failed_count: 0, total_recipients: 10 } },
      ],
      whatsapp_instances: [{ data: instance }],
      campaign_instance_configs: [{ data: opts.configs ?? [] }],
      campaign_steps: [{ data: opts.steps ?? [{ id: STEP }] }, { data: { id: STEP } }],
    },
    // Por padrão ninguém mais está disparando a mesma campanha: a trava anti-corrida
    // do dispatch (check_rate_limit) devolve true (= conseguiu a vaga única).
    rpc: { check_rate_limit: { data: true }, ...opts.rpc },
  })
}
