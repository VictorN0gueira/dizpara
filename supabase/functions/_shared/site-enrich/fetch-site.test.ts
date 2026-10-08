import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { BOT_UA, MAX_BODY_BYTES, safeFetch, type FetchDeps, type FetchFailure, type HostClass } from './fetch-site.ts'

// Busca de página de um site de TERCEIRO (o site do lead). É o ponto de SSRF do worker de enriquecimento: cada salto de redirect é
// reclassificado, só portas 80/443, sem credenciais na URL, redirecionamento só dentro do mesmo site, corpo e tempo limitados.

interface Call { url: string; init: RequestInit }

function mk(responses: Array<Response | Error | ((url: string) => Response | Error)>, hostClass: (url: string) => HostClass = () => 'public') {
  const calls: Call[] = []
  const classified: string[] = []
  let i = 0
  const deps: FetchDeps = {
    fetchImpl: ((url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      const next = responses[Math.min(i++, responses.length - 1)]
      const r = typeof next === 'function' ? next(String(url)) : next
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r)
    }) as typeof fetch,
    classifyHost: (url: string) => { classified.push(url); return Promise.resolve(hostClass(url)) },
  }
  return { deps, calls, classified }
}

const html = (body = '<html><body>oi</body></html>', headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }, status = 200) =>
  new Response(body, { status, headers })
const redirect = (to: string, status = 301) => new Response(null, { status, headers: { location: to } })

Deno.test('200 HTML: devolve o corpo, manda o User-Agent identificado e NÃO segue redirect sozinho', async () => {
  const { deps, calls } = mk([html('<p>contato@loja.com.br</p>')])
  const r = await safeFetch('https://loja.com.br/', deps)
  assert(r.ok)
  if (r.ok) {
    assertEquals(r.body, '<p>contato@loja.com.br</p>')
    assertEquals(r.status, 200)
    assertEquals(r.truncated, false)
  }
  assertEquals(calls.length, 1)
  assertEquals(calls[0].init.redirect, 'manual')
  assertEquals((calls[0].init.headers as Record<string, string>)['User-Agent'], BOT_UA)
  assert(BOT_UA.includes('DizParaBot') && BOT_UA.includes('https://dizpara.com/bot'))
})

Deno.test('host bloqueado (IP privado/metadata/interno): falha ANTES de abrir a conexão', async () => {
  const { deps, calls } = mk([html()], () => 'blocked')
  const r = await safeFetch('https://interno.exemplo/', deps)
  assertEquals(r, { ok: false, reason: 'blocked_host', retryable: false })
  assertEquals(calls.length, 0)
})

Deno.test('host que não resolve: falha permanente, sem conexão', async () => {
  const { deps, calls } = mk([html()], () => 'unresolved')
  assertEquals(await safeFetch('https://nao-existe.com.br/', deps), { ok: false, reason: 'unresolved', retryable: false })
  assertEquals(calls.length, 0)
})

Deno.test('URL inválida, esquema não-http, credenciais embutidas e portas fora de 80/443 são recusados sem conexão', async () => {
  const { deps, calls } = mk([html()])
  for (const url of ['ftp://loja.com.br/', 'javascript:alert(1)', 'nao é url', 'https://user:senha@loja.com.br/', 'file:///etc/passwd']) {
    const r = await safeFetch(url, deps)
    assert(!r.ok && r.reason === 'bad_url' && !r.retryable, url)
  }
  for (const url of ['https://loja.com.br:8080/', 'http://loja.com.br:5432/', 'https://loja.com.br:8000/']) {
    const r = await safeFetch(url, deps)
    assert(!r.ok && r.reason === 'bad_port', url)
  }
  assertEquals(calls.length, 0)
  const ok = mk([() => html()]) // resposta NOVA a cada chamada: o corpo de um Response só pode ser lido uma vez
  assert((await safeFetch('https://loja.com.br:443/', ok.deps)).ok)
  assert((await safeFetch('http://loja.com.br:80/', ok.deps)).ok)
})

