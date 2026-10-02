// Invariantes do CONJUNTO de rotas (os módulos foram escritos separadamente; é
// aqui que se garante que, juntos, não se contradizem).

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { allRoutes } from './index.ts'
import { compileRoutes, matchRoute } from '../router.ts'
import { API_SCOPES } from '../types.ts'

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
