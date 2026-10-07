// Infra dos testes "golden" do webhook da Meta (Task 2 do plano de adaptação ao
// BSUID -- docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md).
//
// Objetivo: congelar o comportamento OBSERVÁVEL do caminho por telefone para
// provar, em toda task seguinte, que nada mudou. Executa o handler REAL de
// index.ts (sem refatorá-lo): `Deno.serve` é trocado por uma captura, o
// `fetch` global vira um backend falso que GRAVA a sequência ordenada de
// chamadas que sairiam pela rede (PostgREST, RPC, Edge Functions, Graph API)
// e devolve respostas canned. O snapshot dessa sequência é o golden.
//
// Mesmo motivo pelo qual os demais módulos do webhook foram extraídos
// (handle-echo.ts etc.): index.ts chama Deno.serve no escopo do módulo, então
// um teste comum não consegue importá-lo -- aqui o stub resolve isso sem
// exigir --allow-net.

import { FakeTime } from 'https://deno.land/std@0.208.0/testing/time.ts'
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { computeMetaSignature } from '../_shared/whatsapp/verify-signature.ts'

export const SUPABASE_URL_TEST = 'http://supabase.golden.test'
export const META_APP_SECRET_TEST = 'golden-app-secret'
export const INTERNAL_TOKEN_TEST = 'golden-internal-token'

// Instante fixo (Brasília): torna determinísticos created_at/unsubscribed_at,
// a nota "Descadastrado via WhatsApp ... em <data>" e o atraso do "marcar
// como lida".
export const GOLDEN_NOW = new Date('2026-10-07T15:00:00-03:00')

export type Row = Record<string, unknown>

export interface Scenario {
  /** Linhas devolvidas em SELECT por tabela (os filtros da consulta são ignorados de propósito). */
  tables?: Record<string, Row[]>
  /** Valor devolvido por RPC (`/rest/v1/rpc/<fn>`). */
  rpc?: Record<string, unknown>
  /** Contagem devolvida em SELECT com count (HEAD) por tabela. */
  counts?: Record<string, number>
  /**
   * Respostas dinâmicas de SELECT: a primeira função que devolver algo diferente de `undefined` vence
   * (para cenários em que a MESMA tabela responde diferente conforme a consulta, ex.: `leads` por
   * telefone vazio e `leads` por id com o lead).
   */
  responders?: Array<(call: RecordedCall) => Row[] | undefined>
}

export interface RecordedCall {
  method: string
  target: string
  body: unknown
}

type Handler = (req: Request) => Promise<Response>

let handlerPromise: Promise<Handler> | null = null

/** Importa index.ts uma única vez, com Deno.serve capturado e env de teste. */
export function loadWebhookHandler(): Promise<Handler> {
  handlerPromise ??= (async () => {
    Deno.env.set('SUPABASE_URL', SUPABASE_URL_TEST)
    Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'golden-service-role-key')
    Deno.env.set('META_APP_SECRET', META_APP_SECRET_TEST)
    Deno.env.set('INTERNAL_FUNCTION_TOKEN', INTERNAL_TOKEN_TEST)

    let captured: Handler | null = null
    // deno-lint-ignore no-explicit-any
    const denoAny = Deno as any
    const originalServe = denoAny.serve
    denoAny.serve = (...args: unknown[]) => {
      const fn = args.find(a => typeof a === 'function') as Handler | undefined
      if (fn) captured = fn
      return { finished: Promise.resolve(), shutdown: () => Promise.resolve(), ref() {}, unref() {} }
    }
    try {
      await import('./index.ts')
    } finally {
      denoAny.serve = originalServe
    }
    if (!captured) throw new Error('golden: index.ts não registrou nenhum handler em Deno.serve')
    return captured
  })()
  return handlerPromise
}

function respondJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

