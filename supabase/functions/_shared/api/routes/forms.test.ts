// Testes das rotas de formulários de captura da API pública.

import { assert, assertEquals, assertFalse, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formRoutes } from './forms.ts'
import { ApiError, type ApiErrorCode, type ApiResult } from '../types.ts'
import {
  callsOn,
  everyCallScopedToOrg,
  type FakeSb,
  hasFilter,
  insertsCarryOrg,
  makeFakeSb,
  makeTestContext,
  type ScriptedResponse,
  TEST_ORG,
  TEST_TOKEN,
  TEST_USER,
} from '../test-utils.ts'

const FORM_ID = '44444444-4444-4444-8444-444444444444'
const LEAD_ID = '55555555-5555-4555-8555-555555555555'
const SLUG = 'acme-fale-conosco'

function findRoute(method: string, path: string) {
  const route = formRoutes.find((r) => r.method === method && r.path === path)
  if (!route) throw new Error(`rota ${method} ${path} não encontrada`)
  return route
}

async function rejectsWith(promise: Promise<unknown>, status: number, code: ApiErrorCode): Promise<ApiError> {
  const err = await assertRejects(() => promise, ApiError)
  assertEquals(err.status, status)
  assertEquals(err.code, code)
  return err
}

const formRow = {
  id: FORM_ID,
  slug: SLUG,
  title: 'Fale Conosco',
  subtitle: null,
  description: null,
  fields: [
    { key: 'name', label: 'Nome', type: 'text', required: true },
    { key: 'email', label: 'E-mail', type: 'email', required: false },
    // Sobras que a UI deixa no JSON ao trocar o tipo do campo: não podem voltar pela API.
    { key: 'obs', label: 'Obs', type: 'text', required: false, options: ['x'], scale: 5, multi_select: true },
  ],
  theme_color: '#0A0A93',
  background_color: '#F8F9FA',
  button_text: 'Enviar',
  active: true,
  confirmation_message: 'Obrigado!',
  redirect_url: null,
  layout: 'classic',
  submit_count: 3,
  created_by: TEST_USER,
  created_at: '2026-10-01T10:00:00.000Z',
  updated_at: '2026-10-01T10:00:00.000Z',
}

function ctxFor(
  method: string,
  path: string,
  script: Parameters<typeof makeFakeSb>[0],
  opts: { params?: Record<string, string>; body?: Record<string, unknown>; query?: string; canExportLeads?: boolean } = {},
) {
  const fake = makeFakeSb(script)
  // GET: além de forms:read, a listagem de respostas (leads em massa) exige leads:read no token
  const scopes = method === 'GET' ? ['forms:read', 'leads:read'] : ['forms:write', 'forms:submit']
  return makeTestContext({ fake, method, path, scopes, ...opts })
}

// ─── declaração ──────────────────────────────────────────────────────────────

Deno.test('forms: 7 rotas, escopos/classes/idempotência conforme o brief', () => {
  const table = formRoutes.map((r) => `${r.method} ${r.path} ${r.scope} ${r.rateClass} ${r.idempotency}`)
  assertEquals(table, [
    'GET /forms forms:read read none',
    'GET /forms/:id forms:read read none',
    'POST /forms forms:write write optional',
    'PATCH /forms/:id forms:write write none',
    'DELETE /forms/:id forms:write write none',
    'GET /forms/:id/submissions forms:read read none',
    'POST /forms/:slug/submissions forms:submit write optional',
  ])
})

// ─── GET /forms ──────────────────────────────────────────────────────────────

Deno.test('GET /forms: lista a org, sem select(*), limpando atributos que não se aplicam ao tipo', async () => {
  const { ctx, fake } = ctxFor('GET', '/forms', { tables: { capture_forms: [{ data: [formRow] }] } })
  const res = await findRoute('GET', '/forms').handler(ctx)
  assertEquals(res.status, 200)
  const items = res.data as Array<Record<string, unknown>>
  assertEquals(items.length, 1)
  assertEquals(items[0].slug, SLUG)
  assertFalse('org_id' in items[0])
  const fields = items[0].fields as Array<Record<string, unknown>>
  assertEquals(fields[2], { key: 'obs', label: 'Obs', type: 'text', required: false })
  const [call] = callsOn(fake, 'capture_forms')
  const select = call.ops.find((o) => o.op === 'select')?.args[0] as string
  assert(!select.includes('*') && !select.includes('org_id'))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  assertEquals(res.meta?.has_more, false)
})

