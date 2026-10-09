import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { enrichFromWebsite, normalizeWebsite, type EnrichDeps } from './enrich-run.ts'
import type { FetchFailure, FetchResult } from './fetch-site.ts'

// Orquestração por lead: robots.txt → home → (só se faltar e-mail) até 2 páginas de contato → escolhe UM e-mail e as redes.
// A rede é injetada: o mapa abaixo faz o papel da internet; o que não está nele devolve 404.

const okPage = (url: string, body: string): FetchResult => ({ ok: true, status: 200, url, body, truncated: false })
const bad = (reason: FetchFailure, retryable = false, status?: number): FetchResult => (status === undefined ? { ok: false, reason, retryable } : { ok: false, reason, status, retryable })

function web(pages: Record<string, FetchResult>) {
  const requested: string[] = []
  const deps: EnrichDeps = {
    fetchPage: (url: string) => {
      requested.push(url)
      return Promise.resolve(pages[url] ?? bad('http_4xx', false, 404))
    },
  }
  return { deps, requested }
}

const HOME = 'https://loja.com.br/'
const ROBOTS = 'https://loja.com.br/robots.txt'
const noRobots = { [ROBOTS]: bad('http_4xx', false, 404) }

// ── marketplaces e agregadores: o "site" do lead é uma página DENTRO da plataforma (achado da revisão de segurança) ───────────────
Deno.test('normalizeWebsite: marketplace/agregador/mapa/delivery => platform_site (a home seria a da PLATAFORMA, com o SAC dela)', () => {
  for (const w of ['https://www.ifood.com.br/delivery/recife-pe/loja-x/abc', 'mercadolivre.com.br/loja', 'https://pt.olx.com.br/x', 'https://www.tripadvisor.com.br/Restaurant_Review-x',
    'https://www.doctoralia.com.br/dr-fulano', 'https://www.guiamais.com.br/recife/loja', 'https://www.apontador.com.br/local/x', 'https://shopee.com.br/loja',
    'https://www.amazon.com.br/s?k=x', 'https://www.booking.com/hotel/br/x.html', 'https://www.telelistas.net/pe/recife/x']) {
    assertEquals(normalizeWebsite(w), { ok: false, reason: 'platform_site' }, w)
  }
  // site próprio de negócio continua valendo, inclusive em subdomínio de construtor de sites
  assertEquals(normalizeWebsite('https://minhaloja.wixsite.com/inicio'), { ok: true, origin: 'https://minhaloja.wixsite.com' })
  assertEquals(normalizeWebsite('https://lojaexemplo.com.br/ifood'), { ok: true, origin: 'https://lojaexemplo.com.br' })
})

Deno.test('o robots.txt é pedido com a opção robots=true (content-type livre); as demais páginas, não', async () => {
  const calls: Array<[string, boolean | undefined]> = []
  const deps: EnrichDeps = {
    fetchPage: (url, opts) => {
      calls.push([url, opts?.robots])
      return Promise.resolve(url.endsWith('/robots.txt') ? okPage(url, 'User-agent: *\nDisallow:') : okPage(url, '<a href="mailto:contato@loja.com.br">x</a>'))
    },
  }
  await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(calls, [['https://loja.com.br/robots.txt', true], ['https://loja.com.br/', undefined]])
})

// ── normalização do que o lead tem em "website" ──────────────────────────────────────────────────────────────────────────────
Deno.test('normalizeWebsite: sem esquema vira https; caminho, query, porta e www ficam só na origem', () => {
  assertEquals(normalizeWebsite('loja.com.br'), { ok: true, origin: 'https://loja.com.br' })
  assertEquals(normalizeWebsite('  HTTP://LOJA.com.br/pt/home?utm_source=google  '), { ok: true, origin: 'https://loja.com.br' })
  assertEquals(normalizeWebsite('https://www.loja.com.br:443/x'), { ok: true, origin: 'https://www.loja.com.br' })
})

