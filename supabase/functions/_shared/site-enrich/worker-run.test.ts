import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import type { FetchFailure, FetchResult } from './fetch-site.ts'
import { processRow, type ClaimedRow, type SettleArgs, type RowDeps } from './worker-run.ts'

// O núcleo do worker `enrich-lead-website`: recebe UMA linha reivindicada da fila, lê o site e devolve ao banco (settle) o desfecho.
// A fila e o banco ficam fora (dependências injetadas): aqui só se prova o mapeamento desfecho -> settle e que nada lança exceção.

const ok = (url: string, body: string): FetchResult => ({ ok: true, status: 200, url, body, truncated: false })
const fail = (reason: FetchFailure, retryable = false): FetchResult => ({ ok: false, reason, retryable })
const row = (over: Partial<ClaimedRow> = {}): ClaimedRow =>
  ({ queue_id: 'q1', org_id: 'o1', lead_id: 'l1', website: 'https://loja.com.br', attempts: 1, max_attempts: 3, ...over })

const ROBOTS_OK = 'User-agent: *\nDisallow:'
const HOME = '<html><body><a href="mailto:contato@loja.com.br">fale</a> <a href="https://www.instagram.com/lojaexemplo">ig</a></body></html>'

function mk(pages: Record<string, FetchResult>, settleImpl?: (a: SettleArgs) => Promise<void>) {
  const settled: SettleArgs[] = []
  const fetched: string[] = []
  let t = 1_000
  const deps: RowDeps = {
    fetchPage: (url: string) => { fetched.push(url); return Promise.resolve(pages[url] ?? fail('http_4xx')) },
    settle: settleImpl ?? ((a: SettleArgs) => { settled.push(a); return Promise.resolve() }),
    now: () => (t += 250),
  }
  return { deps, settled, fetched }
}

Deno.test('site lido: settle(done) leva e-mail e redes, páginas, bytes lidos e a duração', async () => {
  const { deps, settled, fetched } = mk({
    'https://loja.com.br/robots.txt': ok('https://loja.com.br/robots.txt', ROBOTS_OK),
    'https://loja.com.br/': ok('https://loja.com.br/', HOME),
  })
  const r = await processRow(row(), deps)
  assert(r.settled)
  assertEquals(fetched, ['https://loja.com.br/robots.txt', 'https://loja.com.br/'])
  assertEquals(settled.length, 1)
  assertEquals(settled[0], {
    queueId: 'q1', attempt: 1, outcome: 'done', reason: null,
    contacts: { email: 'contato@loja.com.br', instagram: 'https://www.instagram.com/lojaexemplo/', facebook: null, linkedin: null, whatsapp: null },
    pages: 1, bytes: new TextEncoder().encode(ROBOTS_OK).length + new TextEncoder().encode(HOME).length, durationMs: 250,
  })
})

Deno.test('robots.txt proíbe: settle(skipped, robots_disallow) e a home NÃO é pedida', async () => {
  const { deps, settled, fetched } = mk({ 'https://loja.com.br/robots.txt': ok('https://loja.com.br/robots.txt', 'User-agent: *\nDisallow: /') })
  await processRow(row(), deps)
  assertEquals(fetched, ['https://loja.com.br/robots.txt'])
  assertEquals([settled[0].outcome, settled[0].reason, settled[0].contacts], ['skipped', 'robots_disallow', null])
})

Deno.test('erro do site (503 no robots.txt): settle(skipped) com o motivo, na PRIMEIRA tentativa e sem pedir a home (regra de 09/10/2026: erro do site para e avisa)', async () => {
  const { deps, settled, fetched } = mk({ 'https://loja.com.br/robots.txt': fail('http_5xx', true) })
  await processRow(row(), deps)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'http_5xx'])
  assertEquals(fetched, ['https://loja.com.br/robots.txt'])
})

Deno.test('site que é rede social/encurtador: skipped sem nenhum pedido de rede', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row({ website: 'https://www.instagram.com/loja' }), deps)
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'social_site'])
})

Deno.test('lead sem site (apagado pela LGPD ou em branco): skipped/no_website, sem rede', async () => {
  for (const website of [null, '', '   ']) {
    const { deps, settled, fetched } = mk({})
    await processRow(row({ website }), deps)
    assertEquals(fetched.length, 0)
    assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'no_website'])
  }
})

Deno.test('linha que já estourou as tentativas (worker caindo em laço): failed/worker_timeout, sem rede', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row({ attempts: 4, max_attempts: 3 }), deps)
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['failed', 'worker_timeout'])
  // no limite exato (3 de 3) a linha ainda é PROCESSADA (não cai no failed/worker_timeout acima); o 503 do site é erro do site: skipped, não retry
  const again = mk({ 'https://loja.com.br/robots.txt': fail('http_5xx', true) })
  await processRow(row({ attempts: 3, max_attempts: 3 }), again.deps)
  assertEquals(again.settled[0].outcome, 'skipped')
})

