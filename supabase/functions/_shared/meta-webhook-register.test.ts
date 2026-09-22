import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { registerMetaWebhook } from './meta-webhook-register.ts'

// Mesmo padrão de stub de meta-embedded-signup-callback/coexistence.test.ts --
// substitui globalThis.fetch temporariamente e restaura no finally. Aqui
// também contamos chamadas, pra confirmar o caso de guard (token ausente)
// nunca chega a chamar fetch, não só que o retorno bate.
function stubFetch(status: number, body: string) {
  const original = globalThis.fetch
  let calls = 0
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { calls++; return new Response(body, { status }) }) as any
  return { restore: () => { globalThis.fetch = original }, getCalls: () => calls }
}

function stubFetchThrows(message: string) {
  const original = globalThis.fetch
  let calls = 0
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { calls++; throw new Error(message) }) as any
  return { restore: () => { globalThis.fetch = original }, getCalls: () => calls }
}

const ORIGINAL_VERIFY_TOKEN = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')

function setVerifyToken(value: string | undefined) {
  if (value === undefined) {
    Deno.env.delete('META_WEBHOOK_VERIFY_TOKEN')
  } else {
    Deno.env.set('META_WEBHOOK_VERIFY_TOKEN', value)
  }
}

function restoreVerifyToken() {
  setVerifyToken(ORIGINAL_VERIFY_TOKEN)
}

Deno.test('registerMetaWebhook - token de verificação ausente retorna failure sem nunca chamar fetch', async () => {
  setVerifyToken(undefined)
  const stub = stubFetch(200, '{}')
  try {
    const result = await registerMetaWebhook('55511', 'tok')
    assertEquals(result.success, false)
    assertEquals(typeof result.error, 'string')
    assertEquals(stub.getCalls(), 0)
  } finally {
    stub.restore()
    restoreVerifyToken()
  }
})

Deno.test('registerMetaWebhook - sucesso (fetch ok) retorna success=true', async () => {
  setVerifyToken('verify-token-123')
  const stub = stubFetch(200, '{}')
  try {
    const result = await registerMetaWebhook('55511', 'tok')
    assertEquals(result, { success: true })
    assertEquals(stub.getCalls(), 1)
  } finally {
    stub.restore()
    restoreVerifyToken()
  }
})

Deno.test('registerMetaWebhook - Graph API responde não-ok retorna failure com o texto da resposta', async () => {
  setVerifyToken('verify-token-123')
  const stub = stubFetch(400, 'motivo real da rejeição da Meta')
  try {
    const result = await registerMetaWebhook('55511', 'tok')
    assertEquals(result.success, false)
    assertEquals(result.error?.includes('motivo real da rejeição da Meta'), true)
    assertEquals(result.error?.includes('400'), true)
  } finally {
    stub.restore()
    restoreVerifyToken()
  }
})

Deno.test('registerMetaWebhook - exceção de rede retorna failure sem propagar a exceção', async () => {
  setVerifyToken('verify-token-123')
  const stub = stubFetchThrows('network down')
  try {
    const result = await registerMetaWebhook('55511', 'tok')
    assertEquals(result.success, false)
    assertEquals(result.error, 'network down')
  } finally {
    stub.restore()
    restoreVerifyToken()
  }
})