Deno.test('GET /forms: paginação por cursor devolve next_cursor quando há mais linhas', async () => {
  const rows = [1, 2, 3].map((n) => ({
    ...formRow,
    id: `44444444-4444-4444-8444-44444444444${n}`,
    created_at: `2026-10-0${n}T10:00:00.000Z`,
  }))
  const { ctx, fake } = ctxFor('GET', '/forms', { tables: { capture_forms: [{ data: rows }] } }, { query: 'limit=2' })
  const res = await findRoute('GET', '/forms').handler(ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
  assert(typeof res.meta?.next_cursor === 'string')
  assert(hasFilter(callsOn(fake, 'capture_forms')[0], 'limit', 3))
})

Deno.test('GET /forms: filtro active e validação de parâmetros', async () => {
  const ok = ctxFor('GET', '/forms', { tables: { capture_forms: [{ data: [] }] } }, { query: 'active=true' })
  await findRoute('GET', '/forms').handler(ok.ctx)
  assert(hasFilter(callsOn(ok.fake, 'capture_forms')[0], 'eq', 'active', true))

  const bad = ctxFor('GET', '/forms', {}, { query: 'active=talvez' })
  await rejectsWith(findRoute('GET', '/forms').handler(bad.ctx), 400, 'invalid_request')
  const badCursor = ctxFor('GET', '/forms', {}, { query: 'cursor=lixo' })
  await rejectsWith(findRoute('GET', '/forms').handler(badCursor.ctx), 400, 'invalid_request')
})

// ─── GET /forms/:id ──────────────────────────────────────────────────────────

Deno.test('GET /forms/:id: detalhe filtrado por id E org', async () => {
  const { ctx, fake } = ctxFor('GET', '/forms/x', { tables: { capture_forms: [{ data: formRow }] } }, { params: { id: FORM_ID } })
  const res = await findRoute('GET', '/forms/:id').handler(ctx)
  assertEquals((res.data as { id: string }).id, FORM_ID)
  const [call] = callsOn(fake, 'capture_forms')
  assert(hasFilter(call, 'eq', 'id', FORM_ID) && hasFilter(call, 'eq', 'org_id', TEST_ORG))
})

Deno.test('GET /forms/:id: formulário de outra org/inexistente é 404; id malformado é 400', async () => {
  const miss = ctxFor('GET', '/forms/x', { tables: { capture_forms: [{ data: null }] } }, { params: { id: FORM_ID } })
  await rejectsWith(findRoute('GET', '/forms/:id').handler(miss.ctx), 404, 'not_found')
  const bad = ctxFor('GET', '/forms/x', {}, { params: { id: 'nao-e-uuid' } })
  await rejectsWith(findRoute('GET', '/forms/:id').handler(bad.ctx), 400, 'invalid_request')
})

// ─── POST /forms ─────────────────────────────────────────────────────────────

const newFormBody = {
  title: 'Receba nossa proposta',
  slug: 'acme-proposta',
  fields: [
    { key: 'name', label: 'Nome', type: 'text', required: true },
    { key: 'email', label: 'E-mail', type: 'email' },
    { key: 'porte', label: 'Porte', type: 'select', options: ['Micro', 'Pequena'], required: false },
    { key: 'nota', label: 'Nota', type: 'rating', scale: 10 },
  ],
}

Deno.test('POST /forms: cria com org/ator do TOKEN, normaliza campos e audita', async () => {
  const { ctx, fake, audits } = ctxFor(
    'POST',
    '/forms',
    { tables: { capture_forms: [{ data: { ...formRow, slug: 'acme-proposta', title: newFormBody.title } }] } },
    { body: newFormBody },
  )
  const res = await findRoute('POST', '/forms').handler(ctx)
  assertEquals(res.status, 201)
  const insert = callsOn(fake, 'capture_forms')[0].ops.find((o) => o.op === 'insert')?.args[0] as Record<string, unknown>
  assertEquals(insert.org_id, TEST_ORG)
  assertEquals(insert.created_by, TEST_USER)
  assertEquals(insert.slug, 'acme-proposta')
  assertEquals((insert.fields as Array<Record<string, unknown>>)[1], { key: 'email', label: 'E-mail', type: 'email', required: false })
  assertEquals((insert.fields as Array<Record<string, unknown>>)[3].scale, 10)
  assertFalse('submit_count' in insert)
  assert(insertsCarryOrg(fake, TEST_ORG))
  assertEquals(audits.map((a) => a.action), ['form_created'])
  assertEquals(audits[0].metadata, { form_id: FORM_ID })
})

Deno.test('POST /forms: slug omitido é gerado (org-título) e reintenta com sufixo se colidir (slug é global)', async () => {
  const collision: ScriptedResponse = { error: { code: '23505', message: 'duplicate key value violates unique constraint "capture_forms_slug_key"' } }
  const { ctx, fake } = ctxFor(
    'POST',
    '/forms',
    {
      tables: {
        organizations: [{ data: { slug: 'Acme Ltda' } }],
        capture_forms: [collision, { data: formRow }],
      },
    },
    { body: { title: 'Pesquisa de Satisfação' } },
  )
  const res = await findRoute('POST', '/forms').handler(ctx)
  assertEquals(res.status, 201)
  const inserts = callsOn(fake, 'capture_forms').map((c) => c.ops.find((o) => o.op === 'insert')?.args[0] as Record<string, unknown>)
  assertEquals(inserts.length, 2)
  assertEquals(inserts[0].slug, 'acme-ltda-pesquisa-de-satisfacao')
  assert(/^acme-ltda-pesquisa-de-satisfacao-[0-9a-f]{4}$/.test(String(inserts[1].slug)))
  // `organizations` é consultada pelo próprio id (= org do token), não por org_id.
  assert(everyCallScopedToOrg(fake, TEST_ORG, ['organizations']))
  assert(hasFilter(callsOn(fake, 'organizations')[0], 'eq', 'id', TEST_ORG))
})

Deno.test('POST /forms: slug informado que já existe é 409 (sem retentar); slug gerado esgotado também é 409', async () => {
  const collision: ScriptedResponse = { error: { code: '23505', message: 'duplicate' } }
  const given = ctxFor('POST', '/forms', { tables: { capture_forms: [collision] } }, { body: newFormBody })
  const err = await rejectsWith(findRoute('POST', '/forms').handler(given.ctx), 409, 'conflict')
  assertEquals(err.message, 'Este slug já está em uso. Escolha outro.')
  assertEquals(callsOn(given.fake, 'capture_forms').length, 1)

  const generated = ctxFor(
    'POST',
    '/forms',
    { tables: { organizations: [{ data: { slug: 'acme' } }], capture_forms: [collision, collision, collision, collision] } },
    { body: { title: 'X' } },
  )
  await rejectsWith(findRoute('POST', '/forms').handler(generated.ctx), 409, 'conflict')
})

Deno.test('POST /forms: limite de formulários do plano (trigger FORM_LIMIT_REACHED) vira 402 sem vazar texto interno', async () => {
  const limit: ScriptedResponse = {
    error: { code: 'P0001', message: 'FORM_LIMIT_REACHED', details: 'Plano basico permite no máximo 1 formulário(s).' },
  }
  const { ctx, audits } = ctxFor('POST', '/forms', { tables: { capture_forms: [limit] } }, { body: newFormBody })
  const err = await rejectsWith(findRoute('POST', '/forms').handler(ctx), 402, 'plan_limit_reached')
  assertFalse(err.message.includes('FORM_LIMIT_REACHED'))
  assertEquals(audits.length, 0)
})

Deno.test('POST /forms: erro de banco inesperado vira 500 genérico', async () => {
  const boom: ScriptedResponse = { error: { code: 'XX000', message: 'falha em public.capture_forms (índice interno)' } }
  const { ctx } = ctxFor('POST', '/forms', { tables: { capture_forms: [boom] } }, { body: newFormBody })
  const err = await rejectsWith(findRoute('POST', '/forms').handler(ctx), 500, 'internal_error')
  assertFalse(err.message.includes('capture_forms'))
})

Deno.test('POST /forms: whitelist -- org_id, submit_count, created_by e campo desconhecido são 400', async () => {
  const { ctx, fake } = ctxFor(
    'POST',
    '/forms',
    {},
    { body: { title: 'X', org_id: TEST_ORG, submit_count: 99, created_by: TEST_USER, active_users: 1 } },
  )
  const err = await rejectsWith(findRoute('POST', '/forms').handler(ctx), 400, 'invalid_request')
  const fields = (err.details as Array<{ field: string }>).map((i) => i.field).sort()
  assertEquals(fields, ['active_users', 'created_by', 'org_id', 'submit_count'])
  assertEquals(fake.calls.length, 0)
})

async function fieldIssues(body: Record<string, unknown>): Promise<string[]> {
  const { ctx } = ctxFor('POST', '/forms', {}, { body })
  const err = await rejectsWith(findRoute('POST', '/forms').handler(ctx), 400, 'invalid_request')
  return (err.details as Array<{ field: string }>).map((i) => i.field)
}

Deno.test('POST /forms: regras de campo -- chave reservada, e-mail/telefone só na chave própria, opções, duplicata', async () => {
  const base = { title: 'X' }
  assertEquals(
    await fieldIssues({ ...base, fields: [{ key: 'email', label: 'E-mail', type: 'text' }] }),
    ['fields[0].type'],
  )
  assertEquals(
    await fieldIssues({ ...base, fields: [{ key: 'contato', label: 'Contato', type: 'email' }] }),
    ['fields[0].type'],
  )
  assertEquals(
    await fieldIssues({ ...base, fields: [{ key: 'porte', label: 'Porte', type: 'select' }] }),
    ['fields[0].options'],
  )
  assertEquals(
    await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'text', options: ['x'] }] }),
    ['fields[0].options'],
  )
  assertEquals(
    await fieldIssues({ ...base, fields: [{ key: 'm', label: 'M', type: 'multiple_choice', options: ['a|b'] }] }),
    ['fields[0].options'],
  )
  assertEquals(
    await fieldIssues({
      ...base,
      fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'B', type: 'text' }],
    }),
    ['fields[1].key'],
  )
})

