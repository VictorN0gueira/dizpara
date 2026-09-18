// supabase/functions/_shared/whatsapp/provider.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendViaMetaOfficial } from './provider.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabase(rpcResult: { data: unknown; error: unknown }): any {
  return { rpc: async () => rpcResult }
}

function stubFetch(response: { ok: boolean; status: number; body: string }): () => void {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => ({
    ok: response.ok,
    status: response.status,
    text: async () => response.body,
    // deno-lint-ignore no-explicit-any
  })) as any
  return () => {
    globalThis.fetch = original
  }
}

Deno.test('sendViaMetaOfficial - erro da RPC (ex.: permissão negada) não é confundido com token ausente', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'permission denied for function get_meta_token' } })
  const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
  assertEquals(result.ok, false)
  assertEquals(result.status, 0)
  assertEquals(result.rawError?.includes('permission denied'), true)
})

Deno.test('sendViaMetaOfficial - token genuinamente ausente retorna mensagem clara', async () => {
  const supabase = fakeSupabase({ data: null, error: null })
  const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
  assertEquals(result.ok, false)
  assertEquals(result.rawError, 'Token de acesso da Meta não encontrado para esta instância')
})

Deno.test('sendViaMetaOfficial - envio de texto com sucesso extrai wamid', async () => {
  const restore = stubFetch({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.ABC123' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
    assertEquals(result.ok, true)
    assertEquals(result.waMessageId, 'wamid.ABC123')
  } finally {
    restore()
  }
})

Deno.test('sendViaMetaOfficial - falha da Graph API retorna rawError cru', async () => {
  const restore = stubFetch({ ok: false, status: 400, body: JSON.stringify({ error: { code: 131047 } }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
    assertEquals(result.ok, false)
    assertEquals(result.status, 400)
    assertEquals(result.rawError, JSON.stringify({ error: { code: 131047 } }))
  } finally {
    restore()
  }
})
