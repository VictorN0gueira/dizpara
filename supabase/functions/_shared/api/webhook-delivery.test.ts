// Testes da entrega de webhook: assinatura verificável pelo receptor, defesas
// de SSRF (literal, DNS e redirect), classificação de falha e sanitização do
// que vem do servidor do cliente. Sem rede: fetch e DNS injetados.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { type ClaimedDelivery, deliverOne, signatureHeader, signPayload } from './webhook-delivery.ts'

const SECRET = 'whsec_' + 'ab'.repeat(32)

function delivery(over: Partial<ClaimedDelivery> = {}): ClaimedDelivery {
  return {
    delivery_id: '44444444-4444-4444-8444-444444444444',
    endpoint_id: '55555555-5555-4555-8555-555555555555',
    org_id: '11111111-1111-4111-8111-111111111111',
    event_type: 'lead.created',
    payload: { id: 'evt_1', event: 'lead.created', data: { lead: { name: 'Acme ç ã' } } },
    attempts: 1,
    url: 'https://hooks.cliente.com.br/dizpara',
    secret: SECRET,
    ...over,
  }
}

const publicDeps = { isResolvedPublic: () => Promise.resolve(true), nowSeconds: () => 1_790_000_000 }

interface Captured { url: string; init: RequestInit }

function captureFetch(res: () => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Captured[] } {
  const calls: Captured[] = []
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({ url, init })
    return Promise.resolve(res())
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

Deno.test('assinatura: o receptor consegue reproduzir o HMAC com o corpo BRUTO e o timestamp do header', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('ok', { status: 200 }))
  const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl })
  assertEquals(out.success, true)

  const headers = calls[0].init.headers as Record<string, string>
  const rawBody = calls[0].init.body as string
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['X-DizPara-Signature'])
  assert(match, 'formato t=<ts>,v1=<hex>')
  assertEquals(Number(match![1]), 1_790_000_000)
  // Quem recebe: HMAC-SHA256(segredo, `${t}.${corpo bruto}`)
  assertEquals(match![2], await signPayload(SECRET, 1_790_000_000, rawBody))
  // Corpo diferente (1 byte) -> assinatura diferente: não dá pra reaproveitar.
  assert(match![2] !== await signPayload(SECRET, 1_790_000_000, rawBody + ' '))
  // Segredo diferente -> assinatura diferente.
  assert(match![2] !== await signPayload('whsec_outro', 1_790_000_000, rawBody))
  assertEquals(signatureHeader(5, 'ff'), 't=5,v1=ff')
})

Deno.test('assinatura: equivale a um HMAC-SHA256 calculado direto pela Web Crypto', async () => {
  const hex = await signPayload('Jefe', 0, 'x')
  assertEquals(hex.length, 64)
  const ref = await crypto.subtle.importKey('raw', new TextEncoder().encode('Jefe'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const manual = new Uint8Array(await crypto.subtle.sign('HMAC', ref, new TextEncoder().encode('0.x')))
  assertEquals(hex, Array.from(manual, (b) => b.toString(16).padStart(2, '0')).join(''))
})

Deno.test('requisição: método, headers, corpo JSON e redirect manual + timeout', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('', { status: 204 }))
  await deliverOne(delivery(), { ...publicDeps, fetchImpl })
  const { url, init } = calls[0]
  assertEquals(url, 'https://hooks.cliente.com.br/dizpara')
  assertEquals(init.method, 'POST')
  assertEquals(init.redirect, 'manual')
  assert(init.signal instanceof AbortSignal)
  const h = init.headers as Record<string, string>
  assertEquals(h['Content-Type'], 'application/json')
  assertEquals(h['X-DizPara-Event'], 'lead.created')
  assertEquals(h['X-DizPara-Delivery'], '44444444-4444-4444-8444-444444444444')
  assertStringIncludes(h['User-Agent'], 'DizPara-Webhooks')
  assertEquals(JSON.parse(init.body as string).data.lead.name, 'Acme ç ã')
  // o segredo NUNCA vai no request
  assertFalse(JSON.stringify(h).includes(SECRET) || (init.body as string).includes(SECRET))
})