Deno.test('POST /forms: limites por tipo (max_length, scale, multi_select), teto de 30 campos, chave, cor e slug', async () => {
  const base = { title: 'X' }
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'text', max_length: 5001 }] }), ['fields[0].max_length'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'select', options: ['x'], max_length: 10 }] }), ['fields[0].max_length'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'rating', scale: 7 }] }), ['fields[0].scale'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'text', scale: 5 }] }), ['fields[0].scale'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'text', multi_select: true }] }), ['fields[0].multi_select'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a b', label: 'A', type: 'text' }] }), ['fields[0].key'])
  assertEquals(await fieldIssues({ ...base, fields: [{ key: 'a', label: 'A', type: 'file' }] }), ['fields[0].type'])
  assertEquals(await fieldIssues({ ...base, fields: [] }), ['fields'])
  const many = Array.from({ length: 31 }, (_, i) => ({ key: `c${i}`, label: `C${i}`, type: 'text' }))
  assertEquals(await fieldIssues({ ...base, fields: many }), ['fields'])
  assertEquals(await fieldIssues({ ...base, theme_color: 'url(javascript:alert(1))' }), ['theme_color'])
  assertEquals(await fieldIssues({ ...base, slug: 'Slug Inválido' }), ['slug'])
  assertEquals(await fieldIssues({ ...base, redirect_url: 'javascript:alert(1)' }), ['redirect_url'])
  assertEquals(await fieldIssues({ ...base, layout: 'wizard' }), ['layout'])
})

// ─── PATCH /forms/:id ────────────────────────────────────────────────────────

