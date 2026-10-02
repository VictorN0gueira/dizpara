// Invariantes do CONJUNTO de rotas (os módulos foram escritos separadamente; é
// aqui que se garante que, juntos, não se contradizem).

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { allRoutes } from './index.ts'
import { compileRoutes, matchRoute } from '../router.ts'
import { API_SCOPES, ApiError } from '../types.ts'
import { makeFakeSb, makeTestContext } from '../test-utils.ts'

// Listagens que devolvem leads (ou IDs de lead) EM MASSA: exigem `can_export_leads` do dono
// do token (migration 579). Lista FIXA de propósito: rota nova que devolva leads em massa
// precisa entrar aqui E chamar `assertCanExportLeads` -- senão este teste pega a omissão.
const BULK_LEAD_ROUTES = [
  'GET /campaigns/:id/recipients',
  'GET /forms/:id/submissions',
  'GET /groups/:id/members',
  'GET /leads',
  'GET /smart-lists/:id/leads',
]
const EXPORT_SUMMARY_SUFFIX = 'Exige que o dono do token possa exportar leads'

Deno.test('registro: compila sem rota duplicada nem path malformado', () => {
  const compiled = compileRoutes(allRoutes)
  assertEquals(compiled.length, allRoutes.length)
  assert(allRoutes.length >= 56, `a API perdeu rotas: só ${allRoutes.length} (eram 56)`)
})

Deno.test('registro: todo escopo existe no universo do banco; só /me é aberto', () => {
  for (const r of allRoutes) {
    if (r.scope === null) {
      assertEquals(`${r.method} ${r.path}`, 'GET /me')
      continue
    }
    assert((API_SCOPES as readonly string[]).includes(r.scope), `${r.method} ${r.path}: escopo inventado ${r.scope}`)
  }
})

Deno.test('registro: GET é sempre classe read e nunca exige Idempotency-Key; mutação nunca é read', () => {
  for (const r of allRoutes) {
    const id = `${r.method} ${r.path}`
    if (r.method === 'GET') {
      assertEquals(r.rateClass, 'read', id)
      assertEquals(r.idempotency, 'none', id)
    } else {
      assert(r.rateClass !== 'read', `${id}: mutação classificada como leitura`)
    }
    assert(r.summary.trim().length >= 10, `${id}: sem resumo`)
  }
})

Deno.test('registro: o que gasta cota ou envia exige Idempotency-Key e usa a classe send', () => {
  const byId = new Map(allRoutes.map((r) => [`${r.method} ${r.path}`, r]))
  for (const id of ['POST /campaigns/:id/dispatch', 'POST /leads/search']) {
    const r = byId.get(id)
    assert(r, `rota ausente: ${id}`)
    assertEquals(r!.idempotency, 'required', id)
    assertEquals(r!.rateClass, 'send', id)
  }
  assertEquals(byId.get('POST /campaigns/:id/dispatch')!.scope, 'campaigns:send')
  assertEquals(byId.get('POST /leads/search')!.scope, 'leads:capture')
})

Deno.test('registro: a superfície prometida existe (recursos × métodos)', () => {
  const have = new Set(allRoutes.map((r) => `${r.method} ${r.path}`))
  for (const id of [
    'GET /me',
    'GET /leads', 'GET /leads/:id', 'POST /leads', 'PATCH /leads/:id', 'DELETE /leads/:id',
    'POST /leads/:id/notes', 'POST /leads/:id/score', 'POST /leads/:id/tags', 'PUT /leads/:id/tags',
    'DELETE /leads/:id/tags/:tag', 'PUT /leads/:id/stage',
    'GET /campaigns', 'GET /campaigns/:id', 'POST /campaigns/:id/pause', 'POST /campaigns/:id/resume', 'POST /campaigns/:id/restart',
    'GET /forms', 'POST /forms', 'PATCH /forms/:id', 'DELETE /forms/:id', 'POST /forms/:slug/submissions',
    'GET /pipeline/stages', 'GET /groups', 'POST /groups', 'POST /groups/:id/members',
    'GET /smart-lists', 'GET /tags', 'POST /tags', 'DELETE /tags/:id',
    'GET /whatsapp/instances', 'GET /templates',
    'GET /webhooks/endpoints', 'POST /webhooks/endpoints', 'DELETE /webhooks/endpoints/:id',
  ]) {
    assert(have.has(id), `rota prometida ausente: ${id}`)
  }
})

Deno.test('registro: rotas literais não são engolidas por rotas com parâmetro', () => {
  const routes = compileRoutes(allRoutes)
  const search = matchRoute(routes, 'POST', '/leads/search')
  assert(search.kind === 'match' && search.route.def.path === '/leads/search')
  const stages = matchRoute(routes, 'GET', '/pipeline/stages')
  assert(stages.kind === 'match' && stages.route.def.path === '/pipeline/stages')
  // a rota com parâmetro continua funcionando para ids
  const lead = matchRoute(routes, 'GET', '/leads/11111111-1111-4111-8111-111111111111')
  assert(lead.kind === 'match' && lead.route.def.path === '/leads/:id')
})

Deno.test('registro: toda listagem de leads em massa exige can_export_leads (403 antes de QUALQUER consulta ou RPC)', async () => {
  const marked = allRoutes
    .filter((r) => r.summary.endsWith(EXPORT_SUMMARY_SUFFIX))
    .map((r) => `${r.method} ${r.path}`)
    .sort()
  assertEquals(marked, BULK_LEAD_ROUTES, 'o conjunto de rotas com a trava mudou: atualize BULK_LEAD_ROUTES e a documentação')

  for (const route of allRoutes.filter((r) => r.summary.endsWith(EXPORT_SUMMARY_SUFFIX))) {
    const id = `${route.method} ${route.path}`
    const fake = makeFakeSb()
    const { ctx } = makeTestContext({
      fake,
      canExportLeads: false,
      scopes: route.scope ? [route.scope] : [],
      params: { id: '11111111-1111-4111-8111-111111111111' },
    })
    let error: unknown = null
    try {
      await route.handler(ctx)
    } catch (e) {
      error = e
    }
    assert(error instanceof ApiError, `${id}: sem can_export_leads deveria lançar ApiError`)
    assertEquals([error.status, error.code], [403, 'forbidden'], id)
    assertEquals(fake.calls.length, 0, `${id}: consultou o banco antes de checar a permissão`)
    assertEquals(fake.rpcCalls.length, 0, `${id}: chamou RPC antes de checar a permissão`)
  }
})

Deno.test('registro: GET /leads/:id (um lead que o integrador já conhece) NÃO exige can_export_leads', () => {
  const route = allRoutes.find((r) => r.method === 'GET' && r.path === '/leads/:id')
  assert(route, 'GET /leads/:id existe')
  assert(!route.summary.endsWith(EXPORT_SUMMARY_SUFFIX))
})
