// Testes das rotas de leads (CRUD): listar, ler, criar, alterar, excluir. O
// banco é um cliente falso que grava cada cadeia de chamadas (test-utils.ts).
// O que se prova aqui:
//   (a) caminho feliz de cada rota e o formato do que é gravado;
//   (b) validação -> 400, incluindo campo desconhecido (whitelist) e nenhum acesso ao banco;
//   (c) lead de outra org / inexistente -> 404 (o banco falso devolve null, como o
//       PostgREST faz quando o filtro org_id não casa);
//   (d) ISOLAÇÃO: toda consulta filtra org_id e todo INSERT carrega org_id;
//   (e) cota/limite: INSERT sem linha (trigger devolve NULL) e HINT plan_limit_exceeded -> 402;
//   (f) auditoria e eventos de automação.
// As ações por lead (notas, score, tags, etapa) ficam em leads-actions.test.ts.
//
// Rodar com: deno test --allow-env --allow-read _shared/api/routes/leads.test.ts

import { assert, assertEquals, assertFalse, assertMatch } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { decodeCursor, encodeCursor, keysetOrFilter } from '../http.ts'
import { compileRoutes, matchRoute } from '../router.ts'
import { API_SCOPES } from '../types.ts'
import { callsOn, type FakeSb, hasFilter, TEST_ORG, TEST_USER } from '../test-utils.ts'
import { leadCaptureRoutes } from './lead-capture.ts'
import { leadRoutes } from './leads.ts'
import { leadActionRoutes } from './leads-actions.ts'
import {
  argsOf,
  assertIsolated,
  exec,
  eventNames,
  failure,
  ID_A,
  ID_B,
  ID_C,
  invalidFields,
  NIL_UUID,
  opsOf,
  type Outcome,
  OTHER_USER,
  row,
  success,
} from './leads-test-helpers.ts'

// ─── declaração das rotas ────────────────────────────────────────────────────

Deno.test('rotas: método, caminho, escopo, classe e idempotência exatamente como especificado', () => {
  const table = leadRoutes.map((r) => `${r.method} ${r.path} | ${r.scope} | ${r.rateClass} | ${r.idempotency}`).sort()
  assertEquals(table, [
    'DELETE /leads/:id | leads:delete | write | none',
    'DELETE /leads/:id/tags/:tag | leads:write | write | none',
    'GET /leads | leads:read | read | none',
    'GET /leads/:id | leads:read | read | none',
    'PATCH /leads/:id | leads:write | write | none',
    'POST /leads | leads:write | write | optional',
    'POST /leads/:id/notes | leads:write | write | optional',
    'POST /leads/:id/score | leads:write | write | optional',
    'POST /leads/:id/tags | leads:write | write | none',
    'PUT /leads/:id/stage | pipeline:write | write | none',
    'PUT /leads/:id/tags | leads:write | write | none',
  ].sort())
  for (const r of leadRoutes) assert(r.scope && (API_SCOPES as readonly string[]).includes(r.scope))
})

Deno.test('rotas: compilam junto com POST /leads/search sem conflito e casam o método certo', () => {
  const compiled = compileRoutes([...leadRoutes, ...leadCaptureRoutes])
  const search = matchRoute(compiled, 'POST', '/v1/leads/search')
  assertEquals(search.kind === 'match' && search.route.def.path, '/leads/search')
  const stage = matchRoute(compiled, 'PUT', '/v1/leads/abc/stage')
  assertEquals(stage.kind === 'match' && stage.route.def.scope, 'pipeline:write')
  assertEquals(matchRoute(compiled, 'POST', '/v1/leads/abc').kind, 'method_not_allowed')
  assertEquals(leadActionRoutes.length, 6)
})

Deno.test('rotas: cada defineRoute declara method/path/scope/rateClass/idempotency/summary, um por linha (gerador de docs)', async () => {
  for (const file of ['leads.ts', 'leads-actions.ts']) {
    const text = await Deno.readTextFile(new URL(`./${file}`, import.meta.url))
    const blocks = text.split('defineRoute({').slice(1)
    for (const block of blocks) {
      const head = block.split('handler:')[0]
      for (const key of ['method', 'path', 'scope', 'rateClass', 'idempotency', 'summary']) {
        assertMatch(head, new RegExp(`^\\s+${key}: .+,$`, 'm'), `${file}: falta ${key} em linha própria`)
      }
    }
  }
})

// ─── GET /leads ──────────────────────────────────────────────────────────────

Deno.test('GET /leads: lista a página, sobrepõe o favorito do dono do token e nunca devolve lead apagado por LGPD', async () => {
  const o = await exec('GET', '/leads', {
    script: {
      tables: {
        leads: [{ data: [row(ID_A), row(ID_B)] }],
        lead_favorites: [{ data: [{ lead_id: ID_A }] }],
      },
    },
  })
  const res = success(o)
  assertEquals(res.status, 200)
  const items = res.data as Array<{ id: string; is_favorite: boolean }>
  assertEquals(items.map((i) => [i.id, i.is_favorite]), [[ID_A, true], [ID_B, false]])
  assertEquals(res.meta?.has_more, false)
  assertEquals(res.meta?.next_cursor, null)

  const [list] = callsOn(o.fake, 'leads')
  assert(hasFilter(list, 'eq', 'org_id', TEST_ORG))
  assert(hasFilter(list, 'is', 'lgpd_erased_at', null))
  assert(argsOf(list, 'or').some(([f]) => f === 'radar_status.is.null,radar_status.eq.aceito'))
  assertEquals(argsOf(list, 'limit'), [[51]])
  assertEquals(o.audits, []) // leitura não audita
  assertIsolated(o)
})

