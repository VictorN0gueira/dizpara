// supabase/functions/_shared/whatsapp/meta.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { metaGraphDelete, metaGraphPost } from './meta.ts'

function stubFetch(status: number, body: string) {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => new Response(body, { status })) as any
  return () => { globalThis.fetch = original }
}

function stubFetchCapture(status: number, body: string) {
  const original = globalThis.fetch
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return new Response(body, { status })
  }) as any
  return {
    restore: () => { globalThis.fetch = original },
    getCapturedUrl: () => capturedUrl,
    getCapturedInit: () => capturedInit,
  }
}

Deno.test('metaGraphDelete - sucesso retorna ok=true com o corpo cru', async () => {
  const restore = stubFetch(200, '{"success":true}')
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=teste', 'fake-token')
    assertEquals(result.ok, true)
    assertEquals(result.status, 200)
    assertEquals(result.rawBody, '{"success":true}')
  } finally {
    restore()
  }
})

Deno.test('metaGraphDelete - usa metodo DELETE e Bearer no header', async () => {
  const stub = stubFetchCapture(200, '{"success":true}')
  try {
    await metaGraphDelete('/123456/message_templates?name=teste', 'meu-token-123')
    assertEquals(stub.getCapturedInit()?.method, 'DELETE')
    // deno-lint-ignore no-explicit-any
    const headers = stub.getCapturedInit()?.headers as any
    assertEquals(headers.Authorization, 'Bearer meu-token-123')
  } finally {
    stub.restore()
  }
})

Deno.test('metaGraphDelete - falha da Meta retorna ok=false com status real', async () => {
  const restore = stubFetch(400, '{"error":{"code":100,"message":"Invalid parameter"}}')
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=inexistente', 'fake-token')
    assertEquals(result.ok, false)
    assertEquals(result.status, 400)
  } finally {
    restore()
  }
})

Deno.test('metaGraphDelete - erro de rede retorna ok=false status=0', async () => {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error('network down') }) as any
  try {
    const result = await metaGraphDelete('/123456/message_templates?name=teste', 'fake-token')
    assertEquals(result.ok, false)
    assertEquals(result.status, 0)
    assertEquals(result.rawBody, 'network down')
  } finally {
    globalThis.fetch = original
  }
})

// metaGraphPost -- usado por sendViaMetaOfficial/markMetaMessageAsRead
// (provider.ts), únicos caminhos cujo rawBody chega em classifyMetaError
// (meta-errors.ts). Por isso o prefixo "NETWORK_ERROR:" é aplicado só aqui,
// não em metaGraphDelete/metaGraphGet acima (que não alimentam
// classifyMetaError hoje).

Deno.test('metaGraphPost - sucesso retorna ok=true com o corpo cru', async () => {
  const restore = stubFetch(200, '{"messages":[{"id":"wamid.ABC123"}]}')
  try {
    const result = await metaGraphPost('/123456/messages', 'fake-token', { messaging_product: 'whatsapp' })
    assertEquals(result.ok, true)
    assertEquals(result.status, 200)
    assertEquals(result.rawBody, '{"messages":[{"id":"wamid.ABC123"}]}')
  } finally {
    restore()
  }
})

Deno.test('metaGraphPost - erro HTTP real da Meta (resposta com JSON de erro) NÃO é prefixado com NETWORK_ERROR:', async () => {
  const restore = stubFetch(400, '{"error":{"code":131047}}')
  try {
    const result = await metaGraphPost('/123456/messages', 'fake-token', {})
    assertEquals(result.ok, false)
    assertEquals(result.status, 400)
    assertEquals(result.rawBody, '{"error":{"code":131047}}')
    assertEquals(result.rawBody.startsWith('NETWORK_ERROR:'), false)
  } finally {
    restore()
  }
})

// Achado real (ver CLAUDE.md / meta-errors.ts): antes desta correção, uma
// falha de rede/timeout do NOSSO lado (fetch rejeitando, ex.: AbortSignal.timeout)
// virava rawBody = e.message puro (ex.: "TimeoutError: ..."), que
// classifyMetaError não conseguia distinguir de um erro real da Meta -- o
// JSON.parse falhava e caía em 'unknown', que É retentado automaticamente
// (retry-policy.ts), arriscando duplicar a mensagem enviada. O prefixo
// "NETWORK_ERROR:" resolve isso.
Deno.test('metaGraphPost - erro de rede/timeout do fetch (catch) prefixa rawBody com NETWORK_ERROR:, distinguível de resposta HTTP real', async () => {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error('TimeoutError: The operation was aborted due to timeout') }) as any
  try {
    const result = await metaGraphPost('/123456/messages', 'fake-token', {})
    assertEquals(result.ok, false)
    assertEquals(result.status, 0)
    assertEquals(result.rawBody.startsWith('NETWORK_ERROR:'), true)
    assertEquals(result.rawBody.includes('aborted due to timeout'), true)
  } finally {
    globalThis.fetch = original
  }
})
