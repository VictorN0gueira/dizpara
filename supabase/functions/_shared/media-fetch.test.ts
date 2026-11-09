// Testes do carregador de mídia que entrega à Evolution o CONTEÚDO (base64) em vez de uma URL. A Evolution segue
// redirecionamento a partir de uma rede fora do filtro de egress (provado ao vivo, 2026-11-08), então quem baixa é este
// processo, validando cada salto. Resolvedor de DNS e fetch simulados: nenhum teste faz rede.
//
// Rodar: deno test --allow-env --allow-read _shared/media-fetch.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { encodeBase64 } from 'https://deno.land/std@0.224.0/encoding/base64.ts'
import { describeMediaFailure, loadMediaForEvolution, safeMediaFileName } from './media-fetch.ts'
import type { DnsResolver } from './api/url-guard.ts'

const dnsPara = (tabela: Record<string, string[]>): DnsResolver => (host, tipo) =>
  Promise.resolve(tipo === 'A' ? (tabela[host] ?? []) : [])

const DNS = dnsPara({
  'cdn.exemplo.com.br': ['93.184.216.34'],
  'outro.exemplo.com.br': ['93.184.216.35'],
  'api.exemplo.com.br': ['93.184.216.36'],
  'interno.cliente.com': ['10.0.0.5'],
})
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])

type Chamada = { url: string; init?: RequestInit }
type Rota = () => Response

function fetchDe(rotas: Record<string, Rota>, chamadas: Chamada[] = []): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    chamadas.push({ url, init })
    const rota = rotas[url]
    return rota ? Promise.resolve(rota()) : Promise.reject(new TypeError(`sem rota para ${url}`))
  }) as unknown as typeof fetch
}

const ok = (bytes: Uint8Array, headers: Record<string, string> = {}): Rota => () => new Response(bytes as unknown as BodyInit, { status: 200, headers })
const redireciona = (destino: string): Rota => () => new Response(null, { status: 302, headers: { location: destino } })
const opts = (fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) => ({ resolve: DNS, trustedOrigin: null, fetchImpl, ...extra })

Deno.test('loadMediaForEvolution - baixa a URL pública e entrega o CONTEÚDO em base64, com redirect manual', async () => {
  const chamadas: Chamada[] = []
  const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(fetchDe({ 'https://cdn.exemplo.com.br/a.png': ok(PNG) }, chamadas)))
  assertEquals(r, { url: 'https://cdn.exemplo.com.br/a.png', payload: encodeBase64(PNG), mimetype: '', trusted: false, blocked: false })
  assertEquals(chamadas.length, 1)
  assertEquals(chamadas[0].init?.redirect, 'manual')
})

Deno.test('loadMediaForEvolution - segue redirecionamento PÚBLICO, absoluto ou relativo, conferindo cada salto', async () => {
  const chamadas: Chamada[] = []
  const rotas = {
    'https://cdn.exemplo.com.br/hop1': redireciona('https://outro.exemplo.com.br/b.png'),
    'https://outro.exemplo.com.br/b.png': redireciona('/c.png'),
    'https://outro.exemplo.com.br/c.png': ok(PNG),
  }
  const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/hop1', opts(fetchDe(rotas, chamadas)))
  assertEquals(r.payload, encodeBase64(PNG))
  assertEquals(r.url, 'https://cdn.exemplo.com.br/hop1') // só serve para nome/extensão: a URL de entrada
  assertEquals(chamadas.map((c) => c.url), ['https://cdn.exemplo.com.br/hop1', 'https://outro.exemplo.com.br/b.png', 'https://outro.exemplo.com.br/c.png'])
})

Deno.test('loadMediaForEvolution - redirecionamento para rede interna MORRE no salto (foi o que a Evolution seguia)', async () => {
  for (const destino of ['http://kong:8000/x', 'http://169.254.169.254/latest/meta-data/', 'https://interno.cliente.com/x', 'http://10.0.0.5/x']) {
    const chamadas: Chamada[] = []
    const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/hop1', opts(fetchDe({ 'https://cdn.exemplo.com.br/hop1': redireciona(destino) }, chamadas)))
    assertEquals(r, { url: '', payload: '', mimetype: '', trusted: false, blocked: true, reason: 'redirect' }, destino)
    assertEquals(chamadas.length, 1, `não pode ter buscado ${destino}`)
  }
})