Deno.test('GET /leads: dono do token SEM can_export_leads -> 403 forbidden e NENHUMA consulta (a API não é mais larga que a tela)', async () => {
  const o = await exec('GET', '/leads', { canExportLeads: false })
  const error = failure(o, 403, 'forbidden')
  assertEquals((error.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(o.fake.calls.length, 0)
})

Deno.test('GET /leads/:id: consulta de UM lead segue liberada mesmo sem can_export_leads (não é exportação em massa)', async () => {
  const o = await exec('GET', '/leads/:id', {
    params: { id: ID_A },
    canExportLeads: false,
    script: { tables: { leads: [{ data: row(ID_A) }], lead_favorites: [{ data: [] }] } },
  })
  assertEquals((success(o).data as { id: string }).id, ID_A)
})

Deno.test('GET /leads: paginação por cursor -- devolve `limit` itens + next_cursor e aplica o filtro keyset', async () => {
  const rows = [
    row(ID_A, { created_at: '2026-10-03T10:00:00.000000+00:00' }),
    row(ID_B, { created_at: '2026-10-02T10:00:00.000000+00:00' }),
    row(ID_C, { created_at: '2026-10-01T10:00:00.000000+00:00' }),
  ]
  const first = await exec('GET', '/leads', { query: 'limit=2', script: { tables: { leads: [{ data: rows }] } } })
  const res = success(first)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  assertEquals(argsOf(callsOn(first.fake, 'leads')[0], 'limit'), [[3]])
  const cursor = decodeCursor(res.meta?.next_cursor as string)
  assertEquals(cursor.id, ID_B)

  const next = await exec('GET', '/leads', {
    query: `limit=2&cursor=${encodeURIComponent(encodeCursor(cursor.createdAt, cursor.id))}`,
    script: { tables: { leads: [{ data: [rows[2]] }] } },
  })
  assertEquals(success(next).meta?.has_more, false)
  assert(argsOf(callsOn(next.fake, 'leads')[0], 'or').some(([f]) => f === keysetOrFilter(cursor)))
})

Deno.test('GET /leads: filtros viram filtros de coluna (sem texto livre cru)', async () => {
  const o = await exec('GET', '/leads', {
    query: `status=qualificado&tag=${encodeURIComponent('cliente vip')}&source=api&assigned_to=${ID_B}` +
      '&whatsapp_valid=true&created_after=2026-01-01T00:00:00Z&created_before=2026-02-01T00:00:00Z',
  })
  success(o)
  const [list] = callsOn(o.fake, 'leads')
  assert(hasFilter(list, 'eq', 'status', 'qualificado'))
  assert(hasFilter(list, 'eq', 'source', 'api'))
  assert(hasFilter(list, 'eq', 'assigned_to', ID_B))
  assert(hasFilter(list, 'eq', 'whatsapp_valid', true))
  assert(hasFilter(list, 'gte', 'created_at', '2026-01-01T00:00:00.000Z'))
  assert(hasFilter(list, 'lt', 'created_at', '2026-02-01T00:00:00.000Z'))
  // Tag com espaço: literal de array entre aspas (o .contains() não aspearia).
  assertEquals(argsOf(list, 'filter'), [['tags', 'cs', '{"cliente vip"}']])
  assertIsolated(o)
})

Deno.test('GET /leads?q=: busca em nome/e-mail/telefone sem deixar o termo injetar condição no .or()', async () => {
  const o = await exec('GET', '/leads', { query: `q=${encodeURIComponent('x),org_id.neq.zzz,(y')}` })
  success(o)
  const searches = argsOf(callsOn(o.fake, 'leads')[0], 'or').map(([f]) => String(f)).filter((f) => f.startsWith('name.ilike'))
  assertEquals(searches.length, 1)
  assertEquals(searches[0].split(',').length, 3)
  assertFalse(/[()*]/.test(searches[0]))

  const digits = await exec('GET', '/leads', { query: `q=${encodeURIComponent('(11) 99999')}` })
  success(digits)
  assert(argsOf(callsOn(digits.fake, 'leads')[0], 'or').some(([f]) => String(f).includes('phone_digits.ilike."%1199999%"')))
})

Deno.test('GET /leads: parâmetro inválido ou desconhecido é 400 e não toca o banco', async () => {
  const cases: Array<[string, string]> = [
    ['status=Em Contato', 'status'],
    ['assigned_to=nao-uuid', 'assigned_to'],
    ['is_favorite=talvez', 'is_favorite'],
    ['whatsapp_valid=1', 'whatsapp_valid'],
    ['created_after=ontem', 'created_after'],
    ['org_id=' + TEST_ORG, 'org_id'],
    ['q=', 'q'],
    ['q=' + encodeURIComponent(',()*"'), 'q'],
  ]
  for (const [query, field] of cases) {
    const o = await exec('GET', '/leads', { query })
    assert(invalidFields(o).includes(field), `${query} deveria rejeitar ${field}`)
    assert(callsOn(o.fake, 'leads').every((c) => !c.ops.some((x) => x.op === 'limit')) || o.fake.calls.length === 0 || field === 'q')
  }
  for (const query of ['limit=0', 'limit=abc', 'cursor=lixo']) {
    failure(await exec('GET', '/leads', { query }), 400, 'invalid_request')
  }
})

Deno.test('GET /leads?is_favorite: usa os favoritos do dono do token (true = IN, false = NOT IN) e respeita o teto', async () => {
  const yes = await exec('GET', '/leads', {
    query: 'is_favorite=true',
    script: { tables: { lead_favorites: [{ data: [{ lead_id: ID_B }] }, { data: [{ lead_id: ID_B }] }], leads: [{ data: [row(ID_B)] }] } },
  })
  const yesItems = success(yes).data as Array<{ is_favorite: boolean }>
  assertEquals(yesItems[0].is_favorite, true)
  assertEquals(argsOf(callsOn(yes.fake, 'leads')[0], 'in'), [['id', [ID_B]]])

  const no = await exec('GET', '/leads', {
    query: 'is_favorite=false',
    script: { tables: { lead_favorites: [{ data: [{ lead_id: ID_B }] }] } },
  })
  success(no)
  assertEquals(argsOf(callsOn(no.fake, 'leads')[0], 'not'), [['id', 'in', `(${ID_B})`]])

  const none = await exec('GET', '/leads', { query: 'is_favorite=true', script: { tables: { lead_favorites: [{ data: [] }] } } })
  success(none)
  assertEquals(argsOf(callsOn(none.fake, 'leads')[0], 'in'), [['id', [NIL_UUID]]])

  const tooMany = Array.from({ length: 151 }, (_, i) => ({ lead_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }))
  failure(
    await exec('GET', '/leads', { query: 'is_favorite=true', script: { tables: { lead_favorites: [{ data: tooMany }] } } }),
    422,
    'unprocessable',
  )
  assertIsolated(yes)
})

// ─── GET /leads/:id ──────────────────────────────────────────────────────────

Deno.test('GET /leads/:id: devolve o lead da org com o favorito do dono; filtra org_id e LGPD', async () => {
  const o = await exec('GET', '/leads/:id', {
    params: { id: ID_A },
    script: { tables: { leads: [{ data: row(ID_A) }], lead_favorites: [{ data: [{ lead_id: ID_A }] }] } },
  })
  const lead = success(o).data as { id: string; is_favorite: boolean }
  assertEquals([lead.id, lead.is_favorite], [ID_A, true])
  const [call] = callsOn(o.fake, 'leads')
  assert(hasFilter(call, 'eq', 'id', ID_A) && hasFilter(call, 'eq', 'org_id', TEST_ORG) && hasFilter(call, 'is', 'lgpd_erased_at', null))
  assertIsolated(o)
})

Deno.test('GET /leads/:id: outra org / inexistente / anonimizado -> 404; id malformado -> 400', async () => {
  const missing = await exec('GET', '/leads/:id', { params: { id: ID_A }, script: { tables: { leads: [{ data: null }] } } })
  failure(missing, 404, 'not_found')
  assertIsolated(missing)
  failure(await exec('GET', '/leads/:id', { params: { id: 'nao-uuid' } }), 400, 'invalid_request')
})

// ─── POST /leads ─────────────────────────────────────────────────────────────

const NEW_LEAD = {
  name: 'Acme Ltda',
  phone: '(11) 99999-9999',
  city: 'São Paulo',
  state: 'sp',
  cnpj: '12345678000190',
  tags: ['vip', 'VIP', 'b'],
}

const insertedRow = (o: Outcome) => argsOf(callsOn(o.fake, 'leads').find((c) => opsOf(c, 'insert').length > 0)!, 'insert')[0][0] as Record<string, unknown>

Deno.test('POST /leads: cria com source=api, created_by e org_id do TOKEN; 201 com o lead lido DEPOIS (score do trigger)', async () => {
  const o = await exec('POST', '/leads', {
    body: NEW_LEAD,
    script: {
      tables: {
        leads: [{ data: [] }, { data: [{ id: ID_A }] }, { data: row(ID_A, { lead_score: 63 }) }],
      },
    },
  })
  const res = success(o)
  assertEquals(res.status, 201)
  assertEquals((res.data as { lead_score: number }).lead_score, 63)

  const inserted = insertedRow(o)
  assertEquals(inserted, {
    name: 'Acme Ltda',
    phone: '(11) 99999-9999',
    city: 'São Paulo',
    state: 'SP',
    cnpj: '12.345.678/0001-90',
    org_id: TEST_ORG,
    created_by: TEST_USER,
    source: 'api',
    source_id: null,
    status: 'novo',
    tags: ['vip', 'b'],
    custom_fields: {},
  })
  assertFalse('lead_score' in inserted)

  assertEquals(o.events, [{ event: 'lead_created', org_id: TEST_ORG, lead_id: ID_A, source: 'api' }])
  assertEquals(o.audits.map((a) => a.action), ['lead_created'])
  assertEquals(o.audits[0].metadata, { lead_id: ID_A })
  assertIsolated(o)
})

Deno.test('POST /leads: campos "" viram null (como a UI) e não disparam a checagem de duplicata', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'A', email: '', phone: '  ', website: '', notes: '' },
    script: { tables: { leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  success(o)
  const inserted = insertedRow(o)
  assertEquals([inserted.email, inserted.phone, inserted.website, inserted.notes], [null, null, null, null])
  // Só 2 consultas em leads (INSERT + leitura final): nenhuma de duplicata.
  assertEquals(callsOn(o.fake, 'leads').length, 2)
})

Deno.test('POST /leads: DUPLICATA por telefone (só dígitos, na org, ignorando descartado) -> 409 duplicate_lead com o id existente', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme', phone: '+55 (11) 99999-9999' },
    script: { tables: { leads: [{ data: [{ id: ID_B }] }] } },
  })
  const error = failure(o, 409, 'duplicate_lead')
  assertEquals(error.details, { existing_lead_id: ID_B })
  const [dup] = callsOn(o.fake, 'leads')
  assert(hasFilter(dup, 'eq', 'org_id', TEST_ORG) && hasFilter(dup, 'eq', 'phone_digits', '5511999999999'))
  assert(hasFilter(dup, 'neq', 'status', 'descartado') && hasFilter(dup, 'is', 'lgpd_erased_at', null))
  assertEquals(o.fake.calls.filter((c) => opsOf(c, 'insert').length > 0).length, 0) // nada inserido
  assertEquals([o.events, o.audits], [[], []])
  assertIsolated(o)
})