Deno.test('2xx = sucesso; 4xx/5xx = falha com retry (não permanente) e código/snippet guardados', async () => {
  for (const status of [200, 201, 202, 204]) {
    const { fetchImpl } = captureFetch(() => new Response(status === 204 ? null : 'ok', { status }))
    assertEquals((await deliverOne(delivery(), { ...publicDeps, fetchImpl })).success, true)
  }
  for (const status of [400, 401, 404, 410, 429, 500, 502, 503]) {
    const { fetchImpl } = captureFetch(() => new Response('erro do cliente', { status }))
    const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl })
    assertEquals(out.success, false)
    assertEquals(out.permanent, false)
    assertEquals(out.responseCode, status)
    assertEquals(out.snippet, 'erro do cliente')
  }
})

Deno.test('redirect 301/302/307/308 NÃO é seguido e é falha permanente com orientação', async () => {
  for (const status of [301, 302, 307, 308]) {
    const { fetchImpl, calls } = captureFetch(() => new Response(null, { status, headers: { Location: 'http://169.254.169.254/' } }))
    const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl })
    assertEquals(out.success, false)
    assertEquals(out.permanent, true)
    assertEquals(out.responseCode, status)
    assertStringIncludes(out.error!, 'redirecionamento')
    assertEquals(calls.length, 1)
  }
})

Deno.test('SSRF literal: localhost, IPs privados e metadata da nuvem -> bloqueado, permanente, SEM fetch', async () => {
  for (const url of [
    'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://192.168.1.1/x',
    'https://172.16.0.9/x', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/x', 'https://0.0.0.0/x',
  ]) {
    const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
    const out = await deliverOne(delivery({ url }), { nowSeconds: () => 1, fetchImpl })
    assertEquals(out.success, false, url)
    assertEquals(out.permanent, true, url)
    assertEquals(calls.length, 0, `não pode chamar fetch para ${url}`)
  }
})

Deno.test('SSRF literal ampliado (CIDR completo): [::], CGNAT, 169.254.170.2, 198.18/15, multicast, fec0::, 6to4, .internal, rótulo único', async () => {
  for (const url of [
    'https://[::]/x', 'https://100.64.0.1/x', 'https://169.254.170.2/x', 'https://198.18.0.1/x', 'https://224.0.0.1/x',
    'https://[fec0::1]/x', 'https://[2002:7f00:1::]/x', 'https://[64:ff9b::7f00:1]/x', 'https://[::7f00:1]/x',
    'https://meta.google.internal/x', 'https://kong/x',
  ]) {
    const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
    // isResolvedPublic = true de propósito: o bloqueio tem que vir do guard literal, antes do DNS.
    const out = await deliverOne(delivery({ url }), { ...publicDeps, fetchImpl })
    assertEquals(out.success, false, url)
    assertEquals(out.permanent, true, url)
    assertEquals(calls.length, 0, `não pode chamar fetch para ${url}`)
  }
})

Deno.test('domínio LEGÍTIMO cujo nome começa com número (10.empresa.com.br) é entregue: o guard de prefixo não barra mais por nome', async () => {
  // QA 2026-10-03: o regex de prefixo (^10\., ^127\., ^192\.168\.) valia para o HOSTNAME inteiro e dava falha
  // permanente em domínios públicos normais; o bloqueio de IP agora vale para IP literal e para o IP RESOLVIDO.
  for (const url of ['https://10.empresa.com.br/x', 'https://127.exemplo.com/x', 'https://172.16.exemplo.com/x']) {
    const { fetchImpl, calls } = captureFetch(() => new Response('ok', { status: 200 }))
    const out = await deliverOne(delivery({ url }), { ...publicDeps, fetchImpl })
    assertEquals(out.success, true, url)
    assertEquals(calls.length, 1, url)
  }
})

Deno.test('falha de conexão: mensagem por CATEGORIA, nunca o texto cru do erro (que pode trazer IP/porta internos)', async () => {
  const cases: Array<[string, string, string[]]> = [
    ['invalid peer certificate: UnknownIssuer', 'certificado', ['UnknownIssuer']],
    ['error trying to connect: dns error: failed to lookup address information: Name or service not known', 'DNS', ['lookup address']],
    ['tcp connect error: Connection refused (os error 111) 10.0.0.5:5432', 'recusou', ['10.0.0.5', '5432', 'os error']],
    ['coisa estranha 192.168.7.7:6379 reset', 'Falha de conexão', ['192.168.7.7', '6379']],
  ]
  for (const [raw, expected, forbidden] of cases) {
    const failing = (() => Promise.reject(new TypeError(raw))) as unknown as typeof fetch
    const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl: failing })
    assertEquals(out.success, false)
    assertEquals(out.permanent, false)
    assertStringIncludes(out.error!, expected)
    for (const word of forbidden) assertFalse(out.error!.includes(word), `"${word}" não pode vazar em: ${out.error}`)
  }
})