Deno.test('PATCH /forms/:id: UPDATE preso a id+org, subtítulo vazio vira null, redirect_url null é gravado e audita os campos', async () => {
  const { ctx, fake, audits } = ctxFor(
    'PATCH',
    '/forms/x',
    { tables: { capture_forms: [{ data: { ...formRow, title: 'Novo' } }] } },
    { params: { id: FORM_ID }, body: { title: 'Novo', subtitle: '', redirect_url: null, active: false } },
  )
  const res = await findRoute('PATCH', '/forms/:id').handler(ctx)
  assertEquals(res.status, 200)
  const [call] = callsOn(fake, 'capture_forms')
  assert(hasFilter(call, 'eq', 'id', FORM_ID) && hasFilter(call, 'eq', 'org_id', TEST_ORG))
  const patch = call.ops.find((o) => o.op === 'update')?.args[0] as Record<string, unknown>
  assertEquals(patch.subtitle, null)
  assertEquals(patch.redirect_url, null)
  assertEquals(patch.active, false)
  assert(typeof patch.updated_at === 'string')
  assertFalse('org_id' in patch || 'submit_count' in patch || 'slug' in patch)
  assertEquals(audits[0].action, 'form_updated')
  assertEquals(audits[0].metadata, { form_id: FORM_ID, changed_fields: ['title', 'subtitle', 'redirect_url', 'active'] })
})

Deno.test('PATCH /forms/:id: formulário de outra org é 404; corpo vazio e campo proibido são 400; slug em uso é 409', async () => {
  const other = ctxFor('PATCH', '/forms/x', { tables: { capture_forms: [{ data: null }] } }, { params: { id: FORM_ID }, body: { title: 'X' } })
  await rejectsWith(findRoute('PATCH', '/forms/:id').handler(other.ctx), 404, 'not_found')
  assertEquals(other.audits.length, 0)

  const empty = ctxFor('PATCH', '/forms/x', {}, { params: { id: FORM_ID }, body: {} })
  await rejectsWith(findRoute('PATCH', '/forms/:id').handler(empty.ctx), 400, 'invalid_request')

  const forbidden = ctxFor('PATCH', '/forms/x', {}, { params: { id: FORM_ID }, body: { submit_count: 0 } })
  await rejectsWith(findRoute('PATCH', '/forms/:id').handler(forbidden.ctx), 400, 'invalid_request')

  const taken = ctxFor(
    'PATCH',
    '/forms/x',
    { tables: { capture_forms: [{ error: { code: '23505', message: 'duplicate' } }] } },
    { params: { id: FORM_ID }, body: { slug: 'ja-existe' } },
  )
  await rejectsWith(findRoute('PATCH', '/forms/:id').handler(taken.ctx), 409, 'conflict')
})

Deno.test('PATCH /forms/:id: substituir os campos aplica as mesmas regras do POST', async () => {
  const { ctx, fake } = ctxFor(
    'PATCH',
    '/forms/x',
    {},
    { params: { id: FORM_ID }, body: { fields: [{ key: 'porte', label: 'Porte', type: 'select' }] } },
  )
  await rejectsWith(findRoute('PATCH', '/forms/:id').handler(ctx), 400, 'invalid_request')
  assertEquals(fake.calls.length, 0)
})

// ─── DELETE /forms/:id ───────────────────────────────────────────────────────

Deno.test('DELETE /forms/:id: owner/admin exclui, tudo preso à org, e audita', async () => {
  const { ctx, fake, audits } = ctxFor(
    'DELETE',
    '/forms/x',
    { tables: { profiles: [{ data: { role: 'admin' } }], capture_forms: [{ data: { id: FORM_ID, title: 'Fale Conosco' } }, { data: null }] } },
    { params: { id: FORM_ID } },
  )
  const res = await findRoute('DELETE', '/forms/:id').handler(ctx)
  assertEquals(res.data, { id: FORM_ID, deleted: true })
  const del = callsOn(fake, 'capture_forms')[1]
  assert(del.ops.some((o) => o.op === 'delete'))
  assert(hasFilter(del, 'eq', 'id', FORM_ID) && hasFilter(del, 'eq', 'org_id', TEST_ORG))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
  assertEquals(audits.map((a) => a.action), ['form_deleted'])
})

Deno.test('DELETE /forms/:id: membro comum é 403 (como a UI) e nada é apagado; form de outra org é 404', async () => {
  const member = ctxFor('DELETE', '/forms/x', { tables: { profiles: [{ data: { role: 'member' } }] } }, { params: { id: FORM_ID } })
  await rejectsWith(findRoute('DELETE', '/forms/:id').handler(member.ctx), 403, 'forbidden')
  assertEquals(callsOn(member.fake, 'capture_forms').length, 0)

  const other = ctxFor(
    'DELETE',
    '/forms/x',
    { tables: { profiles: [{ data: { role: 'owner' } }], capture_forms: [{ data: null }] } },
    { params: { id: FORM_ID } },
  )
  await rejectsWith(findRoute('DELETE', '/forms/:id').handler(other.ctx), 404, 'not_found')
  assertFalse(callsOn(other.fake, 'capture_forms').some((c) => c.ops.some((o) => o.op === 'delete')))
  assertEquals(other.audits.length, 0)
})

// ─── GET /forms/:id/submissions ──────────────────────────────────────────────