Deno.test('POST /leads: duplicata que é OPORTUNIDADE DO RADAR não aceita -> 409 sem apontar um id que a tela/GET /leads/:id não mostram', async () => {
  for (const radar_status of ['pendente', 'arquivado']) {
    const o = await exec('POST', '/leads', {
      body: { name: 'Acme', phone: '+55 (11) 99999-9999' },
      script: { tables: { leads: [{ data: [{ id: ID_B, radar_status }] }] } },
    })
    const error = failure(o, 409, 'duplicate_lead')
    assertEquals(error.details, { reason: 'radar_opportunity' }, radar_status)
    assertEquals(JSON.stringify(error).includes(ID_B), false, 'o id do lead invisível não pode vazar')
  }
  // Radar já aceito (ou sem radar_status) é lead de verdade: segue apontando o id
  const aceito = await exec('POST', '/leads', {
    body: { name: 'Acme', phone: '+55 (11) 99999-9999' },
    script: { tables: { leads: [{ data: [{ id: ID_B, radar_status: 'aceito' }] }] } },
  })
  assertEquals(failure(aceito, 409, 'duplicate_lead').details, { existing_lead_id: ID_B })
})

Deno.test('POST /leads: status "vendido" só vale com a coluna Vendido ATIVA no funil (senão o lead some do Kanban)', async () => {
  const ativo = await exec('POST', '/leads', {
    body: { name: 'A', status: 'vendido' },
    script: {
      tables: {
        pipeline_stages: [{ data: [{ status: 'novo', label: 'Novo', color: '#000', position: 0, is_system: true, kind: 'entrada' }, { status: 'vendido', label: 'Vendido', color: '#0f0', position: 5, is_system: true, kind: 'ganho' }] }],
        leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }],
      },
    },
  })
  assertEquals(success(ativo).status, 201)
  assertEquals(insertedRow(ativo).status, 'vendido')

  const inativo = await exec('POST', '/leads', {
    body: { name: 'A', status: 'vendido' },
    script: { tables: { pipeline_stages: [{ data: [{ status: 'novo', label: 'Novo', color: '#000', position: 0, is_system: true, kind: 'entrada' }] }] } },
  })
  assertEquals(invalidFields(inativo), ['status'])
  assertEquals(callsOn(inativo.fake, 'leads').length, 0) // nada gravado
})

