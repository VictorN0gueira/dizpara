import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resumableUpload, uploadMediaViaPhoneEndpoint } from './meta-media.ts'

function fakeFetch(responses: { ok: boolean; body: unknown }[]): typeof fetch {
  let call = 0
  // deno-lint-ignore no-explicit-any
  return (async (..._args: any[]) => {
    const r = responses[call++]
    return {
      ok: r.ok,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
      // deno-lint-ignore no-explicit-any
    } as any
  }) as typeof fetch
}

Deno.test('resumableUpload - fluxo de 2 passos com sucesso devolve o handle', async () => {
  const fetchImpl = fakeFetch([
    { ok: true, body: { id: 'upload:abc123' } },
    { ok: true, body: { h: '4:xyz:handle' } },
  ])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1, 2, 3]), 'img.png', 'image/png', fetchImpl)
  assertEquals(result, { ok: true, handle: '4:xyz:handle' })
})

Deno.test('resumableUpload - falha no passo 1 (início de sessão) propaga o erro sem tentar o passo 2', async () => {
  const fetchImpl = fakeFetch([{ ok: false, body: { error: 'boom' } }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
  assertEquals(typeof result.rawError, 'string')
})

Deno.test('resumableUpload - passo 1 sem id de sessão é tratado como falha', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: {} }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})

Deno.test('resumableUpload - passo 2 sem handle (h) é tratado como falha', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'upload:abc' } }, { ok: true, body: {} }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})

Deno.test('uploadMediaViaPhoneEndpoint - sucesso devolve o media id', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media123' } }])
  const result = await uploadMediaViaPhoneEndpoint('phone1', 'token1', new Uint8Array([1, 2]), 'image/png', fetchImpl)
  assertEquals(result, { ok: true, mediaId: 'media123' })
})

Deno.test('uploadMediaViaPhoneEndpoint - falha de rede/API propaga o erro', async () => {
  const fetchImpl = fakeFetch([{ ok: false, body: { error: 'boom' } }])
  const result = await uploadMediaViaPhoneEndpoint('phone1', 'token1', new Uint8Array([1]), 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})
