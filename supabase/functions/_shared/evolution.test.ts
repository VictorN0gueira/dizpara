import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { assertEvoHost, isPublicHttpUrl, isPublicHttpUrlResolved, evoFetch, unwrapEvo, DEFAULT_EVO_URL } from './evolution.ts'
import { type DnsResolver, isBlockedWebhookUrl } from './api/url-guard.ts'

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

// ─── isPublicHttpUrlResolved: a MESMA regra do cadastro (url-guard.ts) ─────────────────────────────────────
//
// O despacho de send_webhook (trigger-processor), o nó http dos Fluxos, o agente de IA e a mídia das campanhas de
// plataforma usam este guard. Ele tinha uma regra PRÓPRIA (regex por prefixo do hostname), diferente da que o
// cadastro aplica: recusava `10.empresa.com.br` (domínio legítimo) e deixava passar 100.64/10, 169.254.x fora do
// endereço de metadados, 198.18/15, `::` e `0.x`. Duas regras para o mesmo bloqueio fabricam automação que nasce
// morta (CLAUDE.md). Resolver injetado: nenhum destes testes faz rede.

const dnsPara = (tabela: Record<string, string[]>): DnsResolver => (host, tipo) =>
  Promise.resolve(tipo === 'A' ? (tabela[host] ?? []) : [])

Deno.test('isPublicHttpUrlResolved: domínio que COMEÇA com número e resolve para IP público é aceito', async () => {
  const dns = dnsPara({ '10.empresa.com.br': ['93.184.216.34'], '192.168.exemplo.com': ['93.184.216.34'] })
  assertEquals(await isPublicHttpUrlResolved('https://10.empresa.com.br/hook', dns), true)
  assertEquals(await isPublicHttpUrlResolved('https://192.168.exemplo.com/hook', dns), true)
})

Deno.test('isPublicHttpUrlResolved: faixas que o regex antigo deixava passar são recusadas (CGNAT, link-local, benchmark, ::, 0.x)', async () => {
  for (const url of ['http://100.64.0.1/x', 'http://169.254.170.2/x', 'http://198.18.0.5/x', 'http://[::]/x', 'http://0.1.2.3/x']) {
    assertEquals(await isPublicHttpUrlResolved(url, dnsPara({})), false, url)
  }
})

Deno.test('isPublicHttpUrlResolved: domínio que resolve para IP interno/reservado é recusado, inclusive se UM dos IPs for público', async () => {
  const dns = dnsPara({
    'interno.cliente.com': ['10.0.0.5'],
    'cgnat.cliente.com': ['100.64.0.9'],
    'misto.cliente.com': ['93.184.216.34', '10.0.0.5'],
  })
  for (const host of ['interno.cliente.com', 'cgnat.cliente.com', 'misto.cliente.com']) {
    assertEquals(await isPublicHttpUrlResolved(`https://${host}/x`, dns), false, host)
  }
})

Deno.test('isPublicHttpUrlResolved: sem registro DNS, erro de DNS e protocolo que não é http(s) => recusado (falha fechada)', async () => {
  assertEquals(await isPublicHttpUrlResolved('https://sem-dns.cliente.com/x', dnsPara({})), false)
  const quebrado: DnsResolver = () => Promise.reject(new Error('timeout'))
  assertEquals(await isPublicHttpUrlResolved('https://qualquer.cliente.com/x', quebrado), false)
  for (const url of ['file:///etc/passwd', 'ftp://exemplo.com/x', 'gopher://exemplo.com/']) {
    assertEquals(await isPublicHttpUrlResolved(url, dnsPara({ 'exemplo.com': ['93.184.216.34'] })), false, url)
  }
})

Deno.test('isPublicHttpUrlResolved: IP público literal passa sem consultar DNS', async () => {
  const proibido: DnsResolver = () => {
    throw new Error('IP literal não deveria resolver DNS')
  }
  assertEquals(await isPublicHttpUrlResolved('http://8.8.8.8/hook', proibido), true)
})

