// Testes do núcleo reutilizado por todas as rotas: validador, roteador, corpo e paginação.

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { s } from './validate.ts'
import { compileRoutes, matchRoute, normalizePath } from './router.ts'
import {
  decodeCursor,
  encodeCursor,
  keysetOrFilter,
  pageResult,
  parseJsonObject,
  parsePage,
  readBodyText,
} from './http.ts'
import { ApiError, defineRoute } from './types.ts'

function issuesOf(fn: () => unknown): Array<{ field: string; message: string }> {
  try {
    fn()
  } catch (e) {
    if (e instanceof ApiError) return (e.details as Array<{ field: string; message: string }>) ?? []
    throw e
  }
  throw new Error('esperava ApiError')
}

// ─── validate ────────────────────────────────────────────────────────────────

const leadSchema = s.object({
  name: s.string({ min: 1, max: 20 }),
  email: s.email().nullable().optional(),
  tags: s.array(s.string({ min: 1, max: 10 }), { max: 3, unique: true }).optional(),
  rating: s.number({ min: 0, max: 5 }).optional(),
  status: s.enum(['novo', 'vendido'] as const).optional(),
})

Deno.test('validate: corpo válido passa e devolve só o que foi enviado', () => {
  const out = leadSchema.parse({ name: '  Acme  ', tags: ['a', 'a', 'b'] })
  assertEquals(out, { name: 'Acme', tags: ['a', 'b'] })
})

Deno.test('validate: WHITELIST -- campo desconhecido (org_id, lead_score) é 400, não é ignorado', () => {
  const issues = issuesOf(() => leadSchema.parse({ name: 'x', org_id: 'abc', lead_score: 100 }))
  assertEquals(issues.map((i) => i.field).sort(), ['lead_score', 'org_id'])
})

Deno.test('validate: devolve TODOS os erros de uma vez, com o caminho do campo', () => {
  const issues = issuesOf(() => leadSchema.parse({ name: '', email: 'sem-arroba', tags: ['ok', 123], rating: 9, status: 'x' }))
  const fields = issues.map((i) => i.field)
  assert(fields.includes('name') && fields.includes('email') && fields.includes('tags[1]') && fields.includes('rating') && fields.includes('status'))
})

Deno.test('validate: obrigatório ausente; opcional pode faltar; nullable aceita null', () => {
  assertEquals(issuesOf(() => leadSchema.parse({})).map((i) => i.field), ['name'])
  assertEquals(leadSchema.parse({ name: 'x', email: null }), { name: 'x', email: null })
  // null em campo que NÃO é nullable é erro
  assertEquals(issuesOf(() => leadSchema.parse({ name: null })).map((i) => i.field), ['name'])
})

Deno.test('validate: string rejeita NUL e caracteres de controle (derrubam INSERT no Postgres)', () => {
  assertEquals(issuesOf(() => leadSchema.parse({ name: 'a\u0000b' })).length, 1)
  assertEquals(issuesOf(() => leadSchema.parse({ name: 'a\u0007b' })).length, 1)
  // \n \r \t continuam permitidos
  assertEquals(s.string({ trim: false }).run('a\nb', 'x', []), 'a\nb')
})

Deno.test('validate: tipo errado e corpo que não é objeto', () => {
  assertEquals(issuesOf(() => leadSchema.parse({ name: 42 })).length, 1)
  assertEquals(issuesOf(() => leadSchema.parse([])).length, 1)
  assertEquals(issuesOf(() => leadSchema.parse(null)).length, 1)
  assertEquals(issuesOf(() => leadSchema.parse('texto')).length, 1)
})

Deno.test('validate: url exige https quando pedido e rejeita credenciais embutidas', () => {
  const sch = s.object({ u: s.url({ httpsOnly: true }) })
  assertEquals(sch.parse({ u: 'https://a.com/x' }).u, 'https://a.com/x')
  assertEquals(issuesOf(() => sch.parse({ u: 'http://a.com' })).length, 1)
  assertEquals(issuesOf(() => sch.parse({ u: 'https://user:pw@a.com' })).length, 1)
  assertEquals(issuesOf(() => sch.parse({ u: 'javascript:alert(1)' })).length, 1)
  assertEquals(issuesOf(() => sch.parse({ u: 'nao é url' })).length, 1)
})