Deno.test('http:// (sem TLS) é bloqueado mesmo para host público', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
  const out = await deliverOne(delivery({ url: 'http://hooks.cliente.com.br/x' }), { ...publicDeps, fetchImpl })
  assertEquals(out.success, false)
  assertEquals(out.permanent, true)
  assertEquals(calls.length, 0)
})

Deno.test('DNS rebinding: host público que resolve para IP interno -> sem fetch e NÃO permanente (DNS pode voltar)', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
  const out = await deliverOne(delivery(), { nowSeconds: () => 1, isResolvedPublic: () => Promise.resolve(false), fetchImpl })
  assertEquals(out.success, false)
  assertEquals(out.permanent, false)
  assertStringIncludes(out.error!, 'IP público')
  assertEquals(calls.length, 0)
})

Deno.test('segredo ausente -> falha permanente e nada é enviado', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
  const out = await deliverOne(delivery({ secret: null }), { ...publicDeps, fetchImpl })
  assertEquals(out.success, false)
  assertEquals(out.permanent, true)
  assertEquals(calls.length, 0)
})

Deno.test('timeout e falha de conexão -> falha com retry; mensagens curtas e sem stack', async () => {
  const timeout = (() => Promise.reject(new DOMException('aborted', 'TimeoutError'))) as unknown as typeof fetch
  const out1 = await deliverOne(delivery(), { ...publicDeps, fetchImpl: timeout, timeoutMs: 3000 })
  assertEquals(out1.success, false)
  assertEquals(out1.permanent, false)
  assertStringIncludes(out1.error!, '3s')

  const refused = (() => Promise.reject(new TypeError('connection refused'))) as unknown as typeof fetch
  const out2 = await deliverOne(delivery(), { ...publicDeps, fetchImpl: refused })
  assertEquals(out2.success, false)
  assertEquals(out2.permanent, false)
  assert(out2.error!.length <= 300)
  assertFalse(out2.error!.includes('\n    at '))
})

Deno.test('o que vem do servidor do cliente é sanitizado: NUL/controles removidos e tamanho limitado', async () => {
  const hostile = 'ok\u0000\u0007ruim' + 'x'.repeat(5000)
  const { fetchImpl } = captureFetch(() => new Response(hostile, { status: 500 }))
  const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl })
  // deno-lint-ignore no-control-regex
  assertFalse(/[\x00-\x08]/.test(out.snippet!))
  assert(out.snippet!.length <= 1000)
  assertStringIncludes(out.snippet!, 'ok')
})

Deno.test('o corte do snippet não parte um emoji ao meio (surrogate solto derrubaria o registro do resultado no banco)', async () => {
  // 999 caracteres + emoji (2 unidades UTF-16): o corte em 1000 cairia entre o substituto alto e o baixo
  const body = 'a'.repeat(999) + '😀' + 'zzz'
  const { fetchImpl } = captureFetch(() => new Response(body, { status: 500 }))
  const out = await deliverOne(delivery(), { ...publicDeps, fetchImpl })
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  assertFalse(lone.test(out.snippet!), 'o snippet não pode terminar com metade de um par de substitutos')
  assert(out.snippet!.startsWith('a'.repeat(999)))
  assert(out.snippet!.length <= 1000)
})

Deno.test('event_type com lixo no header é sanitizado (sem quebra de linha / injeção de header)', async () => {
  const { fetchImpl, calls } = captureFetch(() => new Response('ok'))
  await deliverOne(delivery({ event_type: 'lead.created\u0001X-Evil: 1' }), { ...publicDeps, fetchImpl })
  const header = (calls[0].init.headers as Record<string, string>)['X-DizPara-Event']
  // deno-lint-ignore no-control-regex
  assertFalse(/[\x00-\x1F]/.test(header))
})
