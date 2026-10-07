// Task 21 do plano BSUID: dispatchMetaMessage com destinatário por BSUID.
// meta-dispatch.test.ts continua provando o caminho por telefone; aqui:
//  - sem `to` e com `recipientBsuid`: o corpo vai com `recipient` (sem `to`), nos
//    3 modos (template / livre / combinado), e a janela de 24h consulta as
//    mensagens do lead por contact_bsuid;
//  - com telefone E BSUID: o telefone vence, nos dois lugares (envio e janela).

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { dispatchMetaMessage, type DispatchMetaMessageParams, type OfficialTemplateRow } from './meta-dispatch.ts'

const BSUID = 'US.13491208655302741918'
const PHONE = '5581999999999'
const RECENT = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()

const TEMPLATE: OfficialTemplateRow = {
  name: 'boas_vindas', language: 'pt_BR', parameter_format: 'POSITIONAL',
  components: [{ type: 'BODY', text: 'Ola {{1}}, tudo bem?' }], media_assets: null,
}
const BINDINGS = { v: 1, body: { '1': { src: 'lead', field: 'nome' } } } as const

interface Harness {
  // deno-lint-ignore no-explicit-any
  supabase: any
  windowQueries: string[]
  sentBodies: Array<Record<string, unknown>>
  restore: () => void
}

// `inbound` = em qual coluna existe uma mensagem inbound recente ('phone' | 'contact_bsuid' | null).
function harness(inbound: 'phone' | 'contact_bsuid' | null): Harness {
  const windowQueries: string[] = []
  const sentBodies: Array<Record<string, unknown>> = []
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: any, init?: RequestInit) => {
    if (String(url).endsWith('/messages')) {
      sentBodies.push(JSON.parse(String(init?.body)))
      return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: 'wamid.D' }] }) }
    }
    throw new Error(`fetch inesperado: ${url}`)
  }) as any
  const supabase = {
    rpc: () => Promise.resolve({ data: 'fake-token', error: null }),
    from: (table: string) => {
      if (table !== 'whatsapp_messages') throw new Error(`tabela não esperada: ${table}`)
      const filters: Record<string, string> = {}
      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select: () => builder,
        eq: (c: string, v: string) => { filters[c] = v; return builder },
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => {
          const column = filters.contact_bsuid ? 'contact_bsuid' : filters.lead_id ? 'lead_id' : 'phone'
          windowQueries.push(column)
          return Promise.resolve({ data: column === inbound ? { sent_at: RECENT } : null, error: null })
        },
      }
      return builder
    },
    storage: { from: () => ({ download: () => Promise.reject(new Error('download não esperado')) }) },
  }
  return { supabase, windowQueries, sentBodies, restore: () => { globalThis.fetch = original } }
}

function params(h: Harness, over: Partial<DispatchMetaMessageParams>): DispatchMetaMessageParams {
  return {
    supabase: h.supabase, mode: 'free', instanceId: 'inst-1', phoneNumberId: '123456',
    lead: { name: 'Maria' }, freeText: 'Olá, tudo bem?', ...over,
  } as DispatchMetaMessageParams
}

Deno.test('dispatch BSUID - modo livre, sem telefone, com mensagem recente do BSUID: envia por recipient', async () => {
  const h = harness('contact_bsuid')
  try {
    const { result, variant } = await dispatchMetaMessage(params(h, { recipientBsuid: BSUID }), 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(variant, 'free')
    assertEquals(h.windowQueries, ['contact_bsuid'])
    assertEquals(h.sentBodies[0], { messaging_product: 'whatsapp', recipient_type: 'individual', recipient: BSUID, type: 'text', text: { body: 'Olá, tudo bem?' } })
  } finally { h.restore() }
})

Deno.test('dispatch BSUID - modo livre, sem telefone e sem mensagem recente: 131047 sintético e NADA é enviado', async () => {
  const h = harness(null)
  try {
    const { result } = await dispatchMetaMessage(params(h, { recipientBsuid: BSUID }), 'fake-token')
    assertEquals(result.ok, false)
    assertEquals(String(result.rawError).includes('131047'), true)
    assertEquals(h.sentBodies.length, 0)
  } finally { h.restore() }
})

Deno.test('dispatch BSUID - modo template, sem telefone: envia o template por recipient e NÃO checa a janela', async () => {
  const h = harness(null)
  try {
    const { result, variant } = await dispatchMetaMessage(
      params(h, { mode: 'template', recipientBsuid: BSUID, officialTemplate: TEMPLATE, templateBindings: BINDINGS, lead: { name: 'Maria' } }), 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(variant, 'template')
    assertEquals(h.windowQueries.length, 0)
    const body = h.sentBodies[0]
    assertEquals(body.recipient, BSUID)
    assertEquals(body.recipient_type, 'individual')
    assertEquals('to' in body, false)
    assertEquals(body.type, 'template')
  } finally { h.restore() }
})

Deno.test('dispatch BSUID - modo combinado, sem telefone e janela fechada: cai no template, ainda por recipient', async () => {
  const h = harness(null)
  try {
    const { result, variant } = await dispatchMetaMessage(
      params(h, { mode: 'combined', recipientBsuid: BSUID, officialTemplate: TEMPLATE, templateBindings: BINDINGS }), 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(variant, 'template')
    assertEquals(h.sentBodies.length, 1)
    assertEquals(h.sentBodies[0].recipient, BSUID)
  } finally { h.restore() }
})

Deno.test('dispatch BSUID - telefone E BSUID: o telefone vence no envio e na janela (BSUID nunca é consultado)', async () => {
  const h = harness('phone')
  try {
    const { result } = await dispatchMetaMessage(params(h, { to: PHONE, recipientBsuid: BSUID }), 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(h.windowQueries, ['phone'])
    assertEquals(h.sentBodies[0], { messaging_product: 'whatsapp', to: PHONE, type: 'text', text: { body: 'Olá, tudo bem?' } })
  } finally { h.restore() }
})