Deno.test('validate: uuid, integer, boolean (com coerce de query), datetime normaliza pra UTC', () => {
  const sch = s.object({
    id: s.uuid(),
    n: s.integer({ min: 1, max: 10, coerce: true }),
    b: s.boolean({ coerce: true }),
    d: s.datetime(),
  })
  const out = sch.parse({ id: '11111111-1111-4111-8111-111111111111', n: '7', b: 'true', d: '2026-10-02T10:00:00-03:00' })
  assertEquals(out.n, 7)
  assertEquals(out.b, true)
  assertEquals(out.d, '2026-10-02T13:00:00.000Z')
  assertEquals(issuesOf(() => sch.parse({ id: 'x', n: 1.5, b: 'talvez', d: 'ontem' })).length, 4)
  assertEquals(issuesOf(() => sch.parse({ id: '11111111-1111-4111-8111-111111111111', n: 11, b: true, d: '2026-10-02T10:00:00Z' })).length, 1)
})

Deno.test('validate: json livre rejeita __proto__/constructor e tamanho excessivo', () => {
  const sch = s.object({ cf: s.json({ maxBytes: 100 }) })
  assertEquals(sch.parse({ cf: { a: 1, b: 'x' } }).cf, { a: 1, b: 'x' })
  assertEquals(issuesOf(() => sch.parse(JSON.parse('{"cf":{"__proto__":{"x":1}}}'))).length, 1)
  assertEquals(issuesOf(() => sch.parse({ cf: { constructor: 1 } })).length, 1)
  assertEquals(issuesOf(() => sch.parse({ cf: { big: 'x'.repeat(200) } })).length, 1)
  assertEquals(issuesOf(() => sch.parse({ cf: [1, 2] })).length, 1)
})

// ─── router ──────────────────────────────────────────────────────────────────

const mk = (method: 'GET' | 'POST' | 'DELETE', path: string) =>
  defineRoute({ method, path, scope: null, rateClass: 'read', idempotency: 'none', summary: path, handler: () => Promise.resolve({ status: 200, data: null }) })

Deno.test('router: rota literal vence rota com parâmetro na mesma posição', () => {
  const routes = compileRoutes([mk('GET', '/leads/:id'), mk('GET', '/leads/search'), mk('GET', '/leads')])
  const m = matchRoute(routes, 'GET', '/leads/search')
  assert(m.kind === 'match' && m.route.def.path === '/leads/search')
  const p = matchRoute(routes, 'GET', '/leads/abc')
  assert(p.kind === 'match' && p.route.def.path === '/leads/:id' && p.params.id === 'abc')
})

Deno.test('router: 404, 405 com Allow e params decodificados', () => {
  const routes = compileRoutes([mk('GET', '/leads/:id/tags/:tag'), mk('DELETE', '/leads/:id/tags/:tag')])
  assertEquals(matchRoute(routes, 'GET', '/outra').kind, 'not_found')
  const r = matchRoute(routes, 'POST', '/leads/1/tags/x')
  assert(r.kind === 'method_not_allowed' && r.allow.includes('GET') && r.allow.includes('DELETE'))
  const m = matchRoute(routes, 'DELETE', '/leads/1/tags/vip%20cliente')
  assert(m.kind === 'match' && m.params.tag === 'vip cliente')
})

Deno.test('router: parâmetro malicioso (barra codificada, NUL, codificação quebrada) vira 400', () => {
  const routes = compileRoutes([mk('GET', '/leads/:id')])
  assertThrows(() => matchRoute(routes, 'GET', '/leads/a%2Fb'), ApiError)
  assertThrows(() => matchRoute(routes, 'GET', '/leads/a%00b'), ApiError)
  assertThrows(() => matchRoute(routes, 'GET', '/leads/%E0%A4%A'), ApiError)
})

Deno.test('router: normalizePath remove prefixos de infraestrutura e barra final', () => {
  assertEquals(normalizePath('/functions/v1/api-v1/leads/'), '/leads')
  assertEquals(normalizePath('/api-v1/leads'), '/leads')
  assertEquals(normalizePath('/v1/leads'), '/leads')
  assertEquals(normalizePath('/functions/v1/api-v1'), '/')
  assertEquals(normalizePath('/leads'), '/leads')
})