const leadRow = {
  id: LEAD_ID,
  name: 'Maria',
  email: 'maria@acme.com.br',
  phone: '5581984451243',
  status: 'novo',
  custom_fields: { porte: 'Micro', mensagem_formulario: 'Oi' },
  consent_given: true,
  consent_at: '2026-10-01T10:00:00.000Z',
  created_at: '2026-10-01T10:00:00.000Z',
}

Deno.test('GET /forms/:id/submissions: dono do token SEM can_export_leads -> 403 forbidden e NENHUMA consulta', async () => {
  const { ctx, fake } = ctxFor('GET', '/forms/x/submissions', {}, { params: { id: FORM_ID }, canExportLeads: false })
  const err = await rejectsWith(findRoute('GET', '/forms/:id/submissions').handler(ctx), 403, 'forbidden')
  assertEquals((err.details as { required_permission: string }).required_permission, 'can_export_leads')
  assertEquals(fake.calls.length, 0)
})

Deno.test('GET /forms/:id/submissions: leads do formulário na org, sem evidência LGPD', async () => {
  const { ctx, fake } = ctxFor(
    'GET',
    '/forms/x/submissions',
    { tables: { capture_forms: [{ data: { id: FORM_ID } }], leads: [{ data: [leadRow] }] } },
    { params: { id: FORM_ID } },
  )
  const res = await findRoute('GET', '/forms/:id/submissions').handler(ctx)
  const [item] = res.data as Array<Record<string, unknown>>
  assertEquals(item.lead_id, LEAD_ID)
  assertEquals(item.custom_fields, leadRow.custom_fields)
  assertFalse('consent_ip' in item || 'consent_user_agent' in item || 'id' in item)

  const [leads] = callsOn(fake, 'leads')
  assert(hasFilter(leads, 'eq', 'org_id', TEST_ORG) && hasFilter(leads, 'eq', 'source', 'form'))
  assert(hasFilter(leads, 'like', 'source_id', `form_${FORM_ID}_%`))
  // lead anonimizado por LGPD é tratado como inexistente (mesmo recorte de GET /leads; revisão 2026-10-03)
  assert(hasFilter(leads, 'is', 'lgpd_erased_at', null), 'a listagem tem de ignorar lead anonimizado')
  const select = leads.ops.find((o) => o.op === 'select')?.args[0] as string
  assert(!select.includes('*') && !select.includes('consent_ip') && !select.includes('consent_user_agent') && !select.includes('consent_notice_version'))
  assert(everyCallScopedToOrg(fake, TEST_ORG))
})

Deno.test('GET /forms/:id/submissions: formulário de outra org é 404 e NENHUM lead é consultado', async () => {
  const { ctx, fake } = ctxFor(
    'GET',
    '/forms/x/submissions',
    { tables: { capture_forms: [{ data: null }] } },
    { params: { id: FORM_ID } },
  )
  await rejectsWith(findRoute('GET', '/forms/:id/submissions').handler(ctx), 404, 'not_found')
  assertEquals(callsOn(fake, 'leads').length, 0)
})

Deno.test('GET /forms/:id/submissions: paginação por cursor', async () => {
  const rows = [1, 2, 3].map((n) => ({ ...leadRow, id: `55555555-5555-4555-8555-55555555555${n}`, created_at: `2026-10-0${n}T10:00:00.000Z` }))
  const { ctx } = ctxFor(
    'GET',
    '/forms/x/submissions',
    { tables: { capture_forms: [{ data: { id: FORM_ID } }], leads: [{ data: rows }] } },
    { params: { id: FORM_ID }, query: 'limit=2' },
  )
  const res = await findRoute('GET', '/forms/:id/submissions').handler(ctx)
  assertEquals((res.data as unknown[]).length, 2)
  assertEquals(res.meta?.has_more, true)
})

// ─── POST /forms/:slug/submissions ───────────────────────────────────────────

interface FetchCall {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** Intercepta fetch + env; devolve as chamadas feitas e restaura tudo no fim. */
async function withSubmitFunction(
  respond: () => Response | Promise<Response>,
  run: (calls: FetchCall[]) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch
  const calls: FetchCall[] = []
  const envKeys = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'INTERNAL_FUNCTION_TOKEN']
  const saved = envKeys.map((k) => Deno.env.get(k))
  Deno.env.set('SUPABASE_URL', 'http://kong:8000')
  Deno.env.set('SUPABASE_ANON_KEY', 'anon-test-key')
  Deno.env.set('INTERNAL_FUNCTION_TOKEN', 'internal-test-token')
  globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    })
    return Promise.resolve(respond())
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
    envKeys.forEach((k, i) => (saved[i] === undefined ? Deno.env.delete(k) : Deno.env.set(k, saved[i]!)))
  }
}

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const submitBody = { fields: { name: 'Maria', email: 'maria@acme.com.br', nota: '9' }, consent_given: true }
const formOfOrg = { data: { id: FORM_ID, title: 'Fale Conosco', active: true } }

function submitCtx(script: Parameters<typeof makeFakeSb>[0], body: Record<string, unknown> = submitBody, slug = SLUG) {
  return ctxFor('POST', '/forms/x/submissions', script, { params: { slug }, body })
}

