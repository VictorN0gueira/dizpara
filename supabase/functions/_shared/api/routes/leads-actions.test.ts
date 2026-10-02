// Testes das ações por lead: notas, score, tags e etapa do funil (mesma
// estratégia de leads.test.ts: banco falso + fetch interceptado).
//
// Rodar com: deno test --allow-env --allow-read _shared/api/routes/leads-actions.test.ts

import { assert, assertEquals, assertFalse, assertMatch } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { callsOn, hasFilter, TEST_ORG } from '../test-utils.ts'
import {
  argsOf,
  assertIsolated,
  exec,
  failure,
  ID_A,
  invalidFields,
  opsOf,
  row,
  success,
} from './leads-test-helpers.ts'

// ─── POST /leads/:id/notes ───────────────────────────────────────────────────

Deno.test('POST /leads/:id/notes: acrescenta via append_lead_note_atomic com data/hora e a org do TOKEN; audita', async () => {
  const o = await exec('POST', '/leads/:id/notes', {
    params: { id: ID_A },
    body: { text: 'Pediu proposta' },
    script: {
      tables: { leads: [{ data: { id: ID_A, name: 'Acme', notes: null } }, { data: row(ID_A, { notes: 'x' }) }] },
      rpc: { append_lead_note_atomic: { data: 'nota' } },
    },
  })
  assertEquals(success(o).status, 200)
  assertEquals(o.fake.rpcCalls.length, 1)
  const call = o.fake.rpcCalls[0]
  assertEquals(call.name, 'append_lead_note_atomic')
  assertEquals([call.args.p_lead_id, call.args.p_org_id], [ID_A, TEST_ORG])
  assertMatch(String(call.args.p_entry), /^\[\d{2}\/\d{2}\/\d{4},? \d{2}:\d{2}\] Pediu proposta$/)
  assertEquals(o.audits.map((a) => a.action), ['lead_note_added'])
  assertIsolated(o)
})

Deno.test('POST /leads/:id/notes: validação (texto vazio, longo, campo desconhecido), teto total, 404', async () => {
  for (const body of [{}, { text: '' }, { text: 'x'.repeat(2001) }, { text: 'ok', org_id: TEST_ORG }]) {
    const o = await exec('POST', '/leads/:id/notes', { params: { id: ID_A }, body })
    failure(o, 400, 'invalid_request')
    assertEquals(o.fake.calls.length + o.fake.rpcCalls.length, 0)
  }
  const full = await exec('POST', '/leads/:id/notes', {
    params: { id: ID_A }, body: { text: 'mais uma' },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', notes: 'n'.repeat(19_995) } }] } },
  })
  failure(full, 422, 'unprocessable')
  assertEquals(full.fake.rpcCalls.length, 0)

  failure(
    await exec('POST', '/leads/:id/notes', { params: { id: ID_A }, body: { text: 'oi' }, script: { tables: { leads: [{ data: null }] } } }),
    404,
    'not_found',
  )
  // RPC não achou o lead (sumiu na corrida): devolve NULL -> 404, sem auditoria.
  const gone = await exec('POST', '/leads/:id/notes', {
    params: { id: ID_A }, body: { text: 'oi' },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', notes: null } }] }, rpc: { append_lead_note_atomic: { data: null } } },
  })
  failure(gone, 404, 'not_found')
  assertEquals(gone.audits, [])
})

// ─── POST /leads/:id/score ───────────────────────────────────────────────────

Deno.test('POST /leads/:id/score: update_lead_score_atomic com a org do token; audita anterior e novo', async () => {
  const o = await exec('POST', '/leads/:id/score', {
    params: { id: ID_A },
    body: { operation: 'increment', delta: 10 },
    script: {
      tables: { leads: [{ data: { id: ID_A, name: 'Acme', lead_score: 50 } }, { data: row(ID_A, { lead_score: 60 }) }] },
    },
  })
  const res = success(o)
  assertEquals((res.data as { lead_score: number }).lead_score, 60)
  assertEquals(o.fake.rpcCalls, [{
    name: 'update_lead_score_atomic',
    args: { p_lead_id: ID_A, p_org_id: TEST_ORG, p_operation: 'increment', p_delta: 10 },
  }])
  assertEquals(o.audits[0].action, 'lead_score_changed')
  assertEquals(o.audits[0].metadata, { lead_id: ID_A, operation: 'increment', delta: 10, previous_score: 50, score: 60 })
  assertIsolated(o)
})