Deno.test('POST /leads: DUPLICATA por domínio do site (igualdade exata normalizada); domínio parecido NÃO é duplicata', async () => {
  const dup = await exec('POST', '/leads', {
    body: { name: 'Acme', website: 'https://www.acme.com.br/contato' },
    script: { tables: { leads: [{ data: [{ id: ID_B, website: 'http://acme.com.br/' }] }] } },
  })
  assertEquals(failure(dup, 409, 'duplicate_lead').details, { existing_lead_id: ID_B })
  assert(hasFilter(callsOn(dup.fake, 'leads')[0], 'ilike', 'website', '%acme.com.br%'))

  const similar = await exec('POST', '/leads', {
    body: { name: 'Acme', website: 'https://www.acme.com.br' },
    script: { tables: { leads: [{ data: [{ id: ID_B, website: 'https://notacme.com.br' }] }, { data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  assertEquals(success(similar).status, 201)
})

Deno.test('POST /leads: site de rede social (domínio genérico) não identifica a empresa -> sem consulta e sem duplicata', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme', website: 'https://instagram.com/acme' },
    script: { tables: { leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  success(o)
  assertFalse(o.fake.calls.some((c) => opsOf(c, 'ilike').length > 0))
})

Deno.test('POST /leads: CORRIDA de duplicata (o trigger do banco levanta 23505 no INSERT) -> o mesmo 409 duplicate_lead, com o id do lead vencedor', async () => {
  // QA ao vivo 2026-10-03: 10 POST simultâneos com o mesmo telefone criavam várias linhas (o pré-check é
  // um SELECT e o INSERT é outra chamada, sem índice único). Migration 584: trigger BEFORE INSERT só para
  // source='api' que levanta 23505; aqui o handler o traduz como o pré-check faz, relendo o vencedor.
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme', phone: '+55 (11) 99999-9999' },
    script: {
      tables: {
        leads: [
          { data: [] }, // pré-check por telefone: ninguém ainda
          { data: null, error: { code: '23505', message: 'duplicate_lead', hint: 'api_duplicate_lead' } }, // INSERT perdeu a corrida
          { data: [{ id: ID_B, radar_status: null }] }, // releitura: o lead que a outra requisição criou
        ],
      },
    },
  })
  const error = failure(o, 409, 'duplicate_lead')
  assertEquals(error.details, { existing_lead_id: ID_B })
  assertEquals([o.events, o.audits], [[], []]) // nada de evento nem auditoria para a requisição perdedora
})

Deno.test('POST /leads: 23505 do trigger sem lead visível na releitura (já apagado) -> 409 duplicate_lead genérico, nunca 500', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme', phone: '+55 (11) 99999-9999' },
    script: {
      tables: {
        leads: [{ data: [] }, { data: null, error: { code: '23505', message: 'duplicate_lead' } }, { data: [] }],
      },
    },
  })
  const error = failure(o, 409, 'duplicate_lead')
  assertEquals(error.details, undefined)
})

Deno.test('POST /leads: base cheia (trigger devolve NULL -> INSERT sem linha) -> 402 plan_limit_reached, sem evento nem auditoria', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme' },
    script: { tables: { leads: [{ data: [] }] } },
  })
  failure(o, 402, 'plan_limit_reached')
  assertEquals([o.events, o.audits], [[], []])
})

Deno.test('POST /leads: trigger de limite com HINT plan_limit_exceeded -> 402', async () => {
  const o = await exec('POST', '/leads', {
    body: { name: 'Acme' },
    script: { tables: { leads: [{ error: { code: '23514', message: 'Limite atingido', hint: 'plan_limit_exceeded:leads' } }] } },
  })
  const error = failure(o, 402, 'plan_limit_reached')
  assertEquals(error.details, { limit: 'leads' })
})