Deno.test('loadMediaForEvolution - redirecionamento sem Location ou com Location inválido é recusado', async () => {
  const sem = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': () => new Response(null, { status: 302 }) })))
  assertEquals(sem.reason, 'http_error')
  const invalido = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': redireciona('http://[') })))
  assertEquals(invalido.reason, 'redirect')
})

Deno.test('loadMediaForEvolution - laço de redirecionamento para no teto', async () => {
  const chamadas: Chamada[] = []
  const rotas = { 'https://cdn.exemplo.com.br/loop': redireciona('https://cdn.exemplo.com.br/loop') }
  const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/loop', opts(fetchDe(rotas, chamadas), { maxRedirects: 2 }))
  assertEquals(r.reason, 'too_many_redirects')
  assertEquals(chamadas.length, 3) // a entrada + 2 saltos; o terceiro redirecionamento não é seguido
})

Deno.test('loadMediaForEvolution - arquivo grande demais é recusado, pelo Content-Length e pelo corpo real', async () => {
  const grande = new Uint8Array(200)
  const porCabecalho = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, { 'content-length': '999999' }) }), { maxBytes: 100 }))
  assertEquals(porCabecalho.reason, 'too_large')
  // Sem Content-Length (ou mentindo): conta os bytes que de fato chegam.
  const porCorpo = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(grande) }), { maxBytes: 100 }))
  assertEquals(porCorpo.reason, 'too_large')
})

Deno.test('loadMediaForEvolution - erro HTTP, corpo vazio, falha de rede e tempo esgotado viram motivos distintos', async () => {
  const http = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': () => new Response('nope', { status: 404 }) })))
  assertEquals(http.reason, 'http_error')
  const vazio = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(new Uint8Array(0)) })))
  assertEquals(vazio.reason, 'http_error')
  const rede = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts((() => Promise.reject(new TypeError('boom'))) as unknown as typeof fetch))
  assertEquals(rede.reason, 'network')
  const tempo = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts((() => Promise.reject(new DOMException('x', 'TimeoutError'))) as unknown as typeof fetch))
  assertEquals(tempo.reason, 'timeout')
})

Deno.test('loadMediaForEvolution - URL inicial interna ou inválida nem chega a fazer a requisição', async () => {
  for (const [url, reason] of [['http://kong:8000/x', 'blocked'], ['https://interno.cliente.com/x', 'blocked'], ['ftp://exemplo.com/x', 'protocol']] as const) {
    const chamadas: Chamada[] = []
    const r = await loadMediaForEvolution(url, opts(fetchDe({}, chamadas)))
    assertEquals(r, { url: '', payload: '', mimetype: '', trusted: false, blocked: true, reason }, url)
    assertEquals(chamadas.length, 0, url)
  }
})

Deno.test('loadMediaForEvolution - URL vazia ou só espaços: sem mídia e sem requisição', async () => {
  const chamadas: Chamada[] = []
  const semMidia = { url: '', payload: '', mimetype: '', trusted: false, blocked: false }
  assertEquals(await loadMediaForEvolution('', opts(fetchDe({}, chamadas))), semMidia)
  assertEquals(await loadMediaForEvolution('   ', opts(fetchDe({}, chamadas))), semMidia)
  assertEquals(chamadas.length, 0)
})