Deno.test('POST /forms/:slug/submissions: reusa submit-capture-form com chave de rate limit POR TOKEN e audita', async () => {
  const { ctx, fake, audits } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(
    () => jsonResponse({ ok: true, confirmation_message: 'Obrigado!', redirect_url: null }),
    async (calls) => {
      const res = await findRoute('POST', '/forms/:slug/submissions').handler(ctx)
      assertEquals(res.status, 201)
      assertEquals(res.data, {
        submitted: true,
        form_id: FORM_ID,
        lead_id: null,
        created: null,
        confirmation_message: 'Obrigado!',
        redirect_url: null,
      })

      assertEquals(calls.length, 1)
      assertEquals(calls[0].url, 'http://kong:8000/functions/v1/submit-capture-form')
      assertEquals(calls[0].headers['cf-connecting-ip'], undefined)
      assertEquals(calls[0].headers['Authorization'], 'Bearer anon-test-key')
      assertEquals(calls[0].headers['User-Agent'], 'DizPara-API-v1')
      // session_id por requisição: sem ele o envio pela API não entra em "Envios"/conversão do app
      assertEquals(calls[0].body, { slug: SLUG, fields: submitBody.fields, consent_given: true, session_id: 'api-req_test' })
      assertFalse('_hp' in calls[0].body)
    },
  )
  const [form] = callsOn(fake, 'capture_forms')
  assert(hasFilter(form, 'eq', 'slug', SLUG) && hasFilter(form, 'eq', 'org_id', TEST_ORG))
  assertEquals(audits.map((a) => a.action), ['form_submitted'])
  assertEquals(audits[0].metadata, { form_id: FORM_ID })
})

Deno.test('POST /forms/:slug/submissions: lead_id/created só saem se a função os informar (e lead_id precisa ser UUID)', async () => {
  const { ctx, audits } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(
    () => jsonResponse({ ok: true, lead_id: LEAD_ID, created: true, confirmation_message: null, interno: 'x' }),
    async () => {
      const res = await findRoute('POST', '/forms/:slug/submissions').handler(ctx)
      const data = res.data as Record<string, unknown>
      assertEquals(data.lead_id, LEAD_ID)
      assertEquals(data.created, true)
      assertFalse('interno' in data)
    },
  )
  assertEquals(audits[0].metadata, { form_id: FORM_ID, lead_id: LEAD_ID })

  const bad = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(
    () => jsonResponse({ ok: true, lead_id: "'; drop table leads;--" }),
    async () => {
      const res = await findRoute('POST', '/forms/:slug/submissions').handler(bad.ctx)
      assertEquals((res.data as Record<string, unknown>).lead_id, null)
    },
  )
})

Deno.test('POST /forms/:slug/submissions: slug de OUTRA org (ou inexistente) é 404 e a função NÃO é chamada', async () => {
  const { ctx } = submitCtx({ tables: { capture_forms: [{ data: null }] } }, submitBody, 'form-da-org-b')
  await withSubmitFunction(() => jsonResponse({ ok: true }), async (calls) => {
    await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(ctx), 404, 'not_found')
    assertEquals(calls.length, 0)
  })
})

Deno.test('POST /forms/:slug/submissions: formulário inativo é 422 sem chamar a função', async () => {
  const { ctx } = submitCtx({ tables: { capture_forms: [{ data: { id: FORM_ID, title: 'F', active: false } }] } })
  await withSubmitFunction(() => jsonResponse({ ok: true }), async (calls) => {
    await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(ctx), 422, 'unprocessable')
    assertEquals(calls.length, 0)
  })
})

Deno.test('POST /forms/:slug/submissions: validação -- slug, consent_given, valores não-texto, chave inválida, campo extra (tudo antes de qualquer consulta/chamada)', async () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['Slug Inválido', submitBody, 'slug'],
    [SLUG, { ...submitBody, consent_given: false }, 'consent_given'],
    [SLUG, { fields: submitBody.fields }, 'consent_given'],
    [SLUG, { ...submitBody, fields: { nota: 9 } }, 'fields.nota'],
    [SLUG, { ...submitBody, fields: { 'chave inválida': 'x' } }, 'fields.chave inválida'],
    [SLUG, { ...submitBody, fields: {} }, 'fields'],
    [SLUG, { ...submitBody, fields: { a: 'x'.repeat(20_001) } }, 'fields.a'],
    // NUL é barrado já pelo validador do objeto `fields` (s.json), antes do loop campo a campo.
    [SLUG, { ...submitBody, fields: { a: 'x\u0000y' } }, 'fields'],
    [SLUG, { ...submitBody, org_id: TEST_ORG }, 'org_id'],
    [SLUG, { ...submitBody, _hp: 'bot' }, '_hp'],
  ]
  await withSubmitFunction(() => jsonResponse({ ok: true }), async (calls) => {
    for (const [slug, body, expectedField] of cases) {
      const { ctx, fake } = submitCtx({}, body, slug)
      const err = await assertRejects(() => findRoute('POST', '/forms/:slug/submissions').handler(ctx), ApiError)
      assertEquals(err.status, 400, `caso ${expectedField}`)
      // Erros de schema trazem `details` por campo; os de regra de negócio (slug, consent_given=false) só mensagem.
      const details = (err.details ?? []) as Array<{ field: string }>
      assert(
        details.some((i) => i.field === expectedField) || err.message.includes(expectedField) || err.message.includes('Slug'),
        `caso ${expectedField}`,
      )
      assertEquals(fake.calls.length, 0)
    }
    assertEquals(calls.length, 0)
  })
})