Deno.test('exceção inesperada na leitura vira retry/worker_error — nunca derruba o lote', async () => {
  const settled: SettleArgs[] = []
  const deps: RowDeps = {
    fetchPage: () => { throw new Error('boom') },
    settle: (a) => { settled.push(a); return Promise.resolve() },
    now: () => 0,
  }
  const r = await processRow(row(), deps)
  assert(r.settled)
  assertEquals([settled[0].outcome, settled[0].reason], ['retry', 'worker_error'])
})

Deno.test('settle que falha (banco fora): processRow NÃO lança e informa settled=false', async () => {
  const { deps } = mk({ 'https://loja.com.br/robots.txt': fail('http_5xx', true) }, () => Promise.reject(new Error('db down')))
  const r = await processRow(row(), deps)
  assertEquals(r.settled, false)
})

Deno.test('o settle leva o número da tentativa reivindicada (um worker lento não fecha a linha que outro já reivindicou de novo)', async () => {
  const { deps, settled } = mk({ 'https://loja.com.br/robots.txt': fail('http_5xx', true) })
  await processRow(row({ attempts: 2 }), deps)
  assertEquals(settled[0].attempt, 2)
})

Deno.test('plataforma/marketplace no campo website: skipped/platform_site sem rede (o contato seria o da plataforma)', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row({ website: 'https://www.ifood.com.br/delivery/recife-pe/loja-x' }), deps)
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'platform_site'])
})

Deno.test('organização fora do lançamento (interruptor do banco): skipped/org_not_enabled, sem rede e sem sequer consultar o pagamento', async () => {
  const asked: string[] = []
  const { deps, settled, fetched } = mk({})
  await processRow(row(), { ...deps, orgEnabled: () => Promise.resolve(false), orgActive: (orgId) => { asked.push(orgId); return Promise.resolve(true) } })
  assertEquals(fetched.length, 0)
  assertEquals(asked, [])
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'org_not_enabled'])
  // habilitada: segue o fluxo normal
  const ok2 = mk({ 'https://loja.com.br/robots.txt': fail('http_5xx', true) })
  await processRow(row(), { ...ok2.deps, orgEnabled: () => Promise.resolve(true) })
  assertEquals(ok2.settled[0].outcome, 'skipped') // chegou a ler o site (e o 503 dele encerrou a leitura): o fluxo normal rodou
})

Deno.test('o interruptor do banco falha (consulta rejeitada): retry/worker_error, sem rede e sem consultar o pagamento — nunca lê o site no escuro', async () => {
  const asked: string[] = []
  const { deps, settled, fetched } = mk({})
  const r = await processRow(row(), {
    ...deps,
    orgEnabled: () => Promise.reject(new Error('db down')),
    orgActive: (orgId) => { asked.push(orgId); return Promise.resolve(true) },
  })
  assert(r.settled)
  assertEquals(fetched.length, 0)
  assertEquals(asked, [])
  assertEquals([settled[0].outcome, settled[0].reason], ['retry', 'worker_error'])
})

Deno.test('o interruptor lançando exceção SÍNCRONA também vira retry/worker_error (não derruba o lote)', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row(), { ...deps, orgEnabled: () => { throw new Error('boom') } })
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['retry', 'worker_error'])
})

Deno.test('organização sem pagamento em dia: skipped/payment_required e NENHUM pedido a site de terceiro (recurso da plataforma)', async () => {
  const asked: string[] = []
  const { deps, settled, fetched } = mk({})
  await processRow(row(), { ...deps, orgActive: (orgId) => { asked.push(orgId); return Promise.resolve(false) } })
  assertEquals(asked, ['o1'])
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'payment_required'])
})

Deno.test('checagem de pagamento que falha (banco fora): retry/worker_error — falha FECHADA, nunca lê o site no escuro', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row(), { ...deps, orgActive: () => Promise.reject(new Error('rpc down')) })
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['retry', 'worker_error'])
})

Deno.test('pagamento em dia: lê o site normalmente', async () => {
  const { deps, settled } = mk({
    'https://loja.com.br/robots.txt': ok('https://loja.com.br/robots.txt', ROBOTS_OK),
    'https://loja.com.br/': ok('https://loja.com.br/', HOME),
  })
  await processRow(row(), { ...deps, orgActive: () => Promise.resolve(true) })
  assertEquals(settled[0].outcome, 'done')
})

// ── lista de domínios bloqueados por pedido do dono do site (migration 606) ──────────────────────────────────────────────────────
// A consulta usa o ORIGIN que o worker de fato buscaria (já normalizado pelo `new URL`: minúsculas, punycode, sem caminho/credenciais),
// não o texto cru de leads.website — assim entradas esquisitas (CRLF, "\", "//host", IDN em Unicode) não escapam do bloqueio.

Deno.test('domínio bloqueado: skipped/domain_blocked, NENHUM pedido de rede; a consulta recebe o origin normalizado', async () => {
  const asked: string[] = []
  const { deps, settled, fetched } = mk({})
  await processRow(row({ website: '  HTTP://WWW.Loja.COM.br/contato?x=1  ' }), { ...deps, isDomainBlocked: (origin) => { asked.push(origin); return Promise.resolve(true) } })
  assertEquals(asked, ['https://www.loja.com.br'])
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'domain_blocked'])
})

