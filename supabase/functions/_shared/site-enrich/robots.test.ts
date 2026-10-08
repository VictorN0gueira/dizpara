import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { parseRobots } from './robots.ts'

// robots.txt: o worker de enriquecimento só lê o que o site permite a bots. Semântica no estilo do Google: grupo específico do nosso
// bot vence o grupo "*", regra mais longa vence, empate vai para Allow, curingas (*) e fim de URL ($).

const BOT = 'dizparabot'
const allows = (txt: string, path: string) => parseRobots(txt, BOT).allows(path)

Deno.test('arquivo vazio ou sem grupo aplicável: tudo permitido', () => {
  assert(allows('', '/'))
  assert(allows('# só comentário', '/contato'))
  assert(allows('User-agent: googlebot\nDisallow: /', '/')) // regra de OUTRO bot não vale para nós
})

Deno.test('User-agent: * com "Disallow: /" bloqueia tudo, inclusive a home', () => {
  const t = 'User-agent: *\nDisallow: /'
  assert(!allows(t, '/'))
  assert(!allows(t, '/contato'))
})

Deno.test('"Disallow:" vazio não bloqueia nada', () => {
  assert(allows('User-agent: *\nDisallow:', '/qualquer/coisa'))
})

Deno.test('o grupo do NOSSO bot vence o grupo "*" (e o "*" só vale se não houver o nosso)', () => {
  const t = 'User-agent: *\nDisallow: /\n\nUser-agent: DizParaBot\nDisallow: /privado'
  assert(allows(t, '/'))
  assert(allows(t, '/contato'))
  assert(!allows(t, '/privado/x'))
})

Deno.test('o nome do bot casa por contenção e sem diferenciar caixa ("DizPara" também vale para nós)', () => {
  assert(!allows('User-agent: DIZPARA\nDisallow: /', '/'))
  assert(!allows('user-agent: dizparabot\ndisallow: /', '/'))
})

Deno.test('várias linhas User-agent seguidas formam UM grupo', () => {
  const t = 'User-agent: googlebot\nUser-agent: dizparabot\nDisallow: /x'
  assert(!allows(t, '/x'))
  assert(allows(t, '/y'))
})

Deno.test('regra mais longa vence; empate vai para Allow', () => {
  const t = 'User-agent: *\nDisallow: /private\nAllow: /private/public'
  assert(!allows(t, '/private/segredo'))
  assert(allows(t, '/private/public/a'))
  assert(allows('User-agent: *\nDisallow: /a\nAllow: /a', '/a')) // mesmo tamanho: Allow
  assert(allows('User-agent: *\nAllow: /a\nDisallow: /a', '/a'))
})

Deno.test('regra é prefixo: "Disallow: /contato" bloqueia /contato e /contato-comercial, não a home', () => {
  const t = 'User-agent: *\nDisallow: /contato'
  assert(!allows(t, '/contato'))
  assert(!allows(t, '/contato-comercial'))
  assert(allows(t, '/'))
  assert(allows(t, '/sobre'))
})

Deno.test('curingas (*) e fim de URL ($)', () => {
  const t = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/cache'
  assert(!allows(t, '/a/b.pdf'))
  assert(allows(t, '/a/b.pdf?x=1')) // $ ancora no fim do caminho+query
  assert(!allows(t, '/tmp123/cache'))
  assert(allows(t, '/tmp123/outra'))
  assert(!allows('User-agent: *\nDisallow: /exato$', '/exato'))
  assert(allows('User-agent: *\nDisallow: /exato$', '/exato/mais'))
})

Deno.test('comentários, CRLF, espaços e maiúsculas são tolerados; linhas inválidas são ignoradas', () => {
  const t = '# cabeçalho\r\nUser-Agent :   *   # todos\r\nDISALLOW: /admin  # painel\r\nlixo sem dois pontos\r\nSitemap: https://x.com/s.xml\r\n'
  assert(!allows(t, '/admin/login'))
  assert(allows(t, '/'))
})

Deno.test('regras que não começam com / ou * são ignoradas', () => {
  assert(allows('User-agent: *\nDisallow: admin', '/admin'))
})

Deno.test('arquivo gigante ou padrões patológicos não travam', () => {
  const rules = Array.from({ length: 20_000 }, (_, i) => `Disallow: /p${i}/*/*/*/*/x`).join('\n')
  const t = `User-agent: *\n${rules}\nDisallow: /${'*a'.repeat(5_000)}`
  const t0 = performance.now()
  parseRobots(t, BOT).allows('/' + 'a'.repeat(2_000))
  assert(performance.now() - t0 < 1_000)
  assertEquals(typeof parseRobots(t, BOT).allows('/'), 'boolean')
})

Deno.test('o teto de regras vale POR GRUPO: milhares de regras de outros bots não apagam as regras do nosso grupo', () => {
  const others = Array.from({ length: 2_500 }, (_, i) => `Disallow: /outro${i}/`).join('\n')
  const t = `User-agent: googlebot\n${others}\n\nUser-agent: dizparabot\nDisallow: /privado\n`
  assertEquals(allows(t, '/privado/x'), false)
  assertEquals(allows(t, '/publico'), true)
  // e o mesmo vale para o grupo "*" quando não há grupo nosso
  const star = `User-agent: googlebot\n${others}\n\nUser-agent: *\nDisallow: /privado\n`
  assertEquals(allows(star, '/privado/x'), false)
})