Deno.test('loadMediaForEvolution - Storage do PRÓPRIO sistema segue direto (sem baixar), e só ele', async () => {
  const origem = 'https://api.exemplo.com.br'
  const assinada = 'https://api.exemplo.com.br/storage/v1/object/sign/campaign-media/org/arq.pdf?token=abc'
  const chamadas: Chamada[] = []
  const direto = await loadMediaForEvolution(assinada, opts(fetchDe({}, chamadas), { trustedOrigin: origem }))
  assertEquals(direto, { url: assinada, payload: assinada, mimetype: '', trusted: true, blocked: false })
  assertEquals(chamadas.length, 0)

  // Mesma origem, mas NÃO é objeto do Storage; caminho com `..`; outro host com o mesmo caminho: tudo passa pelo download.
  const casos = [
    'https://api.exemplo.com.br/functions/v1/qualquer',
    'https://api.exemplo.com.br/storage/v1/object/sign/../../functions/v1/x',
    'https://cdn.exemplo.com.br/storage/v1/object/sign/campaign-media/org/arq.pdf',
  ]
  for (const url of casos) {
    const normalizada = new URL(url).href
    const baixou: Chamada[] = []
    const r = await loadMediaForEvolution(url, opts(fetchDe({ [normalizada]: ok(PNG) }, baixou), { trustedOrigin: origem }))
    assertEquals(baixou.length, 1, url)
    assertEquals(r.payload, encodeBase64(PNG), url)
  }
})

Deno.test('loadMediaForEvolution - base64 correto em arquivo que atravessa vários blocos', async () => {
  const bytes = new Uint8Array(70_001)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 256
  const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a.bin', opts(fetchDe({ 'https://cdn.exemplo.com.br/a.bin': ok(bytes) })))
  assertEquals(r.payload, encodeBase64(bytes))
})

Deno.test('loadMediaForEvolution - corpo JSON/HTML/XML é recusado (é o que um serviço interno responde, não mídia)', async () => {
  for (const tipo of ['application/json', 'application/json; charset=utf-8', 'text/html', 'application/xml', 'text/xml', 'application/vnd.api+json', 'application/javascript']) {
    const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, { 'content-type': tipo }) })))
    assertEquals(r.reason, 'content_type', tipo)
    assertEquals(r.payload, '', tipo)
  }
})

Deno.test('loadMediaForEvolution - kind exige Content-Type coerente, aceita octet-stream e sem cabeçalho, e só vale o enum', async () => {
  const get = (tipo: string | null, kind: string) =>
    loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, tipo === null ? {} : { 'content-type': tipo }) }), { kind }))
  assertEquals((await get('image/png', 'image')).blocked, false)
  assertEquals((await get('application/octet-stream', 'image')).blocked, false)
  assertEquals((await get(null, 'video')).blocked, false)
  assertEquals((await get('video/mp4', 'image')).reason, 'content_type')
  assertEquals((await get('image/png', 'audio')).reason, 'content_type')
  // `document` aceita qualquer tipo que não seja da lista recusada (PDF, planilha, zip).
  assertEquals((await get('application/pdf', 'document')).blocked, false)
  // Um `mediatype` fora do enum nem chega a fazer a requisição.
  const chamadas: Chamada[] = []
  const invalido = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG) }, chamadas), { kind: 'sticker' }))
  assertEquals(invalido.reason, 'media_kind')
  assertEquals(chamadas.length, 0)
})

Deno.test('loadMediaForEvolution - octet-stream é aceito mas NÃO vira mimetype (a Evolution o tomaria como o tipo do arquivo)', async () => {
  for (const tipo of ['application/octet-stream', 'binary/octet-stream']) {
    const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, { 'content-type': tipo }) }), { kind: 'image' }))
    assertEquals(r.blocked, false, tipo)
    assertEquals(r.mimetype, '', tipo)
    assertEquals(r.payload, encodeBase64(PNG), tipo)
  }
})

Deno.test('loadMediaForEvolution - JSON/HTML/XML SEM Content-Type (ou genérico) é farejado pelo 1º byte e recusado', async () => {
  const texto = (s: string) => new TextEncoder().encode(s)
  const casos: [string, Uint8Array][] = [
    ['json objeto', texto('{"ok":true}')],
    ['json array com espaços', texto('  \n [1,2]')],
    ['html', texto('<!doctype html><html></html>')],
    ['xml com BOM', new Uint8Array([0xef, 0xbb, 0xbf, ...texto('<?xml version="1.0"?><a/>')])],
  ]
  for (const [nome, bytes] of casos) {
    for (const cabecalhos of [{}, { 'content-type': 'application/octet-stream' }] as Record<string, string>[]) {
      const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(bytes, cabecalhos) })))
      assertEquals(r.reason, 'content_type', `${nome} ${JSON.stringify(cabecalhos)}`)
    }
  }
  // Mídia de verdade começa com outro byte (PNG: 0x89; PDF: "%PDF"), e um text/plain DECLARADO é aceito como documento.
  const pdf = texto('%PDF-1.7 ...')
  assertEquals((await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(pdf) })))).blocked, false)
  const nota = texto('[Atenção] Condições da promoção')
  const declarado = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(nota, { 'content-type': 'text/plain' }) }), { kind: 'document' }))
  assertEquals(declarado.blocked, false)
})