function fakeBackend(scenario: Scenario, calls: RecordedCall[]) {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(urlStr)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))

    let body: unknown = null
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) } catch { body = init.body }
    }

    const isSupabase = url.origin === SUPABASE_URL_TEST
    const target = isSupabase
      ? decodeURIComponent(url.pathname + url.search)
      : decodeURIComponent(url.host + url.pathname + url.search)
    const recorded: RecordedCall = { method, target, body }
    calls.push(recorded)

    if (isSupabase && url.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = url.pathname.slice('/rest/v1/rpc/'.length)
      const defaults: Record<string, unknown> = { check_webhook_rate_limit: true, get_meta_token: 'golden-meta-token' }
      return Promise.resolve(respondJson(scenario.rpc?.[fn] ?? defaults[fn] ?? null))
    }

    if (isSupabase && url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.slice('/rest/v1/'.length)
      const dynamicRows = method === 'GET' || method === 'HEAD'
        ? scenario.responders?.map(r => r(recorded)).find(v => v !== undefined)
        : undefined
      const rows = dynamicRows ?? scenario.tables?.[table] ?? []
      const prefer = headers.get('prefer') ?? ''
      if (method === 'HEAD') {
        return Promise.resolve(new Response(null, { status: 200, headers: { 'content-range': `*/${scenario.counts?.[table] ?? 0}` } }))
      }
      if (method === 'GET') {
        const extra: Record<string, string> = prefer.includes('count=') ? { 'content-range': `0-0/${scenario.counts?.[table] ?? rows.length}` } : {}
        if ((headers.get('accept') ?? '').includes('vnd.pgrst.object')) {
          if (rows.length === 0) {
            return Promise.resolve(respondJson({ code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' }, 406))
          }
          return Promise.resolve(respondJson(rows[0], 200, extra))
        }
        return Promise.resolve(respondJson(rows, 200, extra))
      }
      if (method === 'POST') {
        return Promise.resolve(prefer.includes('return=representation')
          ? respondJson(Array.isArray(body) ? body : [body], 201)
          : new Response(null, { status: 201 }))
      }
      if (method === 'PATCH') {
        return Promise.resolve(prefer.includes('return=representation') ? respondJson(rows, 200) : new Response(null, { status: 204 }))
      }
      if (method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }))
    }

    if (isSupabase && url.pathname.startsWith('/functions/v1/')) {
      return Promise.resolve(respondJson({ ok: true }))
    }
    if (url.host === 'graph.facebook.com') {
      return Promise.resolve(respondJson({ success: true, messages: [{ id: 'wamid.golden.out' }] }))
    }

    // Qualquer chamada fora do conjunto conhecido é uma mudança de
    // comportamento: falha alto em vez de ser engolida.
    return Promise.reject(new Error(`golden: chamada de rede inesperada ${method} ${urlStr}`))
  }
}

/** Entrega um payload (já em objeto) ao handler real e devolve a sequência gravada. */
export async function runWebhook(payload: unknown, scenario: Scenario): Promise<{ status: number; calls: RecordedCall[] }> {
  const handler = await loadWebhookHandler()
  const calls: RecordedCall[] = []
  const originalFetch = globalThis.fetch
  const originalRandom = Math.random
  const time = new FakeTime(GOLDEN_NOW)
  globalThis.fetch = fakeBackend(scenario, calls) as typeof fetch
  Math.random = () => 0
  try {
    const raw = JSON.stringify(payload)
    const signature = 'sha256=' + await computeMetaSignature(raw, META_APP_SECRET_TEST)
    const res = await handler(new Request(`${SUPABASE_URL_TEST}/functions/v1/meta-whatsapp-webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body: raw,
    }))
    await res.text()
    // Dispara os timers pendentes (atraso do "marcar como lida", 2-8 s) e
    // drena as micro-tarefas das escritas fire-and-forget.
    await time.tickAsync(15_000)
    // tickAsync cede ao event loop real; várias rodadas curtas deixam as
    // cadeias de promessas (RPC get_meta_token -> POST na Graph API) assentarem.
    for (let i = 0; i < 20; i++) await time.tickAsync(50)
    return { status: res.status, calls }
  } finally {
    time.restore()
    Math.random = originalRandom
    globalThis.fetch = originalFetch
  }
}

/** Lê um snapshot existente (golden/<nome>.json) -- usado para provar que dois cenários produzem a MESMA sequência. */
export async function readGolden(name: string): Promise<RecordedCall[]> {
  return JSON.parse(await Deno.readTextFile(new URL(`./golden/${name}.json`, import.meta.url)))
}

/** Compara a sequência gravada com o snapshot em golden/<nome>.json (UPDATE_GOLDEN=1 regrava). */
export async function assertGolden(name: string, calls: RecordedCall[]): Promise<void> {
  const fileUrl = new URL(`./golden/${name}.json`, import.meta.url)
  if (Deno.env.get('UPDATE_GOLDEN') === '1') {
    await Deno.mkdir(new URL('./golden/', import.meta.url), { recursive: true })
    await Deno.writeTextFile(fileUrl, JSON.stringify(calls, null, 2) + '\n')
    return
  }
  const expected = JSON.parse(await Deno.readTextFile(fileUrl))
  assertEquals(JSON.parse(JSON.stringify(calls)), expected)
}

// ─── Builders de payload (formato documentado da Meta; valores sintéticos) ───

export const PHONE = '5581999990001'
export const PHONE_NUMBER_ID = 'PNID-1'

export const BASE_TABLES: Record<string, Row[]> = {
  whatsapp_instances: [{ id: 'inst-1', org_id: 'org-1', phone_number_id: PHONE_NUMBER_ID }],
  leads: [{ id: 'lead-1', unsubscribed_whatsapp: false, name: 'Lead Golden', notes: null }],
}

export function fieldPayload(field: string, value: Record<string, unknown>): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA-1',
      changes: [{
        field,
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15550001111', phone_number_id: PHONE_NUMBER_ID },
          ...value,
        },
      }],
    }],
  }
}

export function messagesPayload(value: Record<string, unknown>): unknown {
  return fieldPayload('messages', value)
}

export function textMessage(body: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { from: PHONE, id: 'wamid.golden.in1', timestamp: '1791396000', type: 'text', text: { body }, ...extra }
}