Deno.test('normalizeWebsite: inválido, credenciais e sem ponto => invalid_url; rede social/encurtador/mapa => social_site', () => {
  for (const w of ['', '   ', 'semponto', 'http://', 'https://user:senha@loja.com.br', 'ftp://loja.com.br', 'javascript:alert(1)', 'https://localhost']) {
    assertEquals(normalizeWebsite(w), { ok: false, reason: 'invalid_url' }, w)
  }
  for (const w of ['https://www.instagram.com/loja', 'facebook.com/loja', 'https://wa.me/5581999998888', 'https://linktr.ee/loja',
    'https://www.google.com/maps/place/x', 'https://goo.gl/maps/abc', 'https://bit.ly/x', 'https://l.instagram.com/?u=x', 'tiktok.com/@loja']) {
    assertEquals(normalizeWebsite(w), { ok: false, reason: 'social_site' }, w)
  }
})

// ── fluxo feliz e econômico ──────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('home com e-mail do domínio: pede só robots.txt + home (2 requisições) e grava o e-mail', async () => {
  const { deps, requested } = web({ ...noRobots, [HOME]: okPage(HOME, '<a href="mailto:contato@loja.com.br">x</a><a href="https://instagram.com/loja">ig</a>') })
  const r = await enrichFromWebsite('https://loja.com.br/pt?x=1', deps)
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') {
    assertEquals(r.contacts.email, 'contato@loja.com.br')
    assertEquals(r.contacts.instagram, 'https://www.instagram.com/loja/')
    assertEquals(r.pages, 1)
  }
  assertEquals(requested, [ROBOTS, HOME])
})

Deno.test('sem e-mail na home: segue o link de contato e PARA ao achar o e-mail (não pede /sobre); redes de várias páginas se somam', async () => {
  const contact = 'https://loja.com.br/contato'
  const { deps, requested } = web({
    ...noRobots,
    [HOME]: okPage(HOME, '<a href="/contato">Contato</a><a href="/sobre-nos">Sobre</a><a href="https://instagram.com/loja">ig</a>'),
    [contact]: okPage(contact, '<p>vendas@loja.com.br</p><a href="https://wa.me/5581999998888">zap</a><a href="https://instagram.com/outro">x</a>'),
    'https://loja.com.br/sobre-nos': okPage('https://loja.com.br/sobre-nos', '<a href="https://www.linkedin.com/company/loja-sa">li</a>'),
  })
  const r = await enrichFromWebsite('loja.com.br', deps)
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') {
    assertEquals(r.contacts.email, 'vendas@loja.com.br')
    assertEquals(r.contacts.instagram, 'https://www.instagram.com/loja/') // a primeira (home) vence
    assertEquals(r.contacts.whatsapp, 'https://wa.me/5581999998888')
    assertEquals(r.contacts.linkedin, null) // /sobre-nos não foi pedida: o e-mail já estava resolvido
    assertEquals(r.pages, 2)
  }
  assertEquals(requested, [ROBOTS, HOME, contact])
})

Deno.test('sem e-mail em lugar nenhum: lê as 2 páginas e junta as redes de todas', async () => {
  const { deps, requested } = web({
    ...noRobots,
    [HOME]: okPage(HOME, '<a href="/contato">c</a><a href="/sobre-nos">s</a>'),
    'https://loja.com.br/contato': okPage('https://loja.com.br/contato', '<a href="https://wa.me/5581999998888">z</a>'),
    'https://loja.com.br/sobre-nos': okPage('https://loja.com.br/sobre-nos', '<a href="https://www.linkedin.com/company/loja-sa">li</a>'),
  })
  const r = await enrichFromWebsite('loja.com.br', deps)
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') {
    assertEquals(r.contacts.email, null)
    assertEquals(r.contacts.whatsapp, 'https://wa.me/5581999998888')
    assertEquals(r.contacts.linkedin, 'https://www.linkedin.com/company/loja-sa/')
    assertEquals(r.pages, 3)
  }
  assertEquals(requested.length, 4)
})

