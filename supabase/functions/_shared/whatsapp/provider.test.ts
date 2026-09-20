// supabase/functions/_shared/whatsapp/provider.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendViaMetaOfficial, markMetaMessageAsRead } from './provider.ts'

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

// Variante do stubFetch que captura o body da requisição -- usada pra inspecionar
// o payload montado por sendViaMetaOfficial (ex.: caption de mídia).
function stubFetchCapture(response: { ok: boolean; status: number; body: string }): { restore: () => void; getCapturedBody: () => unknown } {
  const original = globalThis.fetch
  let capturedBody: unknown
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.body) capturedBody = JSON.parse(init.body as string)
    return {
      ok: response.ok,
      status: response.status,
      text: async () => response.body,
    }
    // deno-lint-ignore no-explicit-any
  }) as any
  return {
    restore: () => {
      globalThis.fetch = original
    },
    getCapturedBody: () => capturedBody,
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

Deno.test('sendViaMetaOfficial - envio de mídia com texto inclui caption no objeto da mídia', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.IMG1' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'x',
      phoneNumberId: '123',
      to: '5581999999999',
      text: 'Legenda da imagem',
      mediaUrl: 'https://example.com/foto.jpg',
      mediaType: 'image',
    })
    assertEquals(result.ok, true)
    const body = getCapturedBody() as { image?: { link?: string; caption?: string } }
    assertEquals(body.image?.link, 'https://example.com/foto.jpg')
    assertEquals(body.image?.caption, 'Legenda da imagem')
  } finally {
    restore()
  }
})

Deno.test('sendViaMetaOfficial - envio de áudio com texto NÃO inclui caption (Meta não suporta pra audio)', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.AUD1' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'x',
      phoneNumberId: '123',
      to: '5581999999999',
      text: 'Texto que não deveria virar caption',
      mediaUrl: 'https://example.com/audio.ogg',
      mediaType: 'audio',
    })
    assertEquals(result.ok, true)
    const body = getCapturedBody() as { audio?: { link?: string; caption?: string } }
    assertEquals(body.audio?.link, 'https://example.com/audio.ogg')
    assertEquals('caption' in (body.audio ?? {}), false)
  } finally {
    restore()
  }
})

// markMetaMessageAsRead -- mesma superfície de falha de sendViaMetaOfficial
// (erro de RPC vs. token ausente vs. resposta da Graph API), replicando o
// mesmo padrão de teste. sendViaMetaOfficial já teve um bug real onde erro de
// RPC (ex.: permission denied) era confundido com "token não encontrado"
// (commit 8045348) -- só foi pego por teste, não por revisão de código.

Deno.test('markMetaMessageAsRead - erro da RPC (ex.: permissão negada) não é confundido com token ausente', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'permission denied for function get_meta_token' } })
  const result = await markMetaMessageAsRead(supabase, 'inst-1', '123', 'wamid.INBOUND1')
  assertEquals(result.ok, false)
  assertEquals(result.status, 0)
  assertEquals(result.rawError?.includes('permission denied'), true)
})

Deno.test('markMetaMessageAsRead - token genuinamente ausente retorna mensagem clara', async () => {
  const supabase = fakeSupabase({ data: null, error: null })
  const result = await markMetaMessageAsRead(supabase, 'inst-1', '123', 'wamid.INBOUND1')
  assertEquals(result.ok, false)
  assertEquals(result.rawError, 'Token de acesso da Meta não encontrado')
})

Deno.test('markMetaMessageAsRead - sucesso retorna ok=true com o status da Graph API', async () => {
  const restore = stubFetch({ ok: true, status: 200, body: JSON.stringify({ success: true }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await markMetaMessageAsRead(supabase, 'inst-1', '123', 'wamid.INBOUND1')
    assertEquals(result.ok, true)
    assertEquals(result.status, 200)
    assertEquals(result.rawError, undefined)
  } finally {
    restore()
  }
})

Deno.test('markMetaMessageAsRead - falha da Graph API retorna rawError cru', async () => {
  const restore = stubFetch({ ok: false, status: 400, body: JSON.stringify({ error: { code: 100, message: 'Invalid parameter' } }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await markMetaMessageAsRead(supabase, 'inst-1', '123', 'wamid.INBOUND1')
    assertEquals(result.ok, false)
    assertEquals(result.status, 400)
    assertEquals(result.rawError, JSON.stringify({ error: { code: 100, message: 'Invalid parameter' } }))
  } finally {
    restore()
  }
})

Deno.test('markMetaMessageAsRead - monta o payload correto (status=read, message_id=wamid recebido)', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ success: true }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    await markMetaMessageAsRead(supabase, 'inst-1', '123', 'wamid.INBOUND1')
    const body = getCapturedBody() as { messaging_product?: string; status?: string; message_id?: string }
    assertEquals(body.messaging_product, 'whatsapp')
    assertEquals(body.status, 'read')
    assertEquals(body.message_id, 'wamid.INBOUND1')
  } finally {
    restore()
  }
})