Deno.test('POST /forms/:slug/submissions: erros da função -- 400 (mensagem nossa), 429, 413, 404, 5xx', async () => {
  const run = async (status: number, body: unknown): Promise<ApiError> => {
    const { ctx } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
    let captured: ApiError | undefined
    await withSubmitFunction(() => jsonResponse(body, status), async () => {
      captured = await assertRejects(() => findRoute('POST', '/forms/:slug/submissions').handler(ctx), ApiError)
    })
    return captured!
  }

  const invalid = await run(400, { error: 'Nome é obrigatório' })
  assertEquals([invalid.status, invalid.code, invalid.message], [400, 'invalid_request', 'Nome é obrigatório'])

  const limited = await run(429, { error: 'Muitas solicitações. Aguarde um minuto e tente novamente.' })
  assertEquals([limited.status, limited.code], [429, 'rate_limited'])
  assertEquals(limited.headers?.['Retry-After'], '60')

  assertEquals((await run(413, { error: 'Payload muito grande' })).code, 'payload_too_large')
  assertEquals((await run(404, { error: 'Formulário não encontrado' })).code, 'not_found')
  const inactive = await run(403, { error: 'Formulário inativo' })
  assertEquals([inactive.status, inactive.code], [422, 'unprocessable'])

  const internal = await run(500, { error: 'duplicate key value violates "leads_org_source_dedup"' })
  assertEquals([internal.status, internal.code], [503, 'upstream_error'])
  assertFalse(internal.message.includes('leads_org_source_dedup'))
})

Deno.test('POST /forms/:slug/submissions: 503 por base de leads cheia (migration 296) vira 402; sem cap atingido vira 503', async () => {
  const full = submitCtx({
    tables: { capture_forms: [formOfOrg], organizations: [{ data: { leads_storage_cap: 100, leads_stored: 100 } }] },
  })
  await withSubmitFunction(() => jsonResponse({ error: 'Não foi possível processar' }, 503), async () => {
    const err = await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(full.ctx), 402, 'plan_limit_reached')
    assertEquals((err.details as { limit: string }).limit, 'leads_storage')
  })
  assert(everyCallScopedToOrg(full.fake, TEST_ORG, ['organizations']))
  assert(hasFilter(callsOn(full.fake, 'organizations')[0], 'eq', 'id', TEST_ORG))
  assertEquals(full.audits.length, 0)

  const room = submitCtx({
    tables: { capture_forms: [formOfOrg], organizations: [{ data: { leads_storage_cap: 100, leads_stored: 10 } }] },
  })
  await withSubmitFunction(() => jsonResponse({ error: 'x' }, 503), async () => {
    await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(room.ctx), 503, 'upstream_error')
  })
})

Deno.test('POST /forms/:slug/submissions: timeout da função -> 202 processing (NÃO erro: a chave fica gravada e o retry não dispara automação/webhook de novo)', async () => {
  for (const name of ['TimeoutError', 'AbortError']) {
    const { ctx, audits } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
    await withSubmitFunction(
      () => Promise.reject(new DOMException('The signal has been aborted', name)) as unknown as Response,
      async () => {
        const res = await findRoute('POST', '/forms/:slug/submissions').handler(ctx)
        assertEquals(res.status, 202)
        const data = res.data as Record<string, unknown>
        assertEquals(data.submitted, false)
        assertEquals(data.status, 'processing')
        assertEquals(data.form_id, FORM_ID)
        assert(String(data.message).includes('Não repita'))
      },
    )
    assertEquals(audits.map((a) => a.action), ['form_submitted'])
    assertEquals(audits[0].metadata?.timed_out, true)
  }
})

Deno.test('POST /forms/:slug/submissions: falha de rede que NÃO é timeout continua 503 (a função nem chegou a rodar)', async () => {
  const { ctx } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(
    () => Promise.reject(new TypeError('connection refused')) as unknown as Response,
    async () => {
      await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(ctx), 503, 'upstream_error')
    },
  )
})

Deno.test('POST /forms/:slug/submissions: falha de rede para a função é 503 e não audita; resposta 200 sem ok:true também não conta', async () => {
  const net = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  const original = globalThis.fetch
  globalThis.fetch = (() => Promise.reject(new Error('connection refused'))) as typeof fetch
  try {
    await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(net.ctx), 503, 'upstream_error')
  } finally {
    globalThis.fetch = original
  }
  assertEquals(net.audits.length, 0)

  // O honeypot da função devolve {ok:true}; qualquer 200 sem ok:true NÃO é sucesso (e é AMBÍGUO: ver o teste abaixo).
  const odd = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(() => jsonResponse({ algo: 'inesperado' }), async () => {
    const res = await findRoute('POST', '/forms/:slug/submissions').handler(odd.ctx)
    assertEquals(res.status, 202)
    assertEquals((res.data as Record<string, unknown>).submitted, false)
  })
})

// ─── resposta AMBÍGUA (revisão independente 2026-10-03) ──────────────────────────────────────────────────────
// Se a função pode ter rodado (conexão caída no meio, 5xx do Kong/runtime sem {error}, 200 ilegível), devolver 5xx libera a
// Idempotency-Key e o retry reexecuta `form_submitted` (a dedup reaproveita o lead, mas automação/notificação/webhook disparam
// de novo). 202 grava a chave. Só "conexão recusada"/DNS (a função nem recebeu o pedido) continua 503.