Deno.test('loadMediaForEvolution - application/ogg e application/mp4 valem para áudio/vídeo, e image não os aceita', async () => {
  const get = (tipo: string, kind: string) =>
    loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, { 'content-type': tipo }) }), { kind }))
  assertEquals((await get('application/ogg', 'audio')).blocked, false)
  assertEquals((await get('application/mp4', 'video')).blocked, false)
  assertEquals((await get('application/ogg', 'image')).reason, 'content_type')
})

Deno.test('loadMediaForEvolution - Storage "confiável" também recusa %25 (dupla codificação) e %00 (NUL) no caminho', async () => {
  const origem = 'https://api.exemplo.com.br'
  for (const url of [
    'https://api.exemplo.com.br/storage/v1/object/sign/%252e%252e/x',
    'https://api.exemplo.com.br/storage/v1/object/public/a%00b.png',
  ]) {
    const r = await loadMediaForEvolution(url, opts(fetchDe({}), { trustedOrigin: origem }))
    assertEquals(r.trusted, false, url)
  }
})

Deno.test('loadMediaForEvolution - leitura do corpo em vários blocos, com erro no meio e cancelamento no estouro', async () => {
  const bloco = new Uint8Array(1000).fill(7)
  const emBlocos = (n: number, depois?: () => never): Rota => () =>
    new Response(new ReadableStream({
      pull(c) {
        if (n-- > 0) c.enqueue(bloco)
        else if (depois) depois()
        else c.close()
      },
    }), { status: 200 })
  // 5 blocos de 1000 bytes: monta o arquivo inteiro e confere o conteúdo.
  const inteiro = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': emBlocos(5) })))
  assertEquals(inteiro.payload, encodeBase64(new Uint8Array(5000).fill(7)))
  // Erro de rede no meio do corpo: `network`, sem lançar e sem entregar pedaço.
  const quebrado = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': emBlocos(2, () => { throw new TypeError('reset') }) })))
  assertEquals(quebrado.reason, 'network')
  assertEquals(quebrado.payload, '')
  // Estouro do teto no meio: `too_large` e o corpo é cancelado (não continua lendo).
  let cancelou = false
  const infinito: Rota = () => new Response(new ReadableStream({ pull(c) { c.enqueue(bloco) }, cancel() { cancelou = true } }), { status: 200 })
  const estourou = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': infinito }), { maxBytes: 3500 }))
  assertEquals(estourou.reason, 'too_large')
  assertEquals(cancelou, true)
})

Deno.test('loadMediaForEvolution - cache: vencido sai na LEITURA, passa de 3 entradas expulsa a mais antiga e payload grande não é guardado', async () => {
  const f = fetchDe({
    'https://cdn.exemplo.com.br/1': ok(PNG), 'https://cdn.exemplo.com.br/2': ok(PNG),
    'https://cdn.exemplo.com.br/3': ok(PNG), 'https://cdn.exemplo.com.br/4': ok(PNG),
  })
  const cache = new Map()
  for (const n of [1, 2, 3, 4]) await loadMediaForEvolution(`https://cdn.exemplo.com.br/${n}`, opts(f, { cache }))
  assertEquals(cache.size, 3)
  assertEquals([...cache.keys()].some((k) => k.endsWith('/1')), false) // a mais antiga saiu

  // Entrada vencida: some na próxima LEITURA (de qualquer URL), sem esperar uma gravação.
  const chave = [...cache.keys()][0]
  cache.get(chave).expira = Date.now() - 1
  await loadMediaForEvolution('https://cdn.exemplo.com.br/4', opts(f, { cache }))
  assertEquals(cache.has(chave), false)

  // Payload acima do teto (~3 MB de arquivo) não é retido.
  const grande = new Uint8Array(3 * 1024 * 1024 + 4096)
  const semReter = new Map()
  await loadMediaForEvolution('https://cdn.exemplo.com.br/g', opts(fetchDe({ 'https://cdn.exemplo.com.br/g': ok(grande) }), { cache: semReter }))
  assertEquals(semReter.size, 0)
})