Deno.test('POST /leads: erro de banco inesperado vira 500 genérico, sem vazar detalhe', async () => {
  const noisy = console.error
  console.error = () => {}
  try {
    const o = await exec('POST', '/leads', {
      body: { name: 'Acme' },
      script: { tables: { leads: [{ error: { code: 'XX000', message: 'relation "leads" column secret_x does not exist' } }] } },
    })
    const error = failure(o, 500, 'internal_error')
    assertFalse(/leads|secret_x|relation/.test(error.message))
  } finally {
    console.error = noisy
  }
})

Deno.test('POST /leads: validação -> 400 com o campo, sem tocar no banco (inclui campos que o cliente NÃO controla)', async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{}, 'name'],
    [{ name: '' }, 'name'],
    [{ name: 'A', org_id: TEST_ORG }, 'org_id'],
    [{ name: 'A', created_by: TEST_USER }, 'created_by'],
    [{ name: 'A', source: 'csv' }, 'source'],
    [{ name: 'A', lead_score: 100 }, 'lead_score'],
    [{ name: 'A', unsubscribed_whatsapp: true }, 'unsubscribed_whatsapp'],
    [{ name: 'A', is_favorite: true }, 'is_favorite'],
    [{ name: 'A', email: 'sem-arroba' }, 'email'],
    [{ name: 'A', phone: 'abc' }, 'phone'],
    [{ name: 'A', state: 'SPX' }, 'state'],
    [{ name: 'A', rating: 9 }, 'rating'],
    [{ name: 'A', cnpj: '123' }, 'cnpj'],
    [{ name: 'A', status: 'Em Contato' }, 'status'],
    [{ name: 'A', tags: 'vip' }, 'tags'],
    [{ name: 'A', tags: ['a,b'] }, 'tags[0]'],
    [{ name: 'A', custom_fields: [] }, 'custom_fields'],
    [{ name: 'A', assigned_to: 'nao-uuid' }, 'assigned_to'],
  ]
  for (const [body, field] of cases) {
    const o = await exec('POST', '/leads', { body })
    assert(invalidFields(o).includes(field), `${JSON.stringify(body)} deveria rejeitar ${field}`)
    assertEquals(o.fake.calls.length, 0)
    assertEquals(o.events, [])
  }
})

