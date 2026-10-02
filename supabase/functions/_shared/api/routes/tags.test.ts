// Testes das rotas de tags da API pública.

import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { MAX_TAGS_PER_ORG, tagRoutes } from './tags.ts'
import { ApiError } from '../types.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  hasFilter,
  insertsCarryOrg,
  makeFakeSb,
  makeTestContext,
  type ScriptedResponse,
  TEST_ORG,
} from '../test-utils.ts'

const TAG_ID = '44444444-4444-4444-8444-444444444444'
const OTHER_TAG_ID = '55555555-5555-4555-8555-555555555555'

function findRoute(method: string, path: string) {
  const route = tagRoutes.find((r) => r.method === method && r.path === path)
  if (!route) throw new Error(`rota ${method} ${path} não encontrada`)
  return route
}

const listRow = (name: string, count: number, id: string | null = null) => ({
  id,
  name,
  lead_count: count,
  created_at: id ? '2026-10-01T12:00:00.000Z' : null,
})

async function statusOf(promise: Promise<unknown>): Promise<number> {
  const err = await assertRejects(() => promise, ApiError)
  return (err as ApiError).status
}

// ─── declaração ──────────────────────────────────────────────────────────────

Deno.test('tags: escopos, classes de rate limit e idempotência declarados', () => {
  assertEquals(tagRoutes.length, 3)
  const summary = tagRoutes.map((r) => `${r.method} ${r.path} ${r.scope} ${r.rateClass} ${r.idempotency}`)
  assertEquals(summary, [
    'GET /tags tags:read read none',
    'POST /tags tags:write write optional',
    'DELETE /tags/:id tags:write write none',
  ])
})

// ─── GET /tags ───────────────────────────────────────────────────────────────

Deno.test('GET /tags: devolve união registry+leads com lead_count numérico e usa a org do token', async () => {
  const fake = makeFakeSb({
    rpc: {
      api_list_tags: {
        data: [listRow('vip', 12), listRow('parceiro', 0, TAG_ID), { id: null, name: 'quente', lead_count: '3', created_at: null }],
      },
    },
  })
  const { ctx } = makeTestContext({ fake, path: '/tags' })

  const res = await findRoute('GET', '/tags').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals(res.data, [
    { id: null, name: 'vip', lead_count: 12, created_at: null },
    { id: TAG_ID, name: 'parceiro', lead_count: 0, created_at: '2026-10-01T12:00:00.000Z' },
    { id: null, name: 'quente', lead_count: 3, created_at: null },
  ])
  assertEquals(res.meta?.truncated, false)
  assertEquals(fake.rpcCalls.length, 1)
  assertEquals(fake.rpcCalls[0].name, 'api_list_tags')
  assertEquals(fake.rpcCalls[0].args.p_org_id, TEST_ORG)
  assertEquals(fake.calls.length, 0) // nenhuma consulta direta a tabela: tudo pela RPC com org explícita
})

Deno.test('GET /tags: acima do teto corta e marca meta.truncated', async () => {
  const many = Array.from({ length: MAX_TAGS_PER_ORG + 1 }, (_, i) => listRow(`tag-${i}`, 1))
  const fake = makeFakeSb({ rpc: { api_list_tags: { data: many } } })
  const { ctx } = makeTestContext({ fake })

  const res = await findRoute('GET', '/tags').handler(ctx)

  assertEquals((res.data as unknown[]).length, MAX_TAGS_PER_ORG)
  assertEquals(res.meta?.truncated, true)
})

Deno.test('GET /tags: erro da RPC vira ApiError sem vazar detalhe interno', async () => {
  const fake = makeFakeSb({ rpc: { api_list_tags: { error: { code: 'XX000', message: 'relation "leads" boom' } } } })
  const { ctx } = makeTestContext({ fake })

  const err = await assertRejects(() => findRoute('GET', '/tags').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 500)
  assertEquals((err as ApiError).message.includes('leads'), false)
})

// ─── POST /tags ──────────────────────────────────────────────────────────────

function postFake(insertResponse: ScriptedResponse, existing: unknown[] = []) {
  return makeFakeSb({
    rpc: { api_list_tags: { data: existing } },
    tables: { tags: [insertResponse] },
  })
}