Deno.test('POST /forms/:slug/submissions: conexão caída no meio e 200 sem ok => 202 processing (a função pode ter rodado), sem consultar o ledger', async () => {
  const cases: Array<[string, () => Response]> = [
    ['conexão fechada no meio', () => Promise.reject(new TypeError('connection closed before message completed')) as unknown as Response],
    ['200 sem ok:true', () => jsonResponse({ algo: 'inesperado' })],
  ]
  for (const [label, respond] of cases) {
    const { ctx, audits, fake } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
    await withSubmitFunction(respond, async () => {
      const res = await findRoute('POST', '/forms/:slug/submissions').handler(ctx)
      assertEquals(res.status, 202, label)
      const data = res.data as Record<string, unknown>
      assertEquals([data.submitted, data.status, data.lead_id], [false, 'processing', null], label)
      assert(String(data.message).includes('Não repita'), label)
    })
    assertEquals(audits.map((a) => a.action), ['form_submitted'], label)
    assertEquals(audits[0].metadata?.ambiguous, true, label)
    assertEquals(callsOn(fake, 'form_events').length, 0, `${label}: não precisa do ledger`)
  }
})

// 5xx SEM {error} (Kong/runtime, ex.: "worker boot error"): a função pode NEM TER RODADO. O ledger decide: a submit-capture-form
// grava `form_events` (submit, session_id `api-<request_id>`) DEPOIS do lead e das automações, inclusive para lead deduplicado.
// Com evento = rodou até o fim => 202; sem evento = não rodou => 503 (repetir é seguro) em vez de 202 que gravaria a chave
// e perderia a resposta em silêncio.
Deno.test('POST /forms/:slug/submissions: 5xx do Kong/runtime sem {error} consulta o ledger: com evento 202, sem evento 503', async () => {
  const gateways: Array<[string, () => Response]> = [
    ['502 do Kong', () => new Response('<html>Bad Gateway</html>', { status: 502 })],
    ['546 do runtime', () => new Response('worker limit', { status: 546 })],
    ['500 sem {error}', () => jsonResponse({ msg: 'worker boot error' }, 500)],
  ]
  for (const [label, respond] of gateways) {
    const ran = submitCtx({ tables: { capture_forms: [formOfOrg], form_events: [{ data: [{ id: 'ev1' }] }] } })
    await withSubmitFunction(respond, async () => {
      const res = await findRoute('POST', '/forms/:slug/submissions').handler(ran.ctx)
      assertEquals(res.status, 202, `${label}: evento gravado => rodou`)
    })
    assertEquals(ran.audits[0]?.metadata?.ambiguous, true, label)
    // a consulta é escopada pela org e pela sessão desta requisição
    const [q] = callsOn(ran.fake, 'form_events')
    assert(hasFilter(q, 'eq', 'org_id', TEST_ORG) && hasFilter(q, 'eq', 'form_id', FORM_ID), label)
    assert(q.ops.some((o) => o.op === 'eq' && o.args[0] === 'session_id' && String(o.args[1]).startsWith('api-')), label)

    const notRun = submitCtx({ tables: { capture_forms: [formOfOrg], form_events: [{ data: [] }] } })
    await withSubmitFunction(respond, async () => {
      await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(notRun.ctx), 503, 'upstream_error')
    })
    assertEquals(notRun.audits.length, 0, `${label}: sem evento não audita nem grava chave de sucesso`)
  }
  // ledger ilegível: na dúvida trata como "rodou" (errar para esse lado só custa um 202; o outro custaria automação em dobro)
  const broken = submitCtx({ tables: { capture_forms: [formOfOrg], form_events: [{ error: { message: 'boom' } }] } })
  await withSubmitFunction(() => new Response('bad gateway', { status: 502 }), async () => {
    const res = await findRoute('POST', '/forms/:slug/submissions').handler(broken.ctx)
    assertEquals(res.status, 202)
  })
})

Deno.test('POST /forms/:slug/submissions: conexão recusada/DNS (a função nem recebeu o pedido) e erro COM {error} continuam 5xx (repetir é seguro)', async () => {
  for (const message of [
    'connection refused',
    'error trying to connect: dns error: failed to lookup address information',
    'error sending request for url (http://kong:8000/functions/v1/submit-capture-form): client error (Connect): tcp connect error: No route to host (os error 113)',
    'error sending request for url (http://kong:8000/x): client error (Connect): tcp connect error: Network is unreachable (os error 101)',
  ]) {
    const { ctx, audits } = submitCtx({ tables: { capture_forms: [formOfOrg] } })
    await withSubmitFunction(() => Promise.reject(new TypeError(message)) as unknown as Response, async () => {
      await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(ctx), 503, 'upstream_error')
    })
    assertEquals(audits.length, 0, message)
  }
  // a função respondeu 500 COM {error:string}: ela mesma falhou e já tratou o estado (não é ambíguo)
  const known = submitCtx({ tables: { capture_forms: [formOfOrg] } })
  await withSubmitFunction(() => jsonResponse({ error: 'falhou' }, 500), async () => {
    await rejectsWith(findRoute('POST', '/forms/:slug/submissions').handler(known.ctx), 503, 'upstream_error')
  })
})

// Garante que o tipo de retorno dos handlers segue o contrato do framework.
Deno.test('forms: todos os handlers devolvem ApiResult com status 2xx no caminho feliz de leitura', async () => {
  const fake: FakeSb = makeFakeSb({ tables: { capture_forms: [{ data: [] }] } })
  const { ctx } = makeTestContext({ fake, scopes: ['forms:read'] })
  const res: ApiResult = await findRoute('GET', '/forms').handler(ctx)
  assert(res.status >= 200 && res.status < 300)
})