Deno.test('isPublicHttpUrlResolved: paridade -- tudo que o cadastro bloqueia (isBlockedWebhookUrl) o despacho também recusa', async () => {
  const urls = [
    'http://127.0.0.1/x', 'http://localhost/x', 'http://kong:8000/x', 'http://10.1.2.3/x', 'http://172.20.0.4/x',
    'http://192.168.0.7/x', 'http://169.254.169.254/x', 'http://100.64.0.1/x', 'http://[::1]/x', 'http://[::]/x',
    'http://[::ffff:127.0.0.1]/x', 'http://2130706433/x', 'http://0x7f.1/x', 'http://017700000001/x',
    'http://127.0.0.1./x', 'http://foo.internal/x', 'http://a.local/x', 'http://servidor.corp/x', 'http://198.18.0.5/x',
  ]
  const dns = dnsPara({})
  let bloqueadasNoCadastro = 0
  for (const url of urls) {
    if (!isBlockedWebhookUrl(url)) continue
    bloqueadasNoCadastro++
    assertEquals(await isPublicHttpUrlResolved(url, dns), false, url)
  }
  assertEquals(bloqueadasNoCadastro, urls.length, 'toda URL desta lista deve ser bloqueada pelo cadastro (senão o teste não prova nada)')
})

// ─── isPublicHttpUrl (síncrona): a MESMA regra literal do cadastro ─────────────────────────────────────────
//
// Protege fetches reais: o send-email baixa a media_url DENTRO do container de funções e anexa o corpo ao e-mail; o
// MCP e a Evolution também. O regex por prefixo de hostname deixava passar nome de serviço da stack (`kong`, `meta`),
// `[::]`, 100.64/10, 169.254.x fora do endereço de metadados, 198.18/15 e `0.x`. Sem DNS: o nome COM ponto que
// resolve para IP interno é do isPublicHttpUrlResolved.

Deno.test('isPublicHttpUrl: nomes de serviço da stack e faixas que o regex antigo deixava passar são recusados', () => {
  const urls = [
    'http://kong:8000/x', 'http://meta:8080/x', 'http://db:5432/x', 'http://[::]:9000/x', 'http://localhost./x',
    'http://foo.internal/x', 'http://foo.local/x', 'http://100.64.0.1/x', 'http://169.254.170.2/x',
    'http://198.18.0.1/x', 'http://0.1.2.3/x',
  ]
  for (const url of urls) assertEquals(isPublicHttpUrl(url), false, url)
})

Deno.test('isPublicHttpUrl: domínio que COMEÇA com número não é recusado só pelo prefixo (a resolução é do isPublicHttpUrlResolved)', () => {
  assertEquals(isPublicHttpUrl('https://10.empresa.com.br/logo.png'), true)
  assertEquals(isPublicHttpUrl('https://192.168.exemplo.com/x'), true)
})

Deno.test('isPublicHttpUrl: paridade -- tudo que o cadastro bloqueia (isBlockedWebhookUrl) a síncrona também recusa', () => {
  const urls = [
    'http://127.0.0.1/x', 'http://localhost/x', 'http://kong:8000/x', 'http://10.1.2.3/x', 'http://172.20.0.4/x',
    'http://192.168.0.7/x', 'http://169.254.169.254/x', 'http://100.64.0.1/x', 'http://[::1]/x', 'http://[::]/x',
    'http://[::ffff:127.0.0.1]/x', 'http://2130706433/x', 'http://0x7f.1/x', 'http://017700000001/x',
    'http://127.0.0.1./x', 'http://foo.internal/x', 'http://a.local/x', 'http://servidor.corp/x', 'http://198.18.0.5/x',
  ]
  let bloqueadas = 0
  for (const url of urls) {
    if (!isBlockedWebhookUrl(url)) continue
    bloqueadas++
    assertEquals(isPublicHttpUrl(url), false, url)
  }
  assertEquals(bloqueadas, urls.length, 'toda URL desta lista deve ser bloqueada pelo cadastro (senão o teste não prova nada)')
})

Deno.test('isPublicHttpUrl: URL pública e o protocolo continuam como antes', () => {
  assertEquals(isPublicHttpUrl('https://cdn.exemplo.com.br/a.png'), true)
  assertEquals(isPublicHttpUrl('http://8.8.8.8/x'), true)
  for (const url of ['ftp://exemplo.com/x', 'file:///etc/passwd', 'nao-e-url', '']) assertEquals(isPublicHttpUrl(url), false, url)
})

Deno.test('isPublicHttpUrl: ponto final repetido em host interno é recusado (kong.., localhost.., foo.internal..)', () => {
  for (const url of ['http://kong../x', 'http://localhost../x', 'http://foo.internal../x']) {
    assertEquals(isPublicHttpUrl(url), false, url)
  }
})