Deno.test('router: compileRoutes recusa rota duplicada, path malformado e parâmetro repetido', () => {
  assertThrows(() => compileRoutes([mk('GET', '/a'), mk('GET', '/a')]))
  assertThrows(() => compileRoutes([mk('GET', '/A b')]))
  assertThrows(() => compileRoutes([mk('GET', '/x/:id/y/:id')]))
})

// ─── http: corpo e paginação ─────────────────────────────────────────────────

Deno.test('parseJsonObject: vazio -> {}; inválido e não-objeto -> 400', () => {
  assertEquals(parseJsonObject(''), {})
  assertEquals(parseJsonObject('  '), {})
  assertEquals(parseJsonObject('{"a":1}'), { a: 1 })
  assertThrows(() => parseJsonObject('{x'), ApiError)
  assertThrows(() => parseJsonObject('[1]'), ApiError)
  assertThrows(() => parseJsonObject('"txt"'), ApiError)
  assertThrows(() => parseJsonObject('null'), ApiError)
})

Deno.test('readBodyText: aborta ao passar do teto MESMO sem Content-Length (chunked)', async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('x'.repeat(600)))
      c.enqueue(new TextEncoder().encode('y'.repeat(600)))
      c.close()
    },
  })
  const req = new Request('https://x.test', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
  let status = 0
  try {
    await readBodyText(req, 1000)
  } catch (e) {
    status = (e as ApiError).status
  }
  assertEquals(status, 413)
})

Deno.test('paginação: limit padrão 50, máx 200, inválido -> 400', () => {
  assertEquals(parsePage(new URLSearchParams('')).limit, 50)
  assertEquals(parsePage(new URLSearchParams('limit=200')).limit, 200)
  for (const bad of ['0', '201', '-1', 'abc', '1.5', '99999']) {
    assertThrows(() => parsePage(new URLSearchParams(`limit=${bad}`)), ApiError)
  }
})

Deno.test('cursor: ida e volta; e cursor FORJADO nunca chega ao filtro .or() do PostgREST', () => {
  const c = encodeCursor('2026-10-02T12:00:00.123456+00:00', '11111111-1111-4111-8111-111111111111')
  assertEquals(decodeCursor(c), { createdAt: '2026-10-02T12:00:00.123456+00:00', id: '11111111-1111-4111-8111-111111111111' })
  assertEquals(
    keysetOrFilter(decodeCursor(c)),
    'created_at.lt.2026-10-02T12:00:00.123456+00:00,and(created_at.eq.2026-10-02T12:00:00.123456+00:00,id.lt.11111111-1111-4111-8111-111111111111)',
  )
  const forjado = (payload: unknown) => btoa(JSON.stringify(payload)).replace(/=+$/, '')
  assertThrows(() => decodeCursor(forjado({ c: '2026-10-02T12:00:00Z),org_id.eq.x,(a.eq.1', i: '11111111-1111-4111-8111-111111111111' })), ApiError)
  assertThrows(() => decodeCursor(forjado({ c: '2026-10-02T12:00:00Z', i: 'x),status.eq.novo' })), ApiError)
  assertThrows(() => decodeCursor('isto não é base64 $$$'), ApiError)
  assertThrows(() => decodeCursor(forjado('texto')), ApiError)
})

Deno.test('pageResult: limit+1 linhas -> corta e gera next_cursor; menos -> sem cursor', () => {
  const rows = [1, 2, 3].map((n) => ({ id: `11111111-1111-4111-8111-11111111111${n}`, created_at: `2026-10-02T12:00:0${n}Z` }))
  const cheia = pageResult(rows, 2)
  assertEquals(cheia.items.length, 2)
  assert(cheia.nextCursor !== null)
  assertEquals(decodeCursor(cheia.nextCursor!).id, rows[1].id)
  const fim = pageResult(rows.slice(0, 2), 2)
  assertEquals(fim.nextCursor, null)
})

// ─── entrada inválida nunca vira 5xx (QA ao vivo de 2026-10-03) ───────────────

