import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resolveSendTimeMedia } from './template-send-media.ts'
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

Deno.test('resolveSendTimeMedia - template sem header nao tenta baixar nada', async () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null) // lançaria se tentasse baixar
  const result = await resolveSendTimeMedia(supabase, tpl, {}, 'phone1', 'token')
  assertEquals(result, {})
})

Deno.test('resolveSendTimeMedia - header TEXT nao tenta baixar nada', async () => {
  const tpl = parseTemplateComponents([{ type: 'HEADER', format: 'TEXT', text: 'Ola {{1}}' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(null)
  const result = await resolveSendTimeMedia(supabase, tpl, {}, 'phone1', 'token')
  assertEquals(result, {})
})

Deno.test('resolveSendTimeMedia - header IMAGE com media_assets.header presente baixa e sobe, devolve media id', async () => {
  const tpl = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1, 2, 3]))
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media123' } }])
  const result = await resolveSendTimeMedia(supabase, tpl, { header: 'org1/header.png' }, 'phone1', 'token', fetchImpl)
  assertEquals(result, { header: { id: 'media123' } })
})

Deno.test('resolveSendTimeMedia - header IMAGE mas media_assets.header ausente lanca erro claro', async () => {
  const tpl = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1]))
  let threw = false
  try {
    await resolveSendTimeMedia(supabase, tpl, {}, 'phone1', 'token')
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('media_assets.header'), true)
  }
  assertEquals(threw, true)
})

Deno.test('resolveSendTimeMedia - falha no upload lanca erro com a mensagem da Meta', async () => {
  const tpl = parseTemplateComponents([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'corpo' }])
  const supabase = fakeSupabaseStorage(new Uint8Array([1, 2, 3]))
  const fetchImpl = fakeFetch([{ ok: false, body: { error: { message: 'boom' } } }])
  let threw = false
  try {
    await resolveSendTimeMedia(supabase, tpl, { header: 'org1/header.png' }, 'phone1', 'token', fetchImpl)
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('Falha no upload'), true)
  }
  assertEquals(threw, true)
})

function fakeSupabaseMultiFile(filesByPath: Record<string, Uint8Array>) {
  return {
    storage: {
      from: () => ({
        download: async (path: string) => {
          const bytes = filesByPath[path]
          return bytes ? { data: { arrayBuffer: async () => bytes.buffer }, error: null } : { data: null, error: { message: 'not found' } }
        },
      }),
    },
  }
}

const CARROSSEL = parseTemplateComponents([
  { type: 'BODY', text: 'Ofertas!' },
  {
    type: 'CAROUSEL',
    cards: [
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 1' }] },
      { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 2' }] },
    ],
  },
])

Deno.test('resolveSendTimeMedia - carrossel com media_assets.cards preenchido resolve cada card na ordem', async () => {
  const supabase = fakeSupabaseMultiFile({ 'org1/card1.jpg': new Uint8Array([1]), 'org1/card2.jpg': new Uint8Array([2]) })
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media-card-1' } }, { ok: true, body: { id: 'media-card-2' } }])
  const result = await resolveSendTimeMedia(supabase, CARROSSEL, { cards: ['org1/card1.jpg', 'org1/card2.jpg'] }, 'phone1', 'token', fetchImpl)
  assertEquals(result.cards, [{ id: 'media-card-1' }, { id: 'media-card-2' }])
})

Deno.test('resolveSendTimeMedia - carrossel com media_assets.cards faltando um card lanca erro claro identificando o card', async () => {
  const supabase = fakeSupabaseMultiFile({ 'org1/card1.jpg': new Uint8Array([1]) })
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media-card-1' } }])
  let threw = false
  try {
    await resolveSendTimeMedia(supabase, CARROSSEL, { cards: ['org1/card1.jpg'] }, 'phone1', 'token', fetchImpl)
  } catch (e) {
    threw = true
    assertEquals((e as Error).message.includes('Card 2'), true)
    assertEquals((e as Error).message.includes('media_assets.cards'), true)
  }
  assertEquals(threw, true)
})

Deno.test('resolveSendTimeMedia - template nao-carrossel nunca tenta resolver cards mesmo se mediaAssets.cards vier preenchido por engano', async () => {
  const tpl = parseTemplateComponents([{ type: 'BODY', text: 'sem header' }])
  const supabase = fakeSupabaseMultiFile({})
  const result = await resolveSendTimeMedia(supabase, tpl, { cards: ['org1/x.jpg'] }, 'phone1', 'token')
  assertEquals(result, {})
})
