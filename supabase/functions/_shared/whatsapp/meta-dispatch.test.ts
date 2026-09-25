// supabase/functions/_shared/whatsapp/meta-dispatch.test.ts
//
// Segue a convenção real de teste já usada em provider.test.ts/eligibility.test.ts:
// fake supabase chainable (rpc/from/storage) + stub de globalThis.fetch --
// NÃO injeção de dependência por parâmetro (dispatchMetaMessage importa
// sendViaMetaOfficial/isWithin24hWindow/resolveSendTimeMedia/buildMetaInteractiveMessage
// diretamente, mesmo padrão de composição já usado no resto do módulo whatsapp).
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { dispatchMetaMessage, type OfficialTemplateRow } from './meta-dispatch.ts'
import type { TemplateBindings } from './template-bindings.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

const SIMPLE_TEMPLATE_COMPONENTS = [{ type: 'BODY', text: 'Ola {{1}}, tudo bem?' }]
const CAROUSEL_TEMPLATE_COMPONENTS = [
  { type: 'BODY', text: 'Confira nossas ofertas' },
  { type: 'CAROUSEL', cards: [{ components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 1' }] }] },
]

function officialTemplate(components: unknown[]): OfficialTemplateRow {
  return { name: 'boas_vindas', language: 'pt_BR', parameter_format: 'POSITIONAL', components, media_assets: null }
}

const BINDINGS: TemplateBindings = { v: 1, body: { '1': { src: 'lead', field: 'nome' } } }
const LEAD = { name: 'Maria' }

interface FetchStubOptions {
  token?: string
  lastInboundAt?: string | null
  // Decide a resposta pra cada chamada consecutiva ao endpoint /messages
  // (na ordem em que ocorrem) -- usado pro caso 7 (corrida: 1a falha 131047, 2a sucesso).
  messagesResponses?: Array<{ ok: boolean; status?: number; body: unknown }>
}

interface FetchStubHandle {
  restore: () => void
  calls: string[]
  capturedBodies: unknown[]
}

// deno-lint-ignore no-explicit-any
function fakeSupabase(opts: FetchStubOptions): any {
  return {
    rpc: (fn: string) => {
      if (fn === 'get_meta_token') return Promise.resolve({ data: opts.token ?? 'fake-token', error: null })
      return Promise.resolve({ data: null, error: null })
    },
    from: (table: string) => {
      if (table !== 'whatsapp_messages') throw new Error(`fakeSupabase: tabela não esperada neste teste: ${table}`)
      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => Promise.resolve({
          data: opts.lastInboundAt ? { sent_at: opts.lastInboundAt } : null,
          error: null,
        }),
      }
      return builder
    },
    storage: {
      from: () => ({
        download: () => Promise.reject(new Error('fakeSupabase: download de mídia não esperado neste teste')),
      }),
    },
  }
}

// deno-lint-ignore no-explicit-any
function throwingSupabase(): any {
  return {
    rpc: () => { throw new Error('rpc não deveria ser chamado neste teste') },
    from: () => { throw new Error('from não deveria ser chamado neste teste') },
    storage: { from: () => { throw new Error('storage não deveria ser chamado neste teste') } },
  }
}

function stubFetch(opts: FetchStubOptions): FetchStubHandle {
  const original = globalThis.fetch
  const calls: string[] = []
  const capturedBodies: unknown[] = []
  let messagesCallCount = 0
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: any, init?: RequestInit) => {
    const urlStr = String(url)
    calls.push(urlStr)
    if (init?.body) capturedBodies.push(JSON.parse(init.body as string))
    let r: { ok: boolean; status?: number; body: unknown }
    if (urlStr.includes('/messages')) {
      const responses = opts.messagesResponses ?? [{ ok: true, body: { messages: [{ id: 'wamid.1' }] } }]
      r = responses[messagesCallCount] ?? responses[responses.length - 1]
      messagesCallCount++
    } else {
      r = { ok: true, body: { id: 'media-x' } } // upload de mídia (não exercitado nestes 9 casos -- todos os templates usados são sem header de mídia)
    }
    return {
      ok: r.ok,
      status: r.status ?? (r.ok ? 200 : 400),
      text: () => Promise.resolve(JSON.stringify(r.body)),
      json: () => Promise.resolve(r.body),
      // deno-lint-ignore no-explicit-any
    } as any
    // deno-lint-ignore no-explicit-any
  }) as any
  return { restore: () => { globalThis.fetch = original }, calls, capturedBodies }
}

const NOW_ISO = new Date().toISOString()
const OLD_ISO = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()