Deno.test('POST /leads: estágio customizado precisa existir e estar ativo NA ORG; inexistente -> 400 no campo status', async () => {
  const ok = await exec('POST', '/leads', {
    body: { name: 'A', status: 'proposta_enviada' },
    script: { tables: { pipeline_stages: [{ data: { status: 'proposta_enviada' } }], leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  assertEquals(success(ok).status, 201)
  assert(hasFilter(callsOn(ok.fake, 'pipeline_stages')[0], 'eq', 'org_id', TEST_ORG))
  assertEquals(insertedRow(ok).status, 'proposta_enviada')

  const missing = await exec('POST', '/leads', {
    body: { name: 'A', status: 'inexistente' },
    script: { tables: { pipeline_stages: [{ data: null }] } },
  })
  assertEquals(invalidFields(missing), ['status'])
  assertEquals(callsOn(missing.fake, 'leads').length, 0)
})

Deno.test('POST /leads: custom_fields respeitam as definições DA ORG (chave e tipo)', async () => {
  const defs = [
    { key: 'segmento', field_type: 'select', options: ['varejo', 'servicos'] },
    { key: 'porte', field_type: 'number', options: null },
  ]
  const ok = await exec('POST', '/leads', {
    body: { name: 'A', custom_fields: { segmento: 'varejo', porte: 5 } },
    script: { tables: { lead_custom_field_definitions: [{ data: defs }], leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  success(ok)
  assertEquals(insertedRow(ok).custom_fields, { segmento: 'varejo', porte: 5 })
  assert(hasFilter(callsOn(ok.fake, 'lead_custom_field_definitions')[0], 'eq', 'org_id', TEST_ORG))
  assertIsolated(ok)

  const bad = await exec('POST', '/leads', {
    body: { name: 'A', custom_fields: { desconhecido: 'x', porte: 'cinco', segmento: 'outro' } },
    script: { tables: { lead_custom_field_definitions: [{ data: defs }] } },
  })
  assertEquals(invalidFields(bad).sort(), ['custom_fields.desconhecido', 'custom_fields.porte', 'custom_fields.segmento'])
  assertEquals(callsOn(bad.fake, 'leads').length, 0)
})

Deno.test('POST /leads: assigned_to precisa ser perfil da MESMA org; vendedor só atribui a si mesmo', async () => {
  const foreign = await exec('POST', '/leads', {
    body: { name: 'A', assigned_to: OTHER_USER },
    script: { tables: { profiles: [{ data: null }] } },
  })
  assertEquals(invalidFields(foreign), ['assigned_to'])
  assert(hasFilter(callsOn(foreign.fake, 'profiles')[0], 'eq', 'org_id', TEST_ORG))
  assertEquals(callsOn(foreign.fake, 'leads').length, 0)

  const adminOk = await exec('POST', '/leads', {
    body: { name: 'A', assigned_to: OTHER_USER },
    script: { tables: { profiles: [{ data: { id: OTHER_USER } }, { data: { role: 'admin' } }], leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  success(adminOk)
  assertEquals(insertedRow(adminOk).assigned_to, OTHER_USER)

  const memberOther = await exec('POST', '/leads', {
    body: { name: 'A', assigned_to: OTHER_USER },
    script: { tables: { profiles: [{ data: { id: OTHER_USER } }, { data: { role: 'member' } }] } },
  })
  failure(memberOther, 403, 'forbidden')

  const memberSelf = await exec('POST', '/leads', {
    body: { name: 'A', assigned_to: TEST_USER },
    script: { tables: { profiles: [{ data: { id: TEST_USER } }, { data: { role: 'member' } }], leads: [{ data: [{ id: ID_A }] }, { data: row(ID_A) }] } },
  })
  assertEquals(success(memberSelf).status, 201)
})

// ─── PATCH /leads/:id ────────────────────────────────────────────────────────

const BEFORE = {
  id: ID_A, name: 'Acme', status: 'novo', tags: ['vip'], custom_fields: { a: 1, b: 2 }, assigned_to: null,
}
const updateArgs = (o: Outcome) =>
  argsOf(callsOn(o.fake, 'leads').find((c) => opsOf(c, 'update').length > 0)!, 'update')[0][0] as Record<string, unknown>

Deno.test('PATCH /leads/:id: atualização parcial; mudança de etapa e tags novas disparam os eventos de automação; audita os campos', async () => {
  const o = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { city: 'Campinas', status: 'qualificado', tags: ['vip', 'novo', 'NOVO'] },
    script: {
      tables: {
        leads: [
          { data: BEFORE },
          { data: [{ id: ID_A }] },
          { data: row(ID_A, { status: 'qualificado', tags: ['vip', 'novo'], city: 'Campinas' }) },
        ],
      },
    },
  })
  const res = success(o)
  assertEquals(res.status, 200)
  assertEquals((res.data as { city: string }).city, 'Campinas')
  assertEquals(updateArgs(o), { city: 'Campinas', status: 'qualificado', tags: ['vip', 'novo'] })

  const update = callsOn(o.fake, 'leads').find((c) => opsOf(c, 'update').length > 0)!
  assert(hasFilter(update, 'eq', 'id', ID_A) && hasFilter(update, 'eq', 'org_id', TEST_ORG) && hasFilter(update, 'is', 'lgpd_erased_at', null))

  assertEquals(o.events, [
    { event: 'lead_status_changed', org_id: TEST_ORG, lead_id: ID_A, old_status: 'novo', new_status: 'qualificado' },
    { event: 'tag_added', org_id: TEST_ORG, lead_id: ID_A, added_tag: 'novo' },
  ])
  assertEquals(o.audits.map((a) => a.action), ['lead_updated'])
  assertEquals(o.audits[0].metadata, { lead_id: ID_A, fields: ['city', 'status', 'tags'] })
  assertIsolated(o)
})

Deno.test('PATCH /leads/:id: sem mudança de etapa/tags não dispara evento; tag automática do trigger ("cliente") é detectada na leitura final', async () => {
  const plain = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { name: 'Novo nome' },
    script: { tables: { leads: [{ data: BEFORE }, { data: [{ id: ID_A }] }, { data: row(ID_A, { tags: ['vip'] }) }] } },
  })
  success(plain)
  assertEquals(plain.events, [])

  const converted = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { status: 'convertido' },
    script: {
      tables: {
        pipeline_stages: [{ data: { status: 'convertido' } }],
        leads: [{ data: BEFORE }, { data: [{ id: ID_A }] }, { data: row(ID_A, { status: 'convertido', tags: ['vip', 'cliente'] }) }],
      },
    },
  })
  success(converted)
  assertEquals(eventNames(converted), ['lead_status_changed', 'tag_added'])
  assertEquals(converted.events[1].added_tag, 'cliente')
})

Deno.test('PATCH /leads/:id: nunca grava org_id/created_by/source/lead_score (whitelist) e corpo vazio é 400', async () => {
  for (const field of ['org_id', 'created_by', 'source', 'source_id', 'lead_score', 'unsubscribed_email', 'consent_given']) {
    const o = await exec('PATCH', '/leads/:id', { params: { id: ID_A }, body: { [field]: 'x' } })
    assert(invalidFields(o).includes(field), field)
    assertEquals(o.fake.calls.length, 0)
  }
  const empty = await exec('PATCH', '/leads/:id', { params: { id: ID_A }, body: {} })
  failure(empty, 400, 'invalid_request')
  assertEquals(empty.fake.calls.length, 0)
  failure(await exec('PATCH', '/leads/:id', { params: { id: 'x' }, body: { name: 'A' } }), 400, 'invalid_request')
})

Deno.test('PATCH /leads/:id: lead de outra org / inexistente -> 404; sumiu entre a leitura e o UPDATE -> 404', async () => {
  const missing = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { name: 'A' }, script: { tables: { leads: [{ data: null }] } },
  })
  failure(missing, 404, 'not_found')
  assertEquals(opsOf(callsOn(missing.fake, 'leads')[0], 'update').length, 0)
  assertIsolated(missing)

  const raced = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { name: 'A' }, script: { tables: { leads: [{ data: BEFORE }, { data: [] }] } },
  })
  failure(raced, 404, 'not_found')
  assertEquals([raced.events, raced.audits], [[], []])
})

const CF_DEFS = [
  { key: 'a', field_type: 'number', options: null },
  { key: 'b', field_type: 'number', options: null },
  { key: 'c', field_type: 'text', options: null },
]

Deno.test('PATCH /leads/:id: custom_fields faz MERGE ATÔMICO no banco (RPC), nunca regrava o objeto lido (lost update)', async () => {
  // QA ao vivo 2026-10-03: 10 PATCH simultâneos com chaves diferentes deixavam só 1-4 chaves: o
  // handler lia o objeto, mesclava em JS e gravava tudo (o último UPDATE vencia). Agora a mescla
  // acontece no UPDATE do banco (api_merge_lead_custom_fields), validada contra as definições da org.
  const o = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { custom_fields: { b: null, c: 'x' } },
    script: {
      tables: { lead_custom_field_definitions: [{ data: CF_DEFS }], leads: [{ data: BEFORE }, { data: row(ID_A) }] },
      rpc: { api_merge_lead_custom_fields: { data: { a: 1, c: 'x' } } },
    },
  })
  success(o)
  assertEquals(o.fake.rpcCalls, [{
    name: 'api_merge_lead_custom_fields',
    args: { p_lead_id: ID_A, p_org_id: TEST_ORG, p_set: { c: 'x' }, p_remove: ['b'] },
  }])
  // nenhuma escrita direta de custom_fields na tabela (só a RPC toca nessa coluna)
  assertEquals(callsOn(o.fake, 'leads').filter((c) => opsOf(c, 'update').length > 0).length, 0)
  assertEquals(BEFORE.custom_fields, { a: 1, b: 2 }) // entrada não foi mutada
  assertIsolated(o)
})

