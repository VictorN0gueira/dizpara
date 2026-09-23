// Achado de segurança: o guard de tamanho antigo (Number(headers.get(
// 'content-length'))) é contornável via Transfer-Encoding: chunked --
// omitir o header inteiramente faz o guard nunca disparar, mas o corpo
// real ainda é lido por inteiro depois, sem limite de verdade. Este teste
// prova que readBodyLimited fecha esse bypass: ele conta bytes REAIS lidos
// do stream, nunca confiando em nenhum header declarado pelo cliente --
// por isso simulamos "chunked" aqui simplesmente NÃO setando content-length
// no Request de teste (undici/Deno's Request não exige o header pra ter
// um body ReadableStream, exatamente como um corpo chunked de verdade).

import { assertEquals, assertRejects } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { MAX_BODY_BYTES, readBodyLimited } from './body-limit.ts'

// Helper: monta um Request cujo body é um ReadableStream puro (sem
// content-length), pra garantir que o teste exercita exatamente o
// caminho "chunked" (bypass do guard antigo), não o caminho de body-como-
// string-simples que o runtime poderia otimizar com content-length implícito.
function makeStreamedRequest(bodyBytes: Uint8Array): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bodyBytes)
      controller.close()
    },
  })
  // duplex: 'half' é exigido pelo runtime ao passar um ReadableStream como body.
  return new Request('https://example.com/whatsapp-webhook', {
    method: 'POST',
    body: stream,
    // @ts-expect-error -- duplex ainda não está no lib.dom.d.ts usado pelo Deno check, mas é aceito em runtime
    duplex: 'half',
  })
}

Deno.test('readBodyLimited - corpo normal (pequeno, dentro do limite) é aceito e decodificado corretamente', async () => {
  const payload = JSON.stringify({ event: 'messages.upsert', instance: 'inst-1', data: { ok: true } })
  const req = makeStreamedRequest(new TextEncoder().encode(payload))

  // Confirma que o Request de teste realmente não declara content-length --
  // é exatamente o cenário que o guard antigo (baseado só nesse header)
  // deixava passar sem checagem nenhuma.
  assertEquals(req.headers.get('content-length'), null)

  const result = await readBodyLimited(req, MAX_BODY_BYTES)
  assertEquals(result, payload)
  assertEquals(JSON.parse(result).instance, 'inst-1')
})

Deno.test('readBodyLimited - corpo GRANDE sem Content-Length (simulando chunked) é REJEITADO', async () => {
  // Um caractere a mais que o limite já deve estourar -- gera um corpo bem
  // acima de MAX_BODY_BYTES pra não deixar dúvida.
  const oversized = new TextEncoder().encode('x'.repeat(MAX_BODY_BYTES + 1))
  const req = makeStreamedRequest(oversized)

  // Mesmo cenário de bypass do guard antigo: nenhum content-length declarado.
  assertEquals(req.headers.get('content-length'), null)

  await assertRejects(
    () => readBodyLimited(req, MAX_BODY_BYTES),
    Error,
    'PAYLOAD_TOO_LARGE',
  )
})

Deno.test('readBodyLimited - corpo exatamente no limite é aceito (boundary)', async () => {
  const exact = new TextEncoder().encode('a'.repeat(MAX_BODY_BYTES))
  const req = makeStreamedRequest(exact)

  const result = await readBodyLimited(req, MAX_BODY_BYTES)
  assertEquals(result.length, MAX_BODY_BYTES)
})

Deno.test('readBodyLimited - request sem body retorna string vazia', async () => {
  const req = new Request('https://example.com/whatsapp-webhook', { method: 'GET' })
  const result = await readBodyLimited(req, MAX_BODY_BYTES)
  assertEquals(result, '')
})