Deno.test('IDN em Unicode é consultado em punycode (o que o fetch realmente usaria), não no texto cru', async () => {
  const asked: string[] = []
  const { deps } = mk({})
  await processRow(row({ website: 'https://café.com.br/contato' }), { ...deps, isDomainBlocked: (origin) => { asked.push(origin); return Promise.resolve(false) } })
  assertEquals(asked, ['https://xn--caf-dma.com.br'])
})

Deno.test('site não bloqueado segue o fluxo normal e a consulta é feita UMA vez', async () => {
  let calls = 0
  const { deps, settled } = mk({
    'https://loja.com.br/robots.txt': ok('https://loja.com.br/robots.txt', ROBOTS_OK),
    'https://loja.com.br/': ok('https://loja.com.br/', HOME),
  })
  await processRow(row(), { ...deps, isDomainBlocked: () => { calls++; return Promise.resolve(false) } })
  assertEquals(calls, 1)
  assertEquals(settled[0].outcome, 'done')
})

Deno.test('consulta da lista que falha (banco fora): retry/worker_error — falha FECHADA, nunca lê o site sem saber se está bloqueado', async () => {
  const { deps, settled, fetched } = mk({})
  await processRow(row(), { ...deps, isDomainBlocked: () => Promise.reject(new Error('rpc down')) })
  assertEquals(fetched.length, 0)
  assertEquals([settled[0].outcome, settled[0].reason], ['retry', 'worker_error'])
})

Deno.test('site inválido ou rede social nem consulta a lista (já são recusados antes, sem rede)', async () => {
  let calls = 0
  for (const website of ['semponto', 'https://www.instagram.com/loja', 'https://www.ifood.com.br/delivery/x']) {
    const { deps, settled, fetched } = mk({})
    await processRow(row({ website }), { ...deps, isDomainBlocked: () => { calls++; return Promise.resolve(false) } })
    assertEquals(fetched.length, 0, website)
    assert(settled[0].outcome === 'skipped', website)
  }
  assertEquals(calls, 0)
})

Deno.test('a ordem das barreiras é lançamento da org → pagamento → lista de domínios (a mais barata e a mais geral primeiro)', async () => {
  const order: string[] = []
  const { deps } = mk({})
  await processRow(row(), {
    ...deps,
    orgEnabled: () => { order.push('enabled'); return true },
    orgActive: () => { order.push('active'); return Promise.resolve(true) },
    isDomainBlocked: () => { order.push('blocked'); return Promise.resolve(true) },
  })
  assertEquals(order, ['enabled', 'active', 'blocked'])
})

Deno.test('o robots.txt sai marcado (robots=true) e todo pedido leva o sinal do prazo da linha', async () => {
  const seen: Array<[string, boolean | undefined, boolean]> = []
  const { deps } = mk({})
  await processRow(row(), {
    ...deps,
    fetchPage: (url, opts) => { seen.push([url, opts?.robots, opts?.signal instanceof AbortSignal]); return Promise.resolve(ok(url, url.endsWith('robots.txt') ? ROBOTS_OK : HOME)) },
  })
  assertEquals(seen, [['https://loja.com.br/robots.txt', true, true], ['https://loja.com.br/', undefined, true]])
})

Deno.test('prazo da linha esgotado: o sinal entregue ao fetch aborta e o site lento vira skipped/timeout, sem nova tentativa (não segura o lote)', async () => {
  const { deps, settled } = mk({})
  const slow: RowDeps = {
    ...deps,
    rowBudgetMs: 30,
    fetchPage: (_url, opts) => new Promise<FetchResult>((resolve) => opts?.signal?.addEventListener('abort', () => resolve(fail('timeout', true)), { once: true })),
  }
  const r = await processRow(row(), slow)
  assertEquals(r.settled, true)
  assertEquals([settled[0].outcome, settled[0].reason], ['skipped', 'timeout'])
})

Deno.test('todo motivo enviado ao banco cabe no padrão da coluna (^[a-z0-9_]{1,60}$) — nada de texto livre/PII', async () => {
  const cases: Array<[Record<string, FetchResult>, Partial<ClaimedRow>]> = [
    [{ 'https://loja.com.br/robots.txt': fail('http_5xx', true) }, {}],
    [{ 'https://loja.com.br/robots.txt': ok('', 'User-agent: *\nDisallow: /') }, {}],
    [{ 'https://loja.com.br/robots.txt': ok('', ROBOTS_OK), 'https://loja.com.br/': fail('blocked_host') }, {}],
    [{ 'https://loja.com.br/robots.txt': ok('', ROBOTS_OK), 'https://loja.com.br/': fail('redirect_external') }, {}],
    [{}, { website: 'https://t.me/loja' }],
    [{}, { attempts: 9 }],
  ]
  for (const [pages, over] of cases) {
    const { deps, settled } = mk(pages)
    await processRow(row(over), deps)
    const reason = settled[0].reason
    assert(reason === null || /^[a-z0-9_]{1,60}$/.test(reason), String(reason))
  }
})
