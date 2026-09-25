import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveTemplateMedia } from './template-media-resolve.ts'
import { parseTemplateComponents } from './template-parse.ts'

function fakeSupabaseStorage(fileBytes: Uint8Array | null) {
  return {
    storage: {
      from: () => ({
        download: async () => fileBytes
          ? { data: { arrayBuffer: async () => fileBytes.buffer }, error: null }
          : { data: null, error: { message: 'not found' } },
      }),
    },
  }
}

// deno-lint-ignore no-explicit-any
function fakeFetch(responses: { ok: boolean; body: unknown }[]): typeof fetch {
  let call = 0
  return (async (..._args: any[]) => {
    const r = responses[call++]
    return { ok: r.ok, json: async () => r.body, text: async () => JSON.stringify(r.body) } as any
  }) as typeof fetch
}

Deno.test('resolveTemplateMedia - header de imagem sem handle é resolvido via upload', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1, 2, 3]))
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'upload:x' } }, { ok: true, body: { h: 'handle123' } }])
  const result = await resolveTemplateMedia(supabase, parsed, { header: 'org1/header.png' }, 'token', 'app1', fetchImpl)
  assertEquals(result.header, { format: 'IMAGE', exampleHandle: 'handle123' })
})

Deno.test('resolveTemplateMedia - header já com exampleHandle não tenta baixar/subir de novo', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['ja-tenho'] } }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null) // lançaria se tentasse baixar
  const result = await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  assertEquals(result.header, { format: 'IMAGE', exampleHandle: 'ja-tenho' })
})

Deno.test('resolveTemplateMedia - header de mídia sem path em mediaAssets lança erro claro', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1]))
  let threw = false
  try {
    await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('cabeçalho'), true)
  }
  assertEquals(threw, true)
})

Deno.test('resolveTemplateMedia - carrossel resolve mídia de cada card independentemente', async () => {
  const parsed = parseTemplateComponents([
    { type: 'BODY', text: 'corpo' },
    { type: 'CAROUSEL', cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'c1' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'c2' }] },
    ] },
  ])
  const supabase = fakeSupabaseStorage(new Uint8Array([1]))
  const fetchImpl = fakeFetch([
    { ok: true, body: { id: 'upload:1' } }, { ok: true, body: { h: 'h1' } },
    { ok: true, body: { id: 'upload:2' } }, { ok: true, body: { h: 'h2' } },
  ])
  const result = await resolveTemplateMedia(supabase, parsed, { cards: ['org1/c0.png', 'org1/c1.png'] }, 'token', 'app1', fetchImpl)
  assertEquals(result.cards[0].header, { format: 'IMAGE', exampleHandle: 'h1' })
  assertEquals(result.cards[1].header, { format: 'IMAGE', exampleHandle: 'h2' })
})

Deno.test('resolveTemplateMedia - template só-texto (sem header de mídia) não tenta baixar nada', async () => {
  const parsed = parseTemplateComponents([{ type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null)
  const result = await resolveTemplateMedia(supabase, parsed, {}, 'token', 'app1')
  assertEquals(result.header, null)
})

Deno.test('resolveTemplateMedia - falha no download propaga erro claro (não engole)', async () => {
  const parsed = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null)
  let threw = false
  try {
    await resolveTemplateMedia(supabase, parsed, { header: 'org1/x.png' }, 'token', 'app1')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('Falha ao baixar'), true)
  }
  assertEquals(threw, true)
})