Deno.test('POST /tags: cria no registry com a org do token, audita e responde 201', async () => {
  const fake = postFake({ data: { id: TAG_ID, name: 'vip', created_at: '2026-10-02T10:00:00.000Z' } })
  const { ctx, audits } = makeTestContext({ fake, method: 'POST', path: '/tags', body: { name: '  vip  ' } })

  const res = await findRoute('POST', '/tags').handler(ctx)

  assertEquals(res.status, 201)
  assertEquals(res.data, { id: TAG_ID, name: 'vip', lead_count: 0, created_at: '2026-10-02T10:00:00.000Z' })
  const [insertCall] = callsOn(fake, 'tags')
  assertEquals(insertCall.ops.find((o) => o.op === 'insert')?.args[0], { org_id: TEST_ORG, name: 'vip' })
  assert(insertsCarryOrg(fake, TEST_ORG))
  assertEquals(audits, [{ action: 'tag_created', entityName: 'vip', metadata: { tag_id: TAG_ID } }])
})

Deno.test('POST /tags: valida o corpo (400) -- vazio, grande demais, tipo errado, campo desconhecido, sem name', async () => {
  const bodies: Array<Record<string, unknown>> = [
    { name: '   ' },
    { name: 'x'.repeat(51) },
    { name: 123 },
    { name: 'ok', org_id: TEST_ORG },
    { nome: 'vip' },
    {},
  ]
  for (const body of bodies) {
    const fake = postFake({ data: { id: TAG_ID, name: 'x', created_at: 'x' } })
    const { ctx, audits } = makeTestContext({ fake, method: 'POST', body })
    assertEquals(await statusOf(findRoute('POST', '/tags').handler(ctx)), 400, JSON.stringify(body))
    assertEquals(fake.calls.length, 0, 'não pode tocar o banco com corpo inválido')
    assertEquals(audits.length, 0)
  }
})

Deno.test('POST /tags: aceita exatamente 50 caracteres', async () => {
  const name = 'a'.repeat(50)
  const fake = postFake({ data: { id: TAG_ID, name, created_at: '2026-10-02T10:00:00.000Z' } })
  const { ctx } = makeTestContext({ fake, method: 'POST', body: { name } })

  const res = await findRoute('POST', '/tags').handler(ctx)
  assertEquals(res.status, 201)
})

Deno.test('POST /tags: duplicata case-insensitive contra tag que só existe em leads -> 409 sem inserir', async () => {
  const fake = postFake({ data: { id: TAG_ID, name: 'VIP', created_at: 'x' } }, [listRow('Vip', 4)])
  const { ctx, audits } = makeTestContext({ fake, method: 'POST', body: { name: 'VIP' } })

  assertEquals(await statusOf(findRoute('POST', '/tags').handler(ctx)), 409)
  assertEquals(callsOn(fake, 'tags').length, 0)
  assertEquals(audits.length, 0)
})

Deno.test('POST /tags: corrida (23505 do índice único) -> 409 com mensagem amigável', async () => {
  const fake = postFake({ error: { code: '23505', message: 'duplicate key value violates unique constraint "tags_org_name_uq"' } })
  const { ctx, audits } = makeTestContext({ fake, method: 'POST', body: { name: 'novo' } })

  const err = await assertRejects(() => findRoute('POST', '/tags').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 409)
  assertEquals((err as ApiError).message, 'Essa tag já existe.')
  assertEquals(audits.length, 0)
})

Deno.test('POST /tags: trava anti-abuso do nº de tags por organização -> 422', async () => {
  const existing = Array.from({ length: MAX_TAGS_PER_ORG }, (_, i) => listRow(`tag-${i}`, 1))
  const fake = postFake({ data: { id: TAG_ID, name: 'nova', created_at: 'x' } }, existing)
  const { ctx } = makeTestContext({ fake, method: 'POST', body: { name: 'nova' } })

  assertEquals(await statusOf(findRoute('POST', '/tags').handler(ctx)), 422)
  assertEquals(callsOn(fake, 'tags').length, 0)
})

Deno.test('POST /tags: a listagem de duplicatas usa a org do token', async () => {
  const fake = postFake({ data: { id: TAG_ID, name: 'vip', created_at: 'x' } })
  const { ctx } = makeTestContext({ fake, method: 'POST', body: { name: 'vip' } })
  await findRoute('POST', '/tags').handler(ctx)

  assertEquals(fake.rpcCalls[0].args.p_org_id, TEST_ORG)
})

