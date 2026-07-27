import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { assertEvoHost, isPublicHttpUrl, evoFetch, unwrapEvo, DEFAULT_EVO_URL } from './evolution.ts'

// ─── assertEvoHost ──────────────────────────────────────────────────────────

Deno.test('assertEvoHost - aceita quando o host bate com o permitido', () => {
  const url = assertEvoHost('https://api-evolution.example.com/', 'api-evolution.example.com')
  assertEquals(url, 'https://api-evolution.example.com')
})

Deno.test('assertEvoHost - remove barra final', () => {
  const url = assertEvoHost('https://x.com/', 'x.com')
  assertEquals(url, 'https://x.com')
})

Deno.test('assertEvoHost - rejeita host diferente do permitido', () => {
  assertThrows(
    () => assertEvoHost('https://malicioso.com', 'api-evolution.example.com'),
    Error,
    'Host não autorizado',
  )
})

Deno.test('assertEvoHost - allowedHostname vazio desativa o check (mesma semântica das 5 cópias)', () => {
  const url = assertEvoHost('https://qualquer-coisa.com', '')
  assertEquals(url, 'https://qualquer-coisa.com')
})

// ─── isPublicHttpUrl ────────────────────────────────────────────────────────

Deno.test('isPublicHttpUrl - aceita URL pública http/https comum', () => {
  assertEquals(isPublicHttpUrl('https://picsum.photos/seed/a/600/400'), true)
  assertEquals(isPublicHttpUrl('http://example.com/img.jpg'), true)
})

Deno.test('isPublicHttpUrl - rejeita localhost e loopback', () => {
  assertEquals(isPublicHttpUrl('http://localhost/x'), false)
  assertEquals(isPublicHttpUrl('http://127.0.0.1/x'), false)
  assertEquals(isPublicHttpUrl('http://0.0.0.0/x'), false)
  assertEquals(isPublicHttpUrl('http://[::1]/x'), false)
})

Deno.test('isPublicHttpUrl - rejeita ranges privados RFC1918', () => {
  assertEquals(isPublicHttpUrl('http://10.0.0.5/x'), false)
  assertEquals(isPublicHttpUrl('http://192.168.1.1/x'), false)
  assertEquals(isPublicHttpUrl('http://172.16.0.1/x'), false)
  assertEquals(isPublicHttpUrl('http://172.31.255.255/x'), false)
  // 172.32.x não é privado — fora do range 16-31
  assertEquals(isPublicHttpUrl('http://172.32.0.1/x'), true)
})

Deno.test('isPublicHttpUrl - rejeita metadata endpoint da nuvem (169.254.169.254)', () => {
  assertEquals(isPublicHttpUrl('http://169.254.169.254/latest/meta-data/'), false)
})

Deno.test('isPublicHttpUrl - rejeita protocolo não-http(s)', () => {
  assertEquals(isPublicHttpUrl('javascript:alert(1)'), false)
  assertEquals(isPublicHttpUrl('file:///etc/passwd'), false)
  assertEquals(isPublicHttpUrl('ftp://example.com/x'), false)
})

Deno.test('isPublicHttpUrl - URL malformada não lança, retorna false', () => {
  assertEquals(isPublicHttpUrl('não é uma url'), false)
  assertEquals(isPublicHttpUrl(''), false)
})

// ─── evoFetch / unwrapEvo ───────────────────────────────────────────────────

function fakeFetch(status: number, body: string): typeof fetch {
  return (() => Promise.resolve(new Response(body, { status }))) as unknown as typeof fetch
}

Deno.test('evoFetch - sucesso retorna ok:true com os dados parseados', async () => {
  const result = await evoFetch(
    { baseUrl: DEFAULT_EVO_URL, apiKey: 'k' },
    '/message/sendButtons/teste',
    { number: '5511999999999' },
    { fetchImpl: fakeFetch(200, JSON.stringify({ key: { id: 'abc' } })) },
  )
  if (!result.ok) throw new Error('esperava ok:true')
  assertEquals(result.status, 200)
  assertEquals((result.data as { key: { id: string } }).key.id, 'abc')
})

Deno.test('evoFetch - erro HTTP retorna rawError VERBATIM, sem prefixo de status', async () => {
  const rawBody = '{"status":400,"error":"Bad Request","response":{"message":"algo deu errado"}}'
  const result = await evoFetch(
    { baseUrl: DEFAULT_EVO_URL, apiKey: 'k' },
    '/message/sendButtons/teste',
    {},
    { fetchImpl: fakeFetch(400, rawBody) },
  )
  if (result.ok) throw new Error('esperava ok:false')
  assertEquals(result.status, 400)
  // Contrato inegociável: rawError é o texto cru, SEM "400" concatenado na frente —
  // _shared/send-errors.ts classifica em cima dessa string exata.
  assertEquals(result.rawError, rawBody)
  assertEquals(result.rawError.startsWith('400'), false)
})

Deno.test('evoFetch - falha de rede/timeout retorna status:0 e não lança', async () => {
  const throwingFetch = (() => Promise.reject(new Error('TimeoutError: The operation was aborted due to timeout'))) as unknown as typeof fetch
  const result = await evoFetch(
    { baseUrl: DEFAULT_EVO_URL, apiKey: 'k' },
    '/message/sendButtons/teste',
    {},
    { fetchImpl: throwingFetch },
  )
  if (result.ok) throw new Error('esperava ok:false')
  assertEquals(result.status, 0)
  assertEquals(result.rawError.includes('aborted due to timeout'), true)
})

Deno.test('unwrapEvo - retorna o valor quando ok:true', () => {
  const value = unwrapEvo({ ok: true, status: 200, data: { foo: 'bar' } })
  assertEquals(value, { foo: 'bar' })
})

Deno.test('unwrapEvo - lança com o rawError verbatim quando ok:false (mesmo formato de new Error(await res.text()))', () => {
  assertThrows(
    () => unwrapEvo({ ok: false, status: 400, rawError: '{"exists":false}' }),
    Error,
    '{"exists":false}',
  )
})