Deno.test('safeMediaFileName - controle bidirecional (U+202E) sai do nome', () => {
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/foto%E2%80%AEgpj.exe'), 'fotogpj.exe')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/a%E2%81%A6b%E2%80%8Fc.png'), 'abc.png')
})

Deno.test('loadMediaForEvolution - sem SUPABASE_PUBLIC_URL nada é confiável, e o aviso sai UMA vez', async () => {
  const anterior = Deno.env.get('SUPABASE_PUBLIC_URL')
  Deno.env.delete('SUPABASE_PUBLIC_URL')
  const avisos: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => { avisos.push(args.join(' ')) }
  try {
    // Instância NOVA do módulo (a query string cria outro módulo): a flag do aviso é global e outros testes podem tê-la acendido.
    const fresca = await import(`./media-fetch.ts?fresh=${Date.now()}`) as typeof import('./media-fetch.ts')
    const url = 'https://cdn.exemplo.com.br/storage/v1/object/sign/campaign-media/x.pdf?token=t'
    const get = () => fresca.loadMediaForEvolution(url, { resolve: DNS, fetchImpl: fetchDe({ [url]: ok(PNG) }), cache: null })
    assertEquals((await get()).trusted, false)
    assertEquals((await get()).trusted, false)
    assertEquals(avisos.filter((a) => a.includes('SUPABASE_PUBLIC_URL ausente')).length, 1)
  } finally {
    console.warn = original
    if (anterior !== undefined) Deno.env.set('SUPABASE_PUBLIC_URL', anterior)
  }
})

Deno.test('loadMediaForEvolution - mimetype sai sanitizado (sem parâmetros, minúsculo) e vazio se o cabeçalho é lixo', async () => {
  const get = (tipo: string) => loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG, { 'content-type': tipo }) })))
  assertEquals((await get('Image/PNG; charset=binary')).mimetype, 'image/png')
  assertEquals((await get('image/svg+xml')).reason, 'content_type') // `+xml` é recusado: SVG pode carregar script e é lido como XML
  assertEquals((await get('isto não é um tipo')).mimetype, '')
})

Deno.test('loadMediaForEvolution - 5xx é repetido UMA vez; falha de rede também; mais que isso não', async () => {
  let n = 0
  const instavel = (() => {
    n++
    return Promise.resolve(n === 1 ? new Response('oops', { status: 503 }) : new Response(PNG as unknown as BodyInit, { status: 200 }))
  }) as unknown as typeof fetch
  const r = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(instavel))
  assertEquals(r.blocked, false)
  assertEquals(n, 2)

  let m = 0
  const sempreCai = (() => {
    m++
    return Promise.resolve(new Response('oops', { status: 500 }))
  }) as unknown as typeof fetch
  const falhou = await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(sempreCai))
  assertEquals(falhou.reason, 'http_error')
  assertEquals(m, 2)

  // Falha de rede imediata (conexão recusada): uma segunda tentativa, e só então `network`.
  let k = 0
  const cai = (() => {
    k++
    return k === 1 ? Promise.reject(new TypeError('connection refused')) : Promise.resolve(new Response(PNG as unknown as BodyInit, { status: 200 }))
  }) as unknown as typeof fetch
  assertEquals((await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(cai))).blocked, false)
  assertEquals(k, 2)
  let j = 0
  const semRede = (() => {
    j++
    return Promise.reject(new TypeError('connection refused'))
  }) as unknown as typeof fetch
  assertEquals((await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(semRede))).reason, 'network')
  assertEquals(j, 2)
})