Deno.test('PATCH /leads/:id: custom_fields junto de outros campos -> UPDATE sem custom_fields + RPC; RPC sem linha -> 404', async () => {
  const mixed = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { city: 'Campinas', custom_fields: { c: 'y' } },
    script: {
      tables: { lead_custom_field_definitions: [{ data: CF_DEFS }], leads: [{ data: BEFORE }, { data: [{ id: ID_A }] }, { data: row(ID_A) }] },
      rpc: { api_merge_lead_custom_fields: { data: { a: 1, b: 2, c: 'y' } } },
    },
  })
  success(mixed)
  assertEquals(updateArgs(mixed), { city: 'Campinas' })
  assertEquals(mixed.fake.rpcCalls.length, 1)

  // o lead sumiu (ou foi anonimizado) entre a leitura e a mescla: a RPC não encontra a linha
  const gone = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { custom_fields: { c: 'y' } },
    script: {
      tables: { lead_custom_field_definitions: [{ data: CF_DEFS }], leads: [{ data: BEFORE }] },
      rpc: { api_merge_lead_custom_fields: { data: null } },
    },
  })
  failure(gone, 404, 'not_found')
})

Deno.test('PATCH /leads/:id: custom_fields {} não escreve nada (antes regravava o valor lido e clobrava); chave desconhecida -> 400 sem RPC', async () => {
  const empty = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { custom_fields: {} },
    script: { tables: { leads: [{ data: BEFORE }, { data: row(ID_A) }] } },
  })
  success(empty)
  assertEquals(empty.fake.rpcCalls, [])
  assertEquals(callsOn(empty.fake, 'leads').filter((c) => opsOf(c, 'update').length > 0).length, 0)

  const unknown = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A },
    body: { custom_fields: { zzz: 1 } },
    script: { tables: { lead_custom_field_definitions: [{ data: CF_DEFS }], leads: [{ data: BEFORE }] } },
  })
  assertEquals(invalidFields(unknown), ['custom_fields.zzz'])
  assertEquals(unknown.fake.rpcCalls, [])
})

Deno.test('PATCH /leads/:id: assigned_to -- mesma org obrigatória; vendedor só pega lead SEM dono para si', async () => {
  const foreign = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { assigned_to: OTHER_USER },
    script: { tables: { leads: [{ data: BEFORE }], profiles: [{ data: null }] } },
  })
  assertEquals(invalidFields(foreign), ['assigned_to'])

  const admin = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { assigned_to: OTHER_USER },
    script: {
      tables: {
        leads: [{ data: BEFORE }, { data: [{ id: ID_A }] }, { data: row(ID_A) }],
        profiles: [{ data: { id: OTHER_USER } }, { data: { role: 'admin' } }],
      },
    },
  })
  success(admin)
  assertEquals(updateArgs(admin), { assigned_to: OTHER_USER })

  const memberTakesOwned = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { assigned_to: TEST_USER },
    script: {
      tables: {
        leads: [{ data: { ...BEFORE, assigned_to: OTHER_USER } }],
        profiles: [{ data: { id: TEST_USER } }, { data: { role: 'member' } }],
      },
    },
  })
  failure(memberTakesOwned, 403, 'forbidden')

  const unchanged = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { assigned_to: OTHER_USER },
    script: {
      tables: {
        leads: [{ data: { ...BEFORE, assigned_to: OTHER_USER } }, { data: [{ id: ID_A }] }, { data: row(ID_A) }],
      },
    },
  })
  success(unchanged)
  assertEquals(callsOn(unchanged.fake, 'profiles').length, 0) // mesmo valor: nada a conferir
  assertIsolated(admin)
})

Deno.test('PATCH /leads/:id: is_favorite é POR USUÁRIO (lead_favorites do dono do token), sem UPDATE em leads', async () => {
  const on = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { is_favorite: true },
    script: { tables: { leads: [{ data: BEFORE }, { data: row(ID_A) }], lead_favorites: [{ data: null }, { data: [{ lead_id: ID_A }] }] } },
  })
  const lead = success(on).data as { is_favorite: boolean }
  assertEquals(lead.is_favorite, true)
  assertFalse(callsOn(on.fake, 'leads').some((c) => opsOf(c, 'update').length > 0))
  const upsert = callsOn(on.fake, 'lead_favorites').find((c) => opsOf(c, 'upsert').length > 0)!
  assertEquals(argsOf(upsert, 'upsert')[0][0], { user_id: TEST_USER, lead_id: ID_A })

  const off = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { is_favorite: false },
    script: { tables: { leads: [{ data: BEFORE }, { data: row(ID_A) }] } },
  })
  success(off)
  const del = callsOn(off.fake, 'lead_favorites').find((c) => opsOf(c, 'delete').length > 0)!
  assert(hasFilter(del, 'eq', 'user_id', TEST_USER) && hasFilter(del, 'eq', 'lead_id', ID_A))
  assertIsolated(on)
})

Deno.test('PATCH /leads/:id: mudar a etapa (status) exige TAMBÉM pipeline:write, como PUT /leads/:id/stage; os demais campos só leads:write', async () => {
  const denied = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { status: 'qualificado' }, scopes: ['leads:write'],
    script: { tables: { leads: [{ data: BEFORE }] } },
  })
  const err = failure(denied, 403, 'insufficient_scope')
  assert(err.message.includes('pipeline:write'))
  assertFalse(callsOn(denied.fake, 'leads').some((c) => opsOf(c, 'update').length > 0))
  assertEquals(denied.audits.length, 0)
  assertEquals(denied.events, [])

  // Sem status no corpo, leads:write basta.
  const allowed = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { city: 'Campinas' }, scopes: ['leads:write'],
    script: { tables: { leads: [{ data: BEFORE }, { data: [{ id: ID_A }] }, { data: row(ID_A, { city: 'Campinas' }) }] } },
  })
  assertEquals((success(allowed).data as { city: string }).city, 'Campinas')
})