Deno.test('parseJsonObject: surrogate UTF-16 solto (valor ou chave) -> 400, par válido (emoji) passa', () => {
  // O Postgres recusa surrogate solto em text/jsonb (22P05): sem essa barreira vira 500.
  assertThrows(() => parseJsonObject('{"name":"abc\ud800"}'), ApiError, 'Unicode')
  assertThrows(() => parseJsonObject('{"name":"\udc00abc"}'), ApiError, 'Unicode')
  assertThrows(() => parseJsonObject('{"a":{"b":["x","\ud83d"]}}'), ApiError, 'Unicode')
  assertThrows(() => parseJsonObject('{"\ud800":1}'), ApiError, 'Unicode')
  assertEquals(parseJsonObject('{"name":"ok \ud83d\ude00 fim"}'), { name: 'ok 😀 fim' })
  assertEquals(parseJsonObject('{"name":"ação — çãõ"}'), { name: 'ação — çãõ' })
})

Deno.test('parseJsonObject: aninhamento acima do limite -> 400 (sem RangeError), abaixo passa', () => {
  const nested = (n: number) => '{"a":' + '['.repeat(n) + ']'.repeat(n) + '}'
  assertThrows(() => parseJsonObject(nested(6000)), ApiError, 'aninhado')
  assertThrows(() => parseJsonObject(nested(40)), ApiError, 'aninhado')
  assertEquals(Object.keys(parseJsonObject(nested(20))), ['a'])
  // objetos aninhados contam do mesmo jeito
  const objs = (n: number) => '{"a":'.repeat(n) + '1' + '}'.repeat(n)
  assertThrows(() => parseJsonObject(objs(40)), ApiError, 'aninhado')
  assertEquals(Object.keys(parseJsonObject(objs(20))), ['a'])
})

Deno.test('datetime: data inexistente, ano 0000 e fuso impossível -> invalid; data real passa', () => {
  const sch = s.object({ d: s.datetime() })
  for (const bad of [
    '0000-01-01T00:00:00Z',
    '2026-02-30T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2025-02-29T00:00:00Z',
    '2026-01-01T00:00:00+99:99',
    '2026-01-01T25:00:00Z',
    '2026-01-01T00:61:00Z',
  ]) {
    assert(issuesOf(() => sch.parse({ d: bad })).length > 0, `deveria rejeitar ${bad}`)
  }
  assertEquals(sch.parse({ d: '2024-02-29T10:00:00Z' }), { d: '2024-02-29T10:00:00.000Z' })
  assertEquals(sch.parse({ d: '2026-10-02T14:30:00-03:00' }), { d: '2026-10-02T17:30:00.000Z' })
})

// ─── revisão independente 2026-10-03: contrato antigo (hora obrigatória) e o que o Postgres ainda recusava ───

Deno.test('datetime: só a data (sem hora) é recusada, como sempre foi; com hora passa', () => {
  const sch = s.object({ d: s.datetime() })
  for (const bad of ['2026-10-01', '2026-10-01Z', '2026-10-01T', '2026-10-01 ']) {
    assert(issuesOf(() => sch.parse({ d: bad })).length > 0, `deveria rejeitar ${bad}`)
  }
  assertEquals(sch.parse({ d: '2026-10-01T00:00:00Z' }), { d: '2026-10-01T00:00:00.000Z' })
  assertEquals(sch.parse({ d: '2026-10-01T09:30' }).d.startsWith('2026-10-01T'), true) // sem segundos e sem fuso continua valendo
})

Deno.test('datetime: fuso acima de ±15:59 (o Postgres recusa com 22009) e ano 0/10000 depois de normalizar para UTC -> invalid', () => {
  const sch = s.object({ d: s.datetime() })
  for (const bad of [
    '2026-10-01T10:00:00+16:00', '2026-10-01T10:00:00-23:59', '2026-10-01T10:00:00+23:00',
    '0001-01-01T00:00:00+05:00', // vira 0000-12-31T19:00Z (ano 0)
    '9999-12-31T23:59:59-05:00', // vira 10000-01-01T04:59:59Z
  ]) {
    assert(issuesOf(() => sch.parse({ d: bad })).length > 0, `deveria rejeitar ${bad}`)
  }
  for (const ok of ['2026-10-01T10:00:00+15:59', '2026-10-01T10:00:00-12:00', '2026-10-01T10:00:00+14:00', '0001-01-01T00:00:00Z', '9999-12-31T23:59:59Z']) {
    assertEquals(typeof sch.parse({ d: ok }).d, 'string', `deveria aceitar ${ok}`) // parse não lança
  }
})