Deno.test('loadMediaForEvolution - porta explícita e credenciais na URL são recusadas antes de qualquer requisição', async () => {
  for (const url of ['https://cdn.exemplo.com.br:8000/a', 'http://cdn.exemplo.com.br:3000/a', 'https://u:p@cdn.exemplo.com.br/a']) {
    const chamadas: Chamada[] = []
    const r = await loadMediaForEvolution(url, opts(fetchDe({}, chamadas)))
    assertEquals(r.blocked, true, url)
    assertEquals(chamadas.length, 0, url)
  }
  // A porta padrão escrita por extenso continua valendo: o `URL` a normaliza.
  const ok443 = await loadMediaForEvolution('https://cdn.exemplo.com.br:443/a', opts(fetchDe({ 'https://cdn.exemplo.com.br/a': ok(PNG) })))
  assertEquals(ok443.blocked, false)
})

Deno.test('loadMediaForEvolution - Storage "confiável" não aceita %2f/%2e no caminho nem origem parecida', async () => {
  const origem = 'https://api.exemplo.com.br'
  for (const url of [
    'https://api.exemplo.com.br/storage/v1/object/sign/..%2f..%2ffunctions/v1/x',
    'https://api.exemplo.com.br/storage/v1/object/public/%2e%2e/x',
    'https://api.exemplo.com.br.cdn.exemplo.com.br/storage/v1/object/sign/x',
    'http://api.exemplo.com.br/storage/v1/object/sign/x', // outro esquema = outra origem
  ]) {
    const baixou: Chamada[] = []
    const r = await loadMediaForEvolution(url, opts(fetchDe({}, baixou), { trustedOrigin: origem }))
    assertEquals(r.trusted, false, url)
  }
})

Deno.test('loadMediaForEvolution - o mesmo arquivo em 60 s sai do cache; sem cache sempre baixa; recusa nunca é lembrada', async () => {
  const cache = new Map()
  const chamadas: Chamada[] = []
  const f = fetchDe({ 'https://cdn.exemplo.com.br/a.png': ok(PNG, { 'content-type': 'image/png' }) }, chamadas)
  const a = await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(f, { cache }))
  const b = await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(f, { cache }))
  assertEquals(chamadas.length, 1)
  assertEquals(b.payload, a.payload)
  // `kind` diferente = outra chave: a validação de coerência não pode vir de um resultado de outro tipo pedido.
  await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(f, { cache, kind: 'image' }))
  assertEquals(chamadas.length, 2)

  const semCache: Chamada[] = []
  const g = fetchDe({ 'https://cdn.exemplo.com.br/a.png': ok(PNG) }, semCache)
  await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(g, { cache: null }))
  await loadMediaForEvolution('https://cdn.exemplo.com.br/a.png', opts(g, { cache: null }))
  assertEquals(semCache.length, 2)

  const recusa = new Map()
  const h = fetchDe({ 'https://cdn.exemplo.com.br/a': () => new Response('x', { status: 404 }) })
  await loadMediaForEvolution('https://cdn.exemplo.com.br/a', opts(h, { cache: recusa }))
  assertEquals(recusa.size, 0)
})

Deno.test('safeMediaFileName - nome seguro: sem separador, sem "..", sem controle, limitado e com fallback', () => {
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/dir/foto%20bonita.png?x=1#y'), 'foto bonita.png')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/a/%2e%2e%2f%2e%2e%2fetc%2fpasswd'), '.etcpasswd')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/a%5c..%5cb.png'), 'a.b.png')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/a%00b%0d%0a.png'), 'ab.png')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/'), 'arquivo')
  assertEquals(safeMediaFileName('isto não é url'), 'arquivo')
  assertEquals(safeMediaFileName('https://cdn.exemplo.com.br/%E0%A4%A'), 'arquivo') // %-escape malformado não lança
  assertEquals(safeMediaFileName(`https://cdn.exemplo.com.br/${'a'.repeat(300)}.png`).length, 100)
})

Deno.test('describeMediaFailure - toda razão tem frase em português e termina avisando que a mensagem seguiu só com o texto', () => {
  for (const razao of ['blocked', 'protocol', 'unresolved', 'redirect', 'too_many_redirects', 'too_large', 'http_error', 'timeout', 'network', 'content_type', 'media_kind'] as const) {
    const frase = describeMediaFailure(razao)
    assertEquals(frase.startsWith('Mídia não enviada: '), true, razao)
    assertEquals(frase.endsWith('A mensagem seguiu só com o texto.'), true, razao)
  }
})