Deno.test('orçamento de tempo esgotado (canContinue = false): não pede páginas extras, mas entrega o que a home já deu', async () => {
  const { deps, requested } = web({ ...noRobots, [HOME]: okPage(HOME, '<a href="/contato">c</a><a href="https://instagram.com/loja">ig</a>') })
  const r = await enrichFromWebsite('https://loja.com.br', { ...deps, canContinue: () => false })
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') assertEquals(r.contacts.instagram, 'https://www.instagram.com/loja/')
  assertEquals(requested, [ROBOTS, HOME])
})

Deno.test('contato: no máximo 2 páginas extras; links de OUTRO site e a própria home são ignorados', async () => {
  const { deps, requested } = web({
    ...noRobots,
    [HOME]: okPage(HOME, '<a href="https://outro.com/contato">x</a><a href="/">home</a><a href="/contato">1</a><a href="/fale-conosco">2</a><a href="/sobre">3</a><a href="/about">4</a>'),
  })
  await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(requested, [ROBOTS, HOME, 'https://loja.com.br/contato', 'https://loja.com.br/fale-conosco'])
})

Deno.test('sem e-mail e sem link de contato: termina "done" com e-mail nulo e guarda as redes da home', async () => {
  const { deps, requested } = web({ ...noRobots, [HOME]: okPage(HOME, '<a href="https://facebook.com/loja">fb</a>') })
  const r = await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') { assertEquals(r.contacts.email, null); assertEquals(r.contacts.facebook, 'https://www.facebook.com/loja') }
  assertEquals(requested, [ROBOTS, HOME])
})

Deno.test('e-mail de terceiro (agência/plataforma) NUNCA é gravado, mas é contado como ignorado', async () => {
  const { deps } = web({ ...noRobots, [HOME]: okPage(HOME, '<footer>Site por agencia@outraempresa.com</footer>') })
  const r = await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(r.kind, 'done')
  if (r.kind === 'done') { assertEquals(r.contacts.email, null); assertEquals(r.ignoredEmails, 1) }
})

Deno.test('links relativos são resolvidos contra a URL FINAL da home (redirect para www)', async () => {
  const finalHome = 'https://www.loja.com.br/'
  const { deps, requested } = web({ ...noRobots, [HOME]: okPage(finalHome, '<a href="/contato">c</a>') })
  await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(requested[2], 'https://www.loja.com.br/contato')
})

// ── robots.txt ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('robots.txt bloqueando tudo: não pede a home e devolve robots_disallow', async () => {
  const { deps, requested } = web({ [ROBOTS]: okPage(ROBOTS, 'User-agent: *\nDisallow: /'), [HOME]: okPage(HOME, 'x') })
  assertEquals(await enrichFromWebsite('https://loja.com.br', deps), { kind: 'skipped', reason: 'robots_disallow' })
  assertEquals(requested, [ROBOTS])
})

Deno.test('robots.txt bloqueando só /contato: a home é lida e a página de contato é pulada sem erro', async () => {
  const { deps, requested } = web({ [ROBOTS]: okPage(ROBOTS, 'User-agent: dizparabot\nDisallow: /contato'), [HOME]: okPage(HOME, '<a href="/contato">c</a>') })
  const r = await enrichFromWebsite('https://loja.com.br', deps)
  assertEquals(r.kind, 'done')
  assertEquals(requested, [ROBOTS, HOME])
})

Deno.test('robots.txt ausente (404/403/desafio) não bloqueia; robots.txt com erro do site (5xx/429/timeout) PARA a leitura, sem pedir a home e sem tentar de novo', async () => {
  for (const res of [bad('http_4xx', false, 404), bad('http_403', false, 403), bad('cdn_challenge', false, 403), bad('not_html')]) {
    const { deps, requested } = web({ [ROBOTS]: res, [HOME]: okPage(HOME, 'x') })
    assertEquals((await enrichFromWebsite('https://loja.com.br', deps)).kind, 'done')
    assertEquals(requested, [ROBOTS, HOME])
  }
  for (const [res, reason] of [[bad('http_5xx', true, 503), 'http_5xx'], [bad('http_429', true, 429), 'http_429'], [bad('timeout', true), 'timeout']] as const) {
    const { deps, requested } = web({ [ROBOTS]: res, [HOME]: okPage(HOME, 'x') })
    assertEquals(await enrichFromWebsite('https://loja.com.br', deps), { kind: 'skipped', reason })
    assertEquals(requested, [ROBOTS])
  }
})

