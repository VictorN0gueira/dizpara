// supabase/functions/_shared/whatsapp/provider.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendViaMetaOfficial, markMetaMessageAsRead } from './provider.ts'
import { buildPositionalParameters } from './template-params.ts'
import { classifyMetaError } from './meta-errors.ts'
import { isTransientError } from '../retry-policy.ts'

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
function stubFetchCapture(response: { ok: boolean; status: number; body: string }): { restore: () => void; getCapturedBody: () => unknown; wasFetchCalled: () => boolean } {
  const original = globalThis.fetch
  let capturedBody: unknown
  let fetchCallCount = 0
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    fetchCallCount++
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
    // Usado pra confirmar que a validação de template bloqueia o envio ANTES
    // de qualquer chamada de rede -- sem isso, testar "fetch nunca foi
    // chamado" exigiria inferir pelo capturedBody continuar undefined.
    wasFetchCalled: () => fetchCallCount > 0,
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

// Achado real (risco de duplicar mensagem): antes desta correção, uma falha
// de rede/timeout do fetch (nunca chegou a existir uma resposta HTTP real da
// Meta) virava rawError = mensagem crua do erro JS, que classifyMetaError não
// distinguia de um erro real -- caía em 'unknown', que É retentado
// automaticamente até 3x (retry-policy.ts). Se a Meta já tivesse processado
// o envio antes da nossa conexão cair, o retry mandava a MESMA mensagem de
// novo pro mesmo lead. Mesmo raciocínio do 'send_timeout' já usado no
// caminho Evolution (_shared/send-errors.ts) -- aqui replicado pro lado Meta
// via o prefixo "NETWORK_ERROR:" que metaGraphPost (meta.ts) aplica no catch.
Deno.test('sendViaMetaOfficial - erro de rede/timeout do fetch (não resposta HTTP real da Meta) classifica como send_timeout e NÃO é retentado automaticamente', async () => {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error('TimeoutError: The operation was aborted due to timeout') }) as any
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
    assertEquals(result.ok, false)
    assertEquals(result.status, 0)
    assertEquals(result.rawError?.startsWith('NETWORK_ERROR:'), true)

    const kind = classifyMetaError(result.rawError ?? '')
    assertEquals(kind, 'send_timeout')
    assertEquals(isTransientError(kind), false)
  } finally {
    globalThis.fetch = original
  }
})

Deno.test('sendViaMetaOfficial - erro HTTP real da Meta continua classificado normalmente, nunca como send_timeout', async () => {
  const restore = stubFetch({ ok: false, status: 400, body: JSON.stringify({ error: { code: 131047 } }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-token', error: null })
    const result = await sendViaMetaOfficial(supabase, { instanceId: 'x', phoneNumberId: '123', to: '5581999999999', text: 'oi' })
    const kind = classifyMetaError(result.rawError ?? '')
    assertEquals(kind, 'outside_24h_window')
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

// sendViaMetaOfficial com params.template -- Task 5 do Bloco C. Os 3 testes
// abaixo usam os helpers fakeSupabase/stubFetchCapture já existentes acima
// (adaptados: o texto do plano original supunha stubFetchCapture retornando
// getCapturedUrl()/getCapturedInit(), mas o helper real deste arquivo só
// expõe getCapturedBody() -- já com o JSON parseado -- e não capturava se o
// fetch tinha sido chamado; wasFetchCalled() foi adicionado ao helper acima
// especificamente pro terceiro teste, que precisa provar que a Graph API
// nunca foi chamada).

Deno.test('sendViaMetaOfficial - com params.template monta body type=template', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.TEMPLATE123' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1',
      phoneNumberId: '123456',
      to: '5581999999999',
      template: {
        name: 'boas_vindas',
        language: 'pt_BR',
        components: [{ type: 'body', parameters: buildPositionalParameters(['nome'], { name: 'João' }) }],
      },
    })
    assertEquals(result.ok, true)
    assertEquals(result.waMessageId, 'wamid.TEMPLATE123')
    const body = getCapturedBody() as { type?: string; template?: { name?: string; language?: { code?: string }; components?: unknown } }
    assertEquals(body.type, 'template')
    assertEquals(body.template?.name, 'boas_vindas')
    assertEquals(body.template?.language, { code: 'pt_BR' })
    assertEquals(body.template?.components, [{ type: 'body', parameters: [{ type: 'text', text: 'João' }] }])
  } finally {
    restore()
  }
})

Deno.test('sendViaMetaOfficial - params.template tem prioridade sobre text/mediaUrl se ambos vierem', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.X' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1',
      phoneNumberId: '123456',
      to: '5581999999999',
      text: 'isso nunca deveria ser enviado',
      template: { name: 'algum_template', language: 'pt_BR', components: [] },
    })
    const body = getCapturedBody() as { type?: string; text?: unknown }
    assertEquals(body.type, 'template')
    assertEquals('text' in body, false)
  } finally {
    restore()
  }
})

Deno.test('sendViaMetaOfficial - interactiveBody é mesclado direto no payload, ignorando text/template/mediaUrl', async () => {
  const { restore, getCapturedBody } = stubFetchCapture({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.INT1' }] }) })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1',
      phoneNumberId: '123456',
      to: '5581999999999',
      text: 'isso nunca deveria ser enviado',
      mediaUrl: 'https://example.com/ignorado.jpg',
      mediaType: 'image',
      interactiveBody: {
        type: 'interactive',
        interactive: { type: 'button', body: { text: 'oi' }, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'Ok' } }] } },
      },
    })
    assertEquals(result.ok, true)
    assertEquals(result.waMessageId, 'wamid.INT1')
    const body = getCapturedBody() as Record<string, unknown>
    assertEquals(body.messaging_product, 'whatsapp')
    assertEquals(body.to, '5581999999999')
    assertEquals(body.type, 'interactive')
    assertEquals(body.interactive, { type: 'button', body: { text: 'oi' }, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'Ok' } }] } })
    assertEquals('template' in body, false)
    assertEquals('text' in body, false)
    assertEquals('image' in body, false)
  } finally {
    restore()
  }
})

Deno.test('sendViaMetaOfficial - parametros invalidos no template bloqueiam o envio sem chamar a Meta', async () => {
  const { restore, getCapturedBody, wasFetchCalled } = stubFetchCapture({ ok: true, status: 200, body: '{}' })
  try {
    const supabase = fakeSupabase({ data: 'fake-access-token', error: null })
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1',
      phoneNumberId: '123456',
      to: '5581999999999',
      template: {
        name: 'boas_vindas',
        language: 'pt_BR',
        components: [{ type: 'body', parameters: [{ type: 'text', text: '' }] }],
      },
    })
    assertEquals(result.ok, false)
    assertEquals(wasFetchCalled(), false)
    assertEquals(getCapturedBody(), undefined)
  } finally {
    restore()
  }
})
