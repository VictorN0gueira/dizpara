// supabase/functions/_shared/whatsapp/meta.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { metaGraphDelete } from './meta.ts'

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