Deno.test('PATCH /leads/:id: estágio inexistente -> 400 antes de qualquer escrita', async () => {
  const o = await exec('PATCH', '/leads/:id', {
    params: { id: ID_A }, body: { status: 'fantasma' },
    script: { tables: { leads: [{ data: BEFORE }], pipeline_stages: [{ data: null }] } },
  })
  assertEquals(invalidFields(o), ['status'])
  assertFalse(callsOn(o.fake, 'leads').some((c) => opsOf(c, 'update').length > 0))
})

// ─── DELETE /leads/:id ───────────────────────────────────────────────────────

function withStorage(removed: string[][], error: { message: string } | null = null) {
  return (fake: FakeSb) => {
    fake.sb.storage = {
      from: (bucket: string) => ({
        remove: (paths: string[]) => {
          removed.push([bucket, ...paths])
          return Promise.resolve({ error })
        },
      }),
    }
  }
}

Deno.test('DELETE /leads/:id: DELETE físico (como a UI) filtrado por org, remove a foto do bucket e audita', async () => {
  const removed: string[][] = []
  const o = await exec('DELETE', '/leads/:id', {
    params: { id: ID_A },
    script: {
      tables: {
        leads: [
          { data: { id: ID_A, name: 'Acme', photo_url: `https://h/storage/v1/object/sign/lead-photos/${TEST_ORG}/a.jpg?token=t` } },
          { data: [{ id: ID_A }] },
        ],
      },
    },
    setup: withStorage(removed),
  })
  const res = success(o)
  assertEquals(res.data, { id: ID_A, deleted: true })
  const del = callsOn(o.fake, 'leads').find((c) => opsOf(c, 'delete').length > 0)!
  assert(hasFilter(del, 'eq', 'id', ID_A) && hasFilter(del, 'eq', 'org_id', TEST_ORG))
  assertEquals(removed, [['lead-photos', `${TEST_ORG}/a.jpg`]])
  assertEquals(o.audits.map((a) => [a.action, a.entityName]), [['lead_deleted', 'Acme']])
  assertEquals(o.audits[0].metadata, { lead_id: ID_A })
  assertIsolated(o)
})

Deno.test('DELETE /leads/:id: sem foto não chama o Storage; falha do Storage não desfaz a exclusão', async () => {
  const removed: string[][] = []
  const noPhoto = await exec('DELETE', '/leads/:id', {
    params: { id: ID_A },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', photo_url: null } }, { data: [{ id: ID_A }] }] } },
    setup: withStorage(removed),
  })
  success(noPhoto)
  assertEquals(removed, [])

  const noisy = console.error
  console.error = () => {}
  try {
    const storageDown = await exec('DELETE', '/leads/:id', {
      params: { id: ID_A },
      script: { tables: { leads: [{ data: { id: ID_A, name: 'A', photo_url: `https://h/object/sign/lead-photos/${TEST_ORG}/x.jpg?t=1` } }, { data: [{ id: ID_A }] }] } },
      setup: withStorage(removed, { message: 'storage fora do ar' }),
    })
    assertEquals(success(storageDown).data, { id: ID_A, deleted: true })
    assertEquals(storageDown.audits.length, 1)
  } finally {
    console.error = noisy
  }
})

Deno.test('DELETE /leads/:id: foto que aponta pra pasta de OUTRA org (ou com ..) nunca é removida do Storage, mas o lead é excluído', async () => {
  const OTHER_ORG = '99999999-9999-4999-8999-999999999999'
  const urls = [
    `https://h/storage/v1/object/sign/lead-photos/${OTHER_ORG}/a.jpg?token=t`,
    `https://h/storage/v1/object/sign/lead-photos/${TEST_ORG}/../${OTHER_ORG}/a.jpg?token=t`,
    'https://h/storage/v1/object/sign/lead-photos/solta.jpg?token=t',
    `https://h/storage/v1/object/sign/lead-photos/${TEST_ORG}x/a.jpg?token=t`,
  ]
  for (const photo_url of urls) {
    const removed: string[][] = []
    const o = await exec('DELETE', '/leads/:id', {
      params: { id: ID_A },
      script: { tables: { leads: [{ data: { id: ID_A, name: 'A', photo_url } }, { data: [{ id: ID_A }] }] } },
      setup: withStorage(removed),
    })
    assertEquals(success(o).data, { id: ID_A, deleted: true })
    assertEquals(removed, [], `não podia remover ${photo_url}`)
  }
})

Deno.test('DELETE /leads/:id: outra org / inexistente -> 404 sem DELETE; linha sumiu na corrida -> 404 sem auditoria', async () => {
  const missing = await exec('DELETE', '/leads/:id', { params: { id: ID_A }, script: { tables: { leads: [{ data: null }] } } })
  failure(missing, 404, 'not_found')
  assertFalse(callsOn(missing.fake, 'leads').some((c) => opsOf(c, 'delete').length > 0))
  assertIsolated(missing)

  const raced = await exec('DELETE', '/leads/:id', {
    params: { id: ID_A },
    script: { tables: { leads: [{ data: { id: ID_A, name: 'A', photo_url: null } }, { data: [] }] } },
  })
  failure(raced, 404, 'not_found')
  assertEquals(raced.audits, [])
  failure(await exec('DELETE', '/leads/:id', { params: { id: 'x' } }), 400, 'invalid_request')
})