Deno.test('decodeCursor: fuso impossível para o Postgres (+16:00, +23:59) -> 400, em vez de estourar 22009 no banco', () => {
  const id = '5692ede7-f956-468f-8282-ef3e42ad6a06'
  for (const bad of ['2026-10-02T14:30:00+16:00', '2026-10-02T14:30:00.123456+23:59']) {
    assertThrows(() => decodeCursor(encodeCursor(bad, id)), ApiError, 'Cursor')
  }
  assertEquals(decodeCursor(encodeCursor('2026-10-02T14:30:00.123456-03:00', id)).id, id)
})

Deno.test('decodeCursor: cursor bem formado mas com data impossível -> 400', () => {
  const id = '5692ede7-f956-468f-8282-ef3e42ad6a06'
  for (const bad of ['0000-01-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-02-31T00:00:00Z', '2026-01-01T00:00:00+99:99']) {
    assertThrows(() => decodeCursor(encodeCursor(bad, id)), ApiError, 'Cursor')
  }
  assertEquals(decodeCursor(encodeCursor('2026-10-02T14:30:00.123456+00:00', id)).id, id)
})

// ─── number com limite de casas e url sem quebra de linha (QA ao vivo 2026-10-03) ─────────────────────────────

Deno.test('number: maxDecimals recusa casas a mais em vez de arredondar em silêncio (rating 4.55 virava 4.6)', () => {
  const sch = s.object({ rating: s.number({ min: 0, max: 5, maxDecimals: 1 }) })
  for (const ok of [0, 4, 4.5, 5, 0.1, 3.0]) assertEquals(sch.parse({ rating: ok }), { rating: ok })
  for (const bad of [4.55, 4.05, 0.01, 2.999]) {
    assertEquals(issuesOf(() => sch.parse({ rating: bad })).map((i) => i.field), ['rating'], String(bad))
    assert(issuesOf(() => sch.parse({ rating: bad }))[0].message.includes('1 casa decimal'), String(bad))
  }
  // sem a opção o comportamento antigo não muda
  assertEquals(s.object({ n: s.number() }).parse({ n: 4.55 }), { n: 4.55 })
  // com coerce (query string) o limite vale igual
  assertEquals(issuesOf(() => s.object({ n: s.number({ coerce: true, maxDecimals: 1 }) }).parse({ n: '4.55' })).length, 1)
})

Deno.test('url: CR, LF e TAB embutidos são recusados (new URL() os descartaria mas o texto cru era gravado)', () => {
  const sch = s.object({ u: s.url() })
  for (const bad of ['https://exemplo.com/a\r\nSet-Cookie: x=1', 'https://exemplo.com/a\nb', 'https://exemplo.com/\tb', 'https://exemplo.com\r/x']) {
    const issues = issuesOf(() => sch.parse({ u: bad }))
    assertEquals(issues.map((i) => i.field), ['u'], JSON.stringify(bad))
    assert(issues[0].message.includes('quebra de linha'), JSON.stringify(bad))
  }
  assertEquals(sch.parse({ u: 'https://exemplo.com/a?b=1#c' }), { u: 'https://exemplo.com/a?b=1#c' })
  assertEquals(s.object({ u: s.url({ httpsOnly: true }) }).parse({ u: 'https://ok.com' }), { u: 'https://ok.com' })
})

Deno.test('url: forma sem "//" é recusada (new URL a aceita, mas o CHECK ^https?:// do banco não: migration 633)', () => {
  const sch = s.object({ u: s.url() })
  for (const bad of ['https:exemplo.com', 'https:/exemplo.com', 'HTTPS:exemplo.com', 'http:\\\\exemplo.com']) {
    assertEquals(issuesOf(() => sch.parse({ u: bad })).map((i) => i.field), ['u'], JSON.stringify(bad))
  }
  // espaço nas pontas: o string() corta e devolve o texto cortado, que é o que se grava (e o CHECK do banco aceita)
  assertEquals(sch.parse({ u: ' https://exemplo.com ' }), { u: 'https://exemplo.com' })
  // as formas legítimas seguem aceitas, inclusive maiúsculas no esquema e porta
  assertEquals(sch.parse({ u: 'HTTPS://Exemplo.com:8443/a?b=1' }), { u: 'HTTPS://Exemplo.com:8443/a?b=1' })
  assertEquals(sch.parse({ u: 'http://exemplo.com' }), { u: 'http://exemplo.com' })
})