Deno.test('redirect dentro do mesmo site (http→https, www, caminho) é seguido; cada salto é reclassificado', async () => {
  const { deps, calls, classified } = mk([redirect('https://www.loja.com.br/inicio'), redirect('/home'), html('fim')])
  const r = await safeFetch('http://loja.com.br/', deps)
  assert(r.ok)
  if (r.ok) { assertEquals(r.body, 'fim'); assertEquals(r.url, 'https://www.loja.com.br/home') }
  assertEquals(calls.map((c) => c.url), ['http://loja.com.br/', 'https://www.loja.com.br/inicio', 'https://www.loja.com.br/home'])
  assertEquals(classified.length, 3)
})

Deno.test('redirect para OUTRO domínio não é seguido (anti-SSRF e anti-desvio)', async () => {
  const { deps, calls } = mk([redirect('https://outro.com/x')])
  assertEquals(await safeFetch('https://loja.com.br/', deps), { ok: false, reason: 'redirect_external', retryable: false })
  assertEquals(calls.length, 1)
})

Deno.test('redirect para IP interno também falha: o salto é reclassificado e bloqueado', async () => {
  const { deps } = mk([redirect('https://www.loja.com.br/x'), html()], (u) => (u.includes('www.') ? 'blocked' : 'public'))
  assertEquals(await safeFetch('https://loja.com.br/', deps), { ok: false, reason: 'blocked_host', retryable: false })
})

Deno.test('mais de 3 redirects: falha; redirect sem Location: falha', async () => {
  const loop = mk([redirect('https://loja.com.br/a'), redirect('https://loja.com.br/b'), redirect('https://loja.com.br/c'), redirect('https://loja.com.br/d'), redirect('https://loja.com.br/e')])
  assertEquals(await safeFetch('https://loja.com.br/', loop.deps), { ok: false, reason: 'too_many_redirects', retryable: false })
  const semLoc = mk([new Response(null, { status: 302 })])
  const r = await safeFetch('https://loja.com.br/', semLoc.deps)
  assert(!r.ok && r.reason === 'http_4xx')
})

Deno.test('status: 403/429/5xx/4xx viram motivos distintos; só 429 e 5xx são retentáveis', async () => {
  const cases: Array<[number, FetchFailure, boolean]> = [[403, 'http_403', false], [429, 'http_429', true], [500, 'http_5xx', true], [503, 'http_5xx', true], [404, 'http_4xx', false], [410, 'http_4xx', false]]
  for (const [status, reason, retryable] of cases) {
    const { deps } = mk([new Response('x', { status })])
    assertEquals(await safeFetch('https://loja.com.br/', deps), { ok: false, reason, status, retryable }, String(status))
  }
})

Deno.test('desafio de CDN (cf-mitigated: challenge) é reportado à parte, para medir bloqueio de verdade', async () => {
  const { deps } = mk([new Response('Just a moment...', { status: 403, headers: { 'cf-mitigated': 'challenge' } })])
  assertEquals(await safeFetch('https://loja.com.br/', deps), { ok: false, reason: 'cdn_challenge', status: 403, retryable: false })
})

Deno.test('conteúdo que não é HTML/texto (PDF, imagem) é recusado; sem content-type, aceita', async () => {
  const pdf = mk([new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } })])
  assertEquals(await safeFetch('https://loja.com.br/', pdf.deps), { ok: false, reason: 'not_html', retryable: false })
  const sem = mk([new Response('<html>ok</html>', { status: 200 })])
  assert((await safeFetch('https://loja.com.br/', sem.deps)).ok)
  const txt = mk([new Response('User-agent: *', { status: 200, headers: { 'content-type': 'text/plain' } })])
  assert((await safeFetch('https://loja.com.br/robots.txt', txt.deps)).ok)
})