// ── falhas da home ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Regra de 09/10/2026 (dono): qualquer erro ao ler o site (HTTP 4xx/5xx/429, sem resposta, DNS, TLS) para na hora e avisa o usuário. Um site
// pausado (503 DEPLOYMENT_PAUSED) fazia a tela esperar 6 min por 3 tentativas. Nenhum erro do SITE vira 'retry'; só falha NOSSA (worker-run).
Deno.test('falhas da home: QUALQUER erro do site vira skipped com o motivo, nada vira retry', async () => {
  for (const [res, expected] of [
    [bad('timeout', true), { kind: 'skipped', reason: 'timeout' }],
    [bad('network', true), { kind: 'skipped', reason: 'network' }],
    [bad('http_429', true, 429), { kind: 'skipped', reason: 'http_429' }],
    [bad('http_5xx', true, 500), { kind: 'skipped', reason: 'http_5xx' }],
    [bad('http_5xx', true, 503), { kind: 'skipped', reason: 'http_5xx' }],
    [bad('http_403', false, 403), { kind: 'skipped', reason: 'http_403' }],
    [bad('cdn_challenge', false, 403), { kind: 'skipped', reason: 'cdn_challenge' }],
    [bad('http_4xx', false, 404), { kind: 'skipped', reason: 'http_4xx' }],
    [bad('not_html'), { kind: 'skipped', reason: 'not_html' }],
    [bad('redirect_external'), { kind: 'skipped', reason: 'redirect_external' }],
    [bad('blocked_host'), { kind: 'skipped', reason: 'blocked_host' }],
    [bad('unresolved'), { kind: 'skipped', reason: 'unresolved' }],
  ] as const) {
    const { deps } = web({ ...noRobots, [HOME]: res })
    assertEquals(await enrichFromWebsite('https://loja.com.br', deps), expected)
  }
})

Deno.test('site que não atende em https (rede/TLS) cai para http; e continua em http nas próximas requisições', async () => {
  for (const reason of ['network', 'tls'] as const) {
    const { deps, requested } = web({
      [ROBOTS]: bad(reason, reason === 'network'),
      'http://loja.com.br/robots.txt': bad('http_4xx', false, 404),
      'http://loja.com.br/': okPage('http://loja.com.br/', '<a href="mailto:contato@loja.com.br">c</a>'),
    })
    const r = await enrichFromWebsite('https://loja.com.br', deps)
    assertEquals(r.kind, 'done')
    assertEquals(requested, [ROBOTS, 'http://loja.com.br/robots.txt', 'http://loja.com.br/'])
  }
})

Deno.test('entrada inválida/rede social: nenhuma requisição é feita', async () => {
  const { deps, requested } = web({})
  assertEquals(await enrichFromWebsite('https://instagram.com/loja', deps), { kind: 'skipped', reason: 'social_site' })
  assertEquals(await enrichFromWebsite('', deps), { kind: 'skipped', reason: 'invalid_url' })
  assertEquals(requested, [])
})

Deno.test('a home nunca é lida se for a home que o robots.txt proíbe, mesmo com regra de Allow para outra página', async () => {
  const { deps, requested } = web({ [ROBOTS]: okPage(ROBOTS, 'User-agent: *\nDisallow: /\nAllow: /contato'), [HOME]: okPage(HOME, 'x') })
  assertEquals((await enrichFromWebsite('https://loja.com.br', deps)).kind, 'skipped')
  assert(!requested.includes(HOME))
})
