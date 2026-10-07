// Task 21 do plano BSUID: envio por BSUID (`recipient`) no provider da Meta.
// provider-body-golden.test.ts continua provando que, com telefone (`to`), o
// corpo inteiro é o de sempre; este arquivo prova as regras NOVAS:
//  - sem `to` e com `recipientBsuid`: corpo com `recipient_type: "individual"` e
//    `recipient`, SEM `to`;
//  - com os dois: telefone vence e o corpo é o de telefone (nunca mandar os dois);
//  - sem nenhum: falha ANTES de qualquer rede (nem o token é buscado).

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendViaMetaOfficial, type MetaSendParams } from './provider.ts'
import { buildPositionalParameters } from './template-params.ts'

const BSUID = 'US.13491208655302741918'

interface Outcome {
  result: Awaited<ReturnType<typeof sendViaMetaOfficial>>
  bodies: unknown[]
  rpcCalls: number
}

async function run(params: Partial<MetaSendParams>): Promise<Outcome> {
  const original = globalThis.fetch
  const bodies: unknown[] = []
  let rpcCalls = 0
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)))
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: 'wamid.BSUID' }] }) }
  }) as any
  try {
    // deno-lint-ignore no-explicit-any
    const supabase: any = { rpc: async () => { rpcCalls++; return { data: 'fake-access-token', error: null } } }
    const result = await sendViaMetaOfficial(supabase, { instanceId: 'inst-1', phoneNumberId: '123456', ...params } as MetaSendParams)
    return { result, bodies, rpcCalls }
  } finally {
    globalThis.fetch = original
  }
}

Deno.test('envio por BSUID - texto: corpo com recipient_type e recipient, SEM `to`', async () => {
  const { result, bodies } = await run({ recipientBsuid: BSUID, text: 'Olá' })
  assertEquals(result.ok, true)
  assertEquals(bodies[0], { messaging_product: 'whatsapp', recipient_type: 'individual', recipient: BSUID, type: 'text', text: { body: 'Olá' } })
})

Deno.test('envio por BSUID - template: mesmo corpo de template, trocando só o destinatário', async () => {
  const { bodies } = await run({
    recipientBsuid: BSUID,
    template: { name: 'boas_vindas', language: 'pt_BR', components: [{ type: 'body', parameters: buildPositionalParameters(['nome'], { name: 'Maria' }) }] },
  })
  const body = bodies[0] as Record<string, unknown>
  assertEquals(body.recipient, BSUID)
  assertEquals(body.recipient_type, 'individual')
  assertEquals('to' in body, false)
  assertEquals(body.type, 'template')
  assertEquals((body.template as Record<string, unknown>).name, 'boas_vindas')
})

Deno.test('envio por BSUID - imagem com legenda e documento', async () => {
  const image = (await run({ recipientBsuid: BSUID, text: 'Legenda', mediaUrl: 'https://example.com/foto.jpg', mediaType: 'image' })).bodies[0]
  assertEquals(image, {
    messaging_product: 'whatsapp', recipient_type: 'individual', recipient: BSUID, type: 'image',
    image: { link: 'https://example.com/foto.jpg', caption: 'Legenda' },
  })
  const doc = (await run({ recipientBsuid: BSUID, mediaUrl: 'https://example.com/a.pdf', mediaType: 'document' })).bodies[0] as Record<string, unknown>
  assertEquals(doc.recipient, BSUID)
  assertEquals('to' in doc, false)
})

Deno.test('envio por BSUID - interativa: corpo pronto é mesclado e o destinatário é o BSUID', async () => {
  const { bodies } = await run({
    recipientBsuid: BSUID,
    interactiveBody: { type: 'interactive', interactive: { type: 'button', body: { text: 'Quer?' }, action: { buttons: [] } } },
  })
  const body = bodies[0] as Record<string, unknown>
  assertEquals(body.recipient, BSUID)
  assertEquals(body.recipient_type, 'individual')
  assertEquals('to' in body, false)
  assertEquals(body.type, 'interactive')
})

Deno.test('envio com telefone E BSUID: o telefone vence e o corpo é o de telefone (nunca os dois)', async () => {
  const { bodies } = await run({ to: '5581999999999', recipientBsuid: BSUID, text: 'Olá' })
  assertEquals(bodies[0], { messaging_product: 'whatsapp', to: '5581999999999', type: 'text', text: { body: 'Olá' } })
})

Deno.test('envio sem destinatário (nem telefone nem BSUID): falha antes de qualquer rede, sem buscar o token', async () => {
  const { result, bodies, rpcCalls } = await run({ text: 'Olá' })
  assertEquals(result.ok, false)
  assertEquals(result.status, 0)
  assertEquals(String(result.rawError).includes('Destinatário ausente'), true)
  assertEquals(bodies.length, 0)
  assertEquals(rpcCalls, 0)
})

Deno.test('envio com `to` vazio mantém o comportamento de hoje (vai pelo ramo de telefone, não vira BSUID)', async () => {
  const { bodies } = await run({ to: '', recipientBsuid: BSUID, text: 'Olá' })
  assertEquals((bodies[0] as Record<string, unknown>).to, '')
  assertEquals('recipient' in (bodies[0] as Record<string, unknown>), false)
})