// ─── DELETE /tags/:id ────────────────────────────────────────────────────────

Deno.test('DELETE /tags/:id (UUID do registry): resolve o nome na org, remove via RPC e audita', async () => {
  const fake = makeFakeSb({
    tables: { tags: [{ data: { id: TAG_ID, name: 'vip' } }] },
    rpc: { api_delete_tag: { data: { leads_updated: 7, registry_removed: 1 } } },
  })
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', params: { id: TAG_ID } })

  const res = await findRoute('DELETE', '/tags/:id').handler(ctx)

  assertEquals(res.status, 200)
  assertEquals(res.data, { id: TAG_ID, deleted: true, name: 'vip', leads_updated: 7 })
  const [lookup] = callsOn(fake, 'tags')
  assert(hasFilter(lookup, 'eq', 'id', TAG_ID))
  assert(hasFilter(lookup, 'eq', 'org_id', TEST_ORG))
  assertEquals(fake.rpcCalls, [{ name: 'api_delete_tag', args: { p_org_id: TEST_ORG, p_tag: 'vip' } }])
  assertEquals(audits, [{ action: 'tag_deleted', entityName: 'vip', metadata: { leads_updated: 7 } }])
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('DELETE /tags/:id (UUID de outra org ou inexistente): 404 e a RPC nem é chamada', async () => {
  const fake = makeFakeSb({ tables: { tags: [{ data: null }] } })
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', params: { id: OTHER_TAG_ID } })

  assertEquals(await statusOf(findRoute('DELETE', '/tags/:id').handler(ctx)), 404)
  assertEquals(fake.rpcCalls.length, 0)
  assertEquals(audits.length, 0)
  assert(hasFilter(callsOn(fake, 'tags')[0], 'eq', 'org_id', TEST_ORG))
})

Deno.test('DELETE /tags/:id (nome da tag): vai direto pra RPC com a org do token, sem consulta ao registry', async () => {
  const fake = makeFakeSb({ rpc: { api_delete_tag: { data: { leads_updated: 3, registry_removed: 0 } } } })
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', params: { id: ' hot lead ' } })

  const res = await findRoute('DELETE', '/tags/:id').handler(ctx)

  assertEquals(res.data, { id: 'hot lead', deleted: true, name: 'hot lead', leads_updated: 3 })
  assertEquals(fake.calls.length, 0)
  assertEquals(fake.rpcCalls, [{ name: 'api_delete_tag', args: { p_org_id: TEST_ORG, p_tag: 'hot lead' } }])
  assertEquals(audits[0].action, 'tag_deleted')
})

Deno.test('DELETE /tags/:id: tag inexistente (RPC "não encontrada") -> 404 e sem auditoria', async () => {
  const fake = makeFakeSb({ rpc: { api_delete_tag: { error: { code: 'P0001', message: 'Tag não encontrada' } } } })
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', params: { id: 'fantasma' } })

  assertEquals(await statusOf(findRoute('DELETE', '/tags/:id').handler(ctx)), 404)
  assertEquals(audits.length, 0)
})

Deno.test('DELETE /tags/:id: nome só com espaços -> 400 sem chamar a RPC', async () => {
  const fake = makeFakeSb()
  const { ctx } = makeTestContext({ fake, method: 'DELETE', params: { id: '   ' } })

  assertEquals(await statusOf(findRoute('DELETE', '/tags/:id').handler(ctx)), 400)
  assertEquals(fake.rpcCalls.length, 0)
})

Deno.test('DELETE /tags/:id: erro inesperado da RPC não vaza detalhe interno', async () => {
  const fake = makeFakeSb({ rpc: { api_delete_tag: { error: { code: 'XX000', message: 'deadlock em public.leads' } } } })
  const { ctx, audits } = makeTestContext({ fake, method: 'DELETE', params: { id: 'vip' } })

  const err = await assertRejects(() => findRoute('DELETE', '/tags/:id').handler(ctx), ApiError)
  assertEquals((err as ApiError).status, 500)
  assertEquals((err as ApiError).message.includes('leads'), false)
  assertEquals(audits.length, 0)
})