Deno.test('POST /leads/:id/score: operação/delta inválidos -> 400 sem RPC; lead de outra org -> 404 sem RPC', async () => {
  for (const body of [{}, { operation: 'multiply', delta: 1 }, { operation: 'set', delta: -5 }, { operation: 'set', delta: 101 }, { operation: 'set', delta: 2.5 }, { operation: 'set', delta: 5, lead_score: 9 }]) {
    const o = await exec('POST', '/leads/:id/score', { params: { id: ID_A }, body })
    failure(o, 400, 'invalid_request')
    assertEquals(o.fake.calls.length + o.fake.rpcCalls.length, 0)
  }
  const other = await exec('POST', '/leads/:id/score', {
    params: { id: ID_A }, body: { operation: 'set', delta: 90 }, script: { tables: { leads: [{ data: null }] } },
  })
  failure(other, 404, 'not_found')
  assertEquals(other.fake.rpcCalls.length, 0)
  assertIsolated(other)
})

// ─── tags ────────────────────────────────────────────────────────────────────

const tagRpc = (changed: boolean) => ({ data: { tags: [], changed } })
const tagLead = (tags: string[]) => ({ data: { id: ID_A, name: 'Acme', tags } })

Deno.test('POST /leads/:id/tags: adiciona só o que falta (case-insensitive), um RPC por tag, tag_added só para as realmente novas', async () => {
  const o = await exec('POST', '/leads/:id/tags', {
    params: { id: ID_A },
    body: { tag: 'novo', tags: ['VIP', 'extra'] },
    script: { tables: { leads: [tagLead(['vip']), { data: row(ID_A) }] }, rpc: { add_lead_tag_atomic: tagRpc(true) } },
  })
  assertEquals(success(o).status, 200)
  assertEquals(o.fake.rpcCalls.map((c) => [c.name, c.args.p_tag, c.args.p_org_id]), [
    ['add_lead_tag_atomic', 'novo', TEST_ORG],
    ['add_lead_tag_atomic', 'extra', TEST_ORG],
  ])
  assertEquals(o.events.map((e) => [e.event, e.added_tag]), [['tag_added', 'novo'], ['tag_added', 'extra']])
  assertEquals(o.audits[0].action, 'lead_tag_added')
  assertEquals(o.audits[0].metadata, { lead_id: ID_A, tags: ['novo', 'extra'] })
  assertIsolated(o)
})

Deno.test('POST /leads/:id/tags: tag que o RPC diz já existir (corrida) não gera evento nem auditoria', async () => {
  const o = await exec('POST', '/leads/:id/tags', {
    params: { id: ID_A }, body: { tag: 'x' },
    script: { tables: { leads: [tagLead([]), { data: row(ID_A) }] }, rpc: { add_lead_tag_atomic: tagRpc(false) } },
  })
  success(o)
  assertEquals([o.events, o.audits], [[], []])
})

Deno.test('POST /leads/:id/tags: validação, teto de 50 tags, 404', async () => {
  for (const body of [{}, { tag: '' }, { tag: 'a,b' }, { tags: [] }, { tags: 'x' }, { tag: 'a', org_id: TEST_ORG }, { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }]) {
    const o = await exec('POST', '/leads/:id/tags', { params: { id: ID_A }, body })
    failure(o, 400, 'invalid_request')
    assertEquals(o.fake.calls.length + o.fake.rpcCalls.length, 0)
  }
  const full = await exec('POST', '/leads/:id/tags', {
    params: { id: ID_A }, body: { tag: 'nova' },
    script: { tables: { leads: [tagLead(Array.from({ length: 50 }, (_, i) => `t${i}`))] } },
  })
  failure(full, 422, 'unprocessable')
  assertEquals(full.fake.rpcCalls.length, 0)
  failure(
    await exec('POST', '/leads/:id/tags', { params: { id: ID_A }, body: { tag: 'a' }, script: { tables: { leads: [{ data: null }] } } }),
    404,
    'not_found',
  )
})

Deno.test('PUT /leads/:id/tags: substitui o conjunto -- remove o que sobrou, adiciona o novo (diferença exata), evento só p/ novas', async () => {
  const o = await exec('PUT', '/leads/:id/tags', {
    params: { id: ID_A },
    body: { tags: ['b', 'c', 'C', 'VIP'] },
    script: {
      tables: { leads: [tagLead(['a', 'b', 'vip']), { data: row(ID_A) }] },
      rpc: { add_lead_tag_atomic: tagRpc(true), remove_lead_tag_atomic: tagRpc(true) },
    },
  })
  success(o)
  assertEquals(o.fake.rpcCalls.map((c) => [c.name, c.args.p_tag]), [
    ['remove_lead_tag_atomic', 'a'],
    ['remove_lead_tag_atomic', 'vip'],
    ['add_lead_tag_atomic', 'c'],
    ['add_lead_tag_atomic', 'VIP'],
  ])
  assert(o.fake.rpcCalls.every((c) => c.args.p_org_id === TEST_ORG && c.args.p_lead_id === ID_A))
  assertEquals(o.events.map((e) => e.added_tag), ['c', 'VIP'])
  assertEquals(o.audits[0].action, 'lead_tags_replaced')
  assertEquals(o.audits[0].metadata, { lead_id: ID_A, added: ['c', 'VIP'], removed: ['a', 'vip'] })
  assertIsolated(o)
})