Deno.test('dispatchMetaMessage - 1) template simples (sem carrossel, sem header de midia) envia com sucesso', async () => {
  const supabase = fakeSupabase({})
  const fetchStub = stubFetch({})
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'template', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, officialTemplate: officialTemplate(SIMPLE_TEMPLATE_COMPONENTS), templateBindings: BINDINGS,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'template')
    assertEquals(result.renderedText, 'Ola Maria, tudo bem?')
    assertEquals(fetchStub.calls.length, 1)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 2) template carrossel retorna erro claro sem tentar enviar', async () => {
  const supabase = throwingSupabase()
  const fetchStub = stubFetch({})
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'template', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, officialTemplate: officialTemplate(CAROUSEL_TEMPLATE_COMPONENTS),
    }, 'token-media')
    assertEquals(result.result.ok, false)
    assertEquals(result.result.rawError?.toLowerCase().includes('carrossel'), true)
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 3) free dentro da janela, sem interativa, envia texto', async () => {
  const supabase = fakeSupabase({ lastInboundAt: NOW_ISO })
  const fetchStub = stubFetch({ lastInboundAt: NOW_ISO })
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'free', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Oi, tudo bem?',
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'free')
    assertEquals(result.renderedText, 'Oi, tudo bem?')
    assertEquals(fetchStub.calls.length, 1)
    assertEquals((fetchStub.capturedBodies[0] as { text?: { body?: string } }).text?.body, 'Oi, tudo bem?')
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 4) free dentro da janela, COM interativa, monta corpo interativo', async () => {
  const supabase = fakeSupabase({ lastInboundAt: NOW_ISO })
  const fetchStub = stubFetch({ lastInboundAt: NOW_ISO })
  const interactive: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Sim', id: 'yes' }] }
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'free', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Voce tem interesse?', interactive,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'free')
    const body = fetchStub.capturedBodies[0] as { type?: string; interactive?: { type?: string } }
    assertEquals(body.type, 'interactive')
    assertEquals(body.interactive?.type, 'button')
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 5) free fora da janela nunca chama a Meta, devolve erro sintetico 131047', async () => {
  const supabase = fakeSupabase({ lastInboundAt: null })
  const fetchStub = stubFetch({ lastInboundAt: null })
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'free', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Oi',
    }, 'token-media')
    assertEquals(result.result.ok, false)
    assertEquals(fetchStub.calls.length, 0)
    const parsed = JSON.parse(result.result.rawError ?? '{}') as { error?: { code?: number } }
    assertEquals(parsed.error?.code, 131047)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 6) combined dentro da janela comporta-se como free', async () => {
  const supabase = fakeSupabase({ lastInboundAt: NOW_ISO })
  const fetchStub = stubFetch({ lastInboundAt: NOW_ISO })
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'combined', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Oi, tudo bem?', officialTemplate: officialTemplate(SIMPLE_TEMPLATE_COMPONENTS), templateBindings: BINDINGS,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'free')
    assertEquals(fetchStub.calls.length, 1)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 7) combined dentro da janela mas Meta recusa com 131047 (corrida) cai pro template na mesma chamada', async () => {
  const supabase = fakeSupabase({ lastInboundAt: NOW_ISO })
  const fetchStub = stubFetch({
    lastInboundAt: NOW_ISO,
    messagesResponses: [
      { ok: false, status: 400, body: { error: { code: 131047, message: 'janela fechou' } } },
      { ok: true, body: { messages: [{ id: 'wamid.template' }] } },
    ],
  })
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'combined', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Oi, tudo bem?', officialTemplate: officialTemplate(SIMPLE_TEMPLATE_COMPONENTS), templateBindings: BINDINGS,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'template')
    assertEquals(fetchStub.calls.length, 2)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 8) combined fora da janela vai direto pro template, nunca tenta free', async () => {
  const supabase = fakeSupabase({ lastInboundAt: OLD_ISO })
  const fetchStub = stubFetch({ lastInboundAt: OLD_ISO })
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'combined', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD, freeText: 'Oi, tudo bem?', officialTemplate: officialTemplate(SIMPLE_TEMPLATE_COMPONENTS), templateBindings: BINDINGS,
    }, 'token-media')
    assertEquals(result.result.ok, true)
    assertEquals(result.variant, 'template')
    assertEquals(fetchStub.calls.length, 1) // só a chamada do template -- nenhuma tentativa de rede pro caminho livre
  } finally {
    fetchStub.restore()
  }
})

Deno.test('dispatchMetaMessage - 9) template sem officialTemplate resolvido devolve erro claro sem lancar excecao', async () => {
  const supabase = throwingSupabase()
  const fetchStub = stubFetch({})
  try {
    const result = await dispatchMetaMessage({
      supabase, mode: 'template', instanceId: 'inst-1', phoneNumberId: '123', to: '5581999999999',
      lead: LEAD,
    }, 'token-media')
    assertEquals(result.result.ok, false)
    assertEquals(typeof result.result.rawError, 'string')
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})