Deno.test('corpo gigante é TRUNCADO no limite (não falha, não lê tudo)', async () => {
  const big = 'x'.repeat(MAX_BODY_BYTES * 3)
  const { deps } = mk([html(big)])
  const r = await safeFetch('https://loja.com.br/', deps)
  assert(r.ok)
  if (r.ok) {
    assert(r.truncated)
    assert(r.body.length <= MAX_BODY_BYTES)
    assert(r.body.length > MAX_BODY_BYTES - 10)
  }
})

Deno.test('timeout e erro de rede são retentáveis; erro de TLS não', async () => {
  const to = mk([new DOMException('timeout', 'TimeoutError')])
  assertEquals(await safeFetch('https://loja.com.br/', to.deps), { ok: false, reason: 'timeout', retryable: true })
  const ab = mk([new DOMException('aborted', 'AbortError')])
  assertEquals((await safeFetch('https://loja.com.br/', ab.deps)).ok, false)
  const net = mk([new TypeError('error sending request: tcp connect error: Connection refused')])
  assertEquals(await safeFetch('https://loja.com.br/', net.deps), { ok: false, reason: 'network', retryable: true })
  const tls = mk([new TypeError('error sending request: invalid peer certificate: UnknownIssuer')])
  assertEquals(await safeFetch('https://loja.com.br/', tls.deps), { ok: false, reason: 'tls', retryable: false })
})

// ── prazo por lead (achado da revisão de segurança): cada salto reiniciava os 10 s e o corpo podia pingar para sempre ──────────────────
function neverEndingBody(): Response {
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('<html>')) } }) // nunca fecha
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } })
}

Deno.test('corpo que nunca termina (slow loris): o prazo do lead interrompe a LEITURA e devolve timeout retentável', async () => {
  const { deps } = mk([() => neverEndingBody()])
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 40)
  try {
    assertEquals(await safeFetch('https://loja.com.br/', deps, { signal: controller.signal }), { ok: false, reason: 'timeout', retryable: true })
  } finally {
    clearTimeout(timer)
  }
})

Deno.test('prazo já esgotado antes do primeiro salto: nenhuma conexão é aberta', async () => {
  const { deps, calls } = mk([html()])
  const controller = new AbortController()
  controller.abort()
  assertEquals(await safeFetch('https://loja.com.br/', deps, { signal: controller.signal }), { ok: false, reason: 'timeout', retryable: true })
  assertEquals(calls.length, 0)
})

Deno.test('o prazo vale para a corrente inteira de redirects: esgotado no meio, o próximo salto não abre conexão', async () => {
  const controller = new AbortController()
  const { deps, calls } = mk([() => { controller.abort(); return redirect('https://www.loja.com.br/x') }, html()])
  assertEquals(await safeFetch('http://loja.com.br/', deps, { signal: controller.signal }), { ok: false, reason: 'timeout', retryable: true })
  assertEquals(calls.length, 1)
})

Deno.test('robots.txt servido com content-type estranho (octet-stream) é lido quando anyContentType=true; sem a opção segue not_html', async () => {
  const octet = () => new Response('User-agent: *\nDisallow: /', { status: 200, headers: { 'content-type': 'application/octet-stream' } })
  const { deps } = mk([octet])
  const r = await safeFetch('https://loja.com.br/robots.txt', deps, { anyContentType: true })
  assert(r.ok)
  if (r.ok) assertEquals(r.body, 'User-agent: *\nDisallow: /')
  assertEquals(await safeFetch('https://loja.com.br/robots.txt', mk([octet]).deps), { ok: false, reason: 'not_html', retryable: false })
})

Deno.test('charset ISO-8859-1 declarado no content-type é decodificado (sites brasileiros antigos)', async () => {
  const bytes = new Uint8Array([0x63, 0x6f, 0x6e, 0x74, 0x61, 0x74, 0x6f, 0x20, 0xe7, 0xe3, 0x6f]) // "contato ção" em latin1
  const { deps } = mk([new Response(bytes, { status: 200, headers: { 'content-type': 'text/html; charset=iso-8859-1' } })])
  const r = await safeFetch('https://loja.com.br/', deps)
  assert(r.ok)
  if (r.ok) assertEquals(r.body, 'contato ção')
})