Deno.test('PUT /leads/:id/tags: lista vazia limpa as tags; conjunto igual não escreve, não audita e não dispara evento', async () => {
  const clear = await exec('PUT', '/leads/:id/tags', {
    params: { id: ID_A }, body: { tags: [] },
    script: { tables: { leads: [tagLead(['a', 'b']), { data: row(ID_A) }] }, rpc: { remove_lead_tag_atomic: tagRpc(true) } },
  })
  success(clear)
  assertEquals(clear.fake.rpcCalls.map((c) => c.args.p_tag), ['a', 'b'])
  assertEquals(clear.events, [])

  const same = await exec('PUT', '/leads/:id/tags', {
    params: { id: ID_A }, body: { tags: ['b', 'a'] },
    script: { tables: { leads: [tagLead(['a', 'b']), { data: row(ID_A) }] } },
  })
  success(same)
  assertEquals([same.fake.rpcCalls, same.events, same.audits], [[], [], []])
})

Deno.test('PUT /leads/:id/tags: validação (tags obrigatório, tipo, vírgula, teto) e 404', async () => {
  for (const body of [{}, { tags: 'vip' }, { tags: ['a,b'] }, { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, { tags: [], org_id: TEST_ORG }]) {
    const o = await exec('PUT', '/leads/:id/tags', { params: { id: ID_A }, body })
    failure(o, 400, 'invalid_request')
    assertEquals(o.fake.calls.length + o.fake.rpcCalls.length, 0)
  }
  failure(
    await exec('PUT', '/leads/:id/tags', { params: { id: ID_A }, body: { tags: [] }, script: { tables: { leads: [{ data: null }] } } }),
    404,
    'not_found',
  )
})

Deno.test('DELETE /leads/:id/tags/:tag: remove com a grafia armazenada (tolera maiúsculas); tag ausente -> 404', async () => {
  const o = await exec('DELETE', '/leads/:id/tags/:tag', {
    params: { id: ID_A, tag: 'vip' },
    script: { tables: { leads: [tagLead(['VIP', 'b']), { data: row(ID_A) }] }, rpc: { remove_lead_tag_atomic: tagRpc(true) } },
  })
  success(o)
  assertEquals(o.fake.rpcCalls.map((c) => [c.name, c.args.p_tag, c.args.p_org_id]), [['remove_lead_tag_atomic', 'VIP', TEST_ORG]])
  assertEquals(o.audits.map((a) => a.action), ['lead_tag_removed'])
  assertEquals(o.events, []) // remover tag não é evento de automação
  assertIsolated(o)

  const absent = await exec('DELETE', '/leads/:id/tags/:tag', {
    params: { id: ID_A, tag: 'inexistente' }, script: { tables: { leads: [tagLead(['b'])] } },
  })
  failure(absent, 404, 'not_found')
  assertEquals(absent.fake.rpcCalls.length, 0)

  const raced = await exec('DELETE', '/leads/:id/tags/:tag', {
    params: { id: ID_A, tag: 'b' }, script: { tables: { leads: [tagLead(['b'])] }, rpc: { remove_lead_tag_atomic: tagRpc(false) } },
  })
  failure(raced, 404, 'not_found')
  assertEquals(raced.audits, [])

  failure(await exec('DELETE', '/leads/:id/tags/:tag', { params: { id: ID_A, tag: 'x'.repeat(51) } }), 400, 'invalid_request')
  failure(
    await exec('DELETE', '/leads/:id/tags/:tag', { params: { id: ID_A, tag: 'b' }, script: { tables: { leads: [{ data: null }] } } }),
    404,
    'not_found',
  )
})

// ─── PUT /leads/:id/stage ────────────────────────────────────────────────────

Deno.test('PUT /leads/:id/stage: move com compare-and-swap (como o Kanban), dispara lead_status_changed e audita', async () => {
  const o = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A },
    body: { status: 'em_contato' },
    script: {
      tables: {
        leads: [{ data: { id: ID_A, name: 'Acme', status: 'novo' } }, { data: [{ id: ID_A }] }, { data: row(ID_A, { status: 'em_contato' }) }],
      },
    },
  })
  const res = success(o)
  assertEquals((res.data as { status: string }).status, 'em_contato')
  const update = callsOn(o.fake, 'leads').find((c) => opsOf(c, 'update').length > 0)!
  assertEquals(argsOf(update, 'update'), [[{ status: 'em_contato' }]])
  assert(hasFilter(update, 'eq', 'org_id', TEST_ORG) && hasFilter(update, 'eq', 'status', 'novo'))
  assertEquals(o.events, [{ event: 'lead_status_changed', org_id: TEST_ORG, lead_id: ID_A, old_status: 'novo', new_status: 'em_contato' }])
  assertEquals(o.audits.map((a) => a.action), ['lead_stage_changed'])
  assertEquals(o.audits[0].metadata, { lead_id: ID_A, from: 'novo', to: 'em_contato' })
  assertIsolated(o)
})

