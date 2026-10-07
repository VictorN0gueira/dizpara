// Golden do CORPO enviado à Graph API por telefone (Task 2 do plano BSUID).
//
// provider.test.ts confere campos soltos (image.link, template.name, ...);
// este arquivo congela a requisição INTEIRA -- URL, método, cabeçalhos e o
// corpo exato -- para cada tipo de mensagem. Existe para que a Task 21
// (campo aditivo `recipientBsuid`) não consiga, nem por engano, mudar o que
// é enviado quando o destino é um telefone: o corpo continua com `to`, e as
// chaves `recipient`/`recipient_type` (exclusivas do envio por BSUID) NÃO
// aparecem.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendViaMetaOfficial, type MetaSendParams } from './provider.ts'
import { buildPositionalParameters } from './template-params.ts'

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

async function send(params: Partial<MetaSendParams>): Promise<Sent> {
  const original = globalThis.fetch
  let sent: Sent | null = null
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent = {
      url,
      method: String(init?.method),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body)),
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: 'wamid.GOLDEN' }] }) }
  }) as any
  try {
    // deno-lint-ignore no-explicit-any
    const supabase: any = { rpc: async () => ({ data: 'fake-access-token', error: null }) }
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: 'inst-1', phoneNumberId: '123456', to: '5581999999999', ...params,
    } as MetaSendParams)
    assertEquals(result.ok, true)
  } finally {
    globalThis.fetch = original
  }
  if (!sent) throw new Error('fetch não foi chamado')
  return sent
}

function assertRequestShell(sent: Sent): void {
  assertEquals(sent.method, 'POST')
  assertEquals(new URL(sent.url).pathname.endsWith('/123456/messages'), true)
  assertEquals(new URL(sent.url).host, 'graph.facebook.com')
  assertEquals(sent.headers['authorization'], 'Bearer fake-access-token')
  assertEquals(sent.headers['content-type'], 'application/json')
}

Deno.test('golden envio por telefone - texto: corpo inteiro', async () => {
  const sent = await send({ text: 'Olá' })
  assertRequestShell(sent)
  assertEquals(sent.body, { messaging_product: 'whatsapp', to: '5581999999999', type: 'text', text: { body: 'Olá' } })
})

Deno.test('golden envio por telefone - texto vazio vira corpo vazio (comportamento atual)', async () => {
  const sent = await send({})
  assertEquals(sent.body, { messaging_product: 'whatsapp', to: '5581999999999', type: 'text', text: { body: '' } })
})

Deno.test('golden envio por telefone - imagem com legenda: corpo inteiro', async () => {
  const sent = await send({ text: 'Legenda', mediaUrl: 'https://example.com/foto.jpg', mediaType: 'image' })
  assertRequestShell(sent)
  assertEquals(sent.body, {
    messaging_product: 'whatsapp', to: '5581999999999', type: 'image',
    image: { link: 'https://example.com/foto.jpg', caption: 'Legenda' },
  })
})

Deno.test('golden envio por telefone - documento sem legenda: corpo inteiro', async () => {
  const sent = await send({ mediaUrl: 'https://example.com/a.pdf', mediaType: 'document' })
  assertEquals(sent.body, {
    messaging_product: 'whatsapp', to: '5581999999999', type: 'document',
    document: { link: 'https://example.com/a.pdf' },
  })
})

Deno.test('golden envio por telefone - template: corpo inteiro', async () => {
  const sent = await send({
    template: {
      name: 'boas_vindas',
      language: 'pt_BR',
      components: [{ type: 'body', parameters: buildPositionalParameters(['nome'], { name: 'João' }) }],
    },
  })
  assertRequestShell(sent)
  assertEquals(sent.body, {
    messaging_product: 'whatsapp', to: '5581999999999', type: 'template',
    template: {
      name: 'boas_vindas',
      language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'João' }] }],
    },
  })
})

Deno.test('golden envio por telefone - interativa: corpo inteiro', async () => {
  const interactive = { type: 'button', body: { text: 'oi' }, action: { buttons: [{ type: 'reply', reply: { id: '1', title: 'Ok' } }] } }
  const sent = await send({ interactiveBody: { type: 'interactive', interactive } })
  assertRequestShell(sent)
  assertEquals(sent.body, { messaging_product: 'whatsapp', to: '5581999999999', type: 'interactive', interactive })
})

Deno.test('golden envio por telefone - NUNCA aparecem as chaves do envio por BSUID', async () => {
  for (const params of [
    { text: 'oi' },
    { text: 'Legenda', mediaUrl: 'https://example.com/foto.jpg', mediaType: 'image' as const },
    { template: { name: 't', language: 'pt_BR', components: [] } },
    { interactiveBody: { type: 'interactive', interactive: { type: 'button' } } },
  ]) {
    const body = (await send(params)).body as Record<string, unknown>
    assertEquals('recipient' in body, false)
    assertEquals('recipient_type' in body, false)
    assertEquals(body.to, '5581999999999')
  }
})