Deno.test('PUT /leads/:id/stage: já está na etapa -> 200 sem UPDATE, sem evento, sem auditoria', async () => {
  const o = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A }, body: { status: 'novo' },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', status: 'novo' } }, { data: row(ID_A) }] } },
  })
  assertEquals(success(o).status, 200)
  assertFalse(callsOn(o.fake, 'leads').some((c) => opsOf(c, 'update').length > 0))
  assertEquals([o.events, o.audits], [[], []])
})

Deno.test('PUT /leads/:id/stage: etapa customizada valida na org; inexistente -> 400; movido por outro (CAS vazio) -> 409', async () => {
  const custom = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A }, body: { status: 'negociacao' },
    script: {
      tables: {
        pipeline_stages: [{ data: { status: 'negociacao' } }],
        leads: [{ data: { id: ID_A, name: 'A', status: 'novo' } }, { data: [{ id: ID_A }] }, { data: row(ID_A, { status: 'negociacao' }) }],
      },
    },
  })
  success(custom)
  assert(hasFilter(callsOn(custom.fake, 'pipeline_stages')[0], 'eq', 'org_id', TEST_ORG))

  const unknown = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A }, body: { status: 'fantasma' },
    script: { tables: { pipeline_stages: [{ data: null }], leads: [{ data: { id: ID_A, name: 'A', status: 'novo' } }] } },
  })
  assertEquals(invalidFields(unknown), ['status'])
  assertFalse(callsOn(unknown.fake, 'leads').some((c) => opsOf(c, 'update').length > 0))

  const raced = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A }, body: { status: 'qualificado' },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', status: 'novo' } }, { data: [] }] } },
  })
  failure(raced, 409, 'conflict')
  assertEquals([raced.events, raced.audits], [[], []])
})

Deno.test('PUT /leads/:id/stage: validação (status obrigatório/formato/campo extra) e lead de outra org -> 404', async () => {
  for (const body of [{}, { status: 'Em Contato' }, { status: 'novo', org_id: TEST_ORG }]) {
    const o = await exec('PUT', '/leads/:id/stage', { params: { id: ID_A }, body })
    failure(o, 400, 'invalid_request')
    assertEquals(o.fake.calls.length, 0)
  }
  const other = await exec('PUT', '/leads/:id/stage', {
    params: { id: ID_A }, body: { status: 'novo' }, script: { tables: { leads: [{ data: null }] } },
  })
  failure(other, 404, 'not_found')
  assertIsolated(other)
})

// ─── isolação geral ──────────────────────────────────────────────────────────

Deno.test('isolação: nenhuma rota de escrita aceita org_id/created_by do cliente (whitelist em todas)', async () => {
  const bodies: Array<[string, string, string]> = [
    ['POST', '/leads', 'org_id'],
    ['PATCH', '/leads/:id', 'created_by'],
    ['POST', '/leads/:id/notes', 'org_id'],
    ['POST', '/leads/:id/score', 'org_id'],
    ['POST', '/leads/:id/tags', 'org_id'],
    ['PUT', '/leads/:id/tags', 'org_id'],
    ['PUT', '/leads/:id/stage', 'org_id'],
  ]
  for (const [method, path, field] of bodies) {
    const o = await exec(method, path, { params: { id: ID_A }, body: { name: 'x', text: 'x', operation: 'set', delta: 1, tag: 'x', tags: [], status: 'novo', [field]: 'x' } })
    assert(invalidFields(o).includes(field) || o.error?.status === 400, `${method} ${path}`)
  }
})
