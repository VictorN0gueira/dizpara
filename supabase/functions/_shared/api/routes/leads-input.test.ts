// Testes das regras PURAS de entrada das rotas de leads (sem banco): schemas,
// normalização, busca, duplicata, campos personalizados e tags.
//
// Rodar com: deno test --allow-env --allow-read _shared/api/routes/leads-input.test.ts

import { assert, assertEquals, assertFalse, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { ApiError } from '../types.ts'
import { photoObjectPath } from './leads-db.ts'
import {
  addTagsSchema,
  applyCustomFieldChanges,
  blankStringsToNull,
  buildSearchOrFilter,
  createLeadSchema,
  type CustomFieldDef,
  formatCnpj,
  formatNoteEntry,
  isQueryableDomain,
  listQuerySchema,
  normalizeDomain,
  normalizePhoneDigits,
  replaceTagsSchema,
  sanitizeSearchTerm,
  scoreSchema,
  tagContainsLiteral,
  tagsAdded,
  tagsMissingFrom,
  tagsRemoved,
  toLeadColumns,
  uniqueTagsCI,
  updateLeadSchema,
  validateCustomFields,
} from './leads-input.ts'

function fieldsOf(fn: () => unknown): string[] {
  try {
    fn()
  } catch (e) {
    if (e instanceof ApiError) return ((e.details as Array<{ field: string }>) ?? []).map((d) => d.field)
    throw e
  }
  throw new Error('esperava ApiError')
}

// ─── schemas ─────────────────────────────────────────────────────────────────

Deno.test('createLeadSchema: aceita o corpo mínimo e normaliza espaços', () => {
  assertEquals(createLeadSchema.parse({ name: '  Acme  ' }), { name: 'Acme' })
})

Deno.test('createLeadSchema: WHITELIST -- org_id, created_by, source, lead_score, unsubscribed_* são recusados', () => {
  const fields = fieldsOf(() =>
    createLeadSchema.parse({
      name: 'x', org_id: 'a', created_by: 'b', source: 'api', source_id: 'c', lead_score: 99,
      unsubscribed_email: true, consent_given: true, lgpd_erased_at: null, is_favorite: true,
    })
  )
  for (const f of ['org_id', 'created_by', 'source', 'source_id', 'lead_score', 'unsubscribed_email', 'consent_given', 'lgpd_erased_at', 'is_favorite']) {
    assert(fields.includes(f), `${f} deveria ser rejeitado`)
  }
})

Deno.test('createLeadSchema: formatos inválidos (e-mail, telefone, UF, CNPJ, nota, site, tag com vírgula)', () => {
  const fields = fieldsOf(() =>
    createLeadSchema.parse({
      name: 'x', email: 'sem-arroba', phone: 'abc', state: 'SPX', cnpj: '123', rating: 7,
      website: 'ftp://x.com', tags: ['ok', 'a,b'], notes: 'n'.repeat(2001), status: 'Em Contato',
    })
  )
  for (const f of ['email', 'phone', 'state', 'cnpj', 'rating', 'website', 'tags[1]', 'notes', 'status']) {
    assert(fields.includes(f), `${f} deveria ser rejeitado (veio: ${fields.join(',')})`)
  }
})

Deno.test('createLeadSchema: telefones comuns passam (8 a 15 dígitos, com máscara)', () => {
  for (const phone of ['(11) 99999-9999', '+55 11 99999-9999', '1133334444', '0800 123 4567']) {
    assertEquals(createLeadSchema.parse({ name: 'x', phone }).phone, phone)
  }
  for (const phone of ['1234567', '1234567890123456', '11 9999-9999 ramal 5']) {
    assert(fieldsOf(() => createLeadSchema.parse({ name: 'x', phone })).includes('phone'), phone)
  }
})

Deno.test('createLeadSchema: nome obrigatório e sem caractere de controle (NUL derrubaria o INSERT)', () => {
  assertEquals(fieldsOf(() => createLeadSchema.parse({})), ['name'])
  assertEquals(fieldsOf(() => createLeadSchema.parse({ name: '   ' })), ['name'])
  assertEquals(fieldsOf(() => createLeadSchema.parse({ name: 'a\u0000b' })), ['name'])
})

Deno.test('updateLeadSchema: aceita is_favorite e nome opcional; null em nome não', () => {
  assertEquals(updateLeadSchema.parse({ is_favorite: true }), { is_favorite: true })
  assertEquals(fieldsOf(() => updateLeadSchema.parse({ name: null })), ['name'])
  assertEquals(updateLeadSchema.parse({ email: null }), { email: null })
})

Deno.test('listQuerySchema: coerce de booleanos, datas normalizadas e parâmetro desconhecido é 400', () => {
  const parsed = listQuerySchema.parse({
    is_favorite: 'true', whatsapp_valid: 'false', created_after: '2026-01-01T00:00:00Z', q: 'acme',
  })
  assertEquals(parsed.is_favorite, true)
  assertEquals(parsed.whatsapp_valid, false)
  assertEquals(parsed.created_after, '2026-01-01T00:00:00.000Z')
  assertEquals(fieldsOf(() => listQuerySchema.parse({ org_id: 'x' })), ['org_id'])
  assertEquals(fieldsOf(() => listQuerySchema.parse({ is_favorite: 'talvez' })), ['is_favorite'])
  assertEquals(fieldsOf(() => listQuerySchema.parse({ assigned_to: 'nao-uuid' })), ['assigned_to'])
  assertEquals(fieldsOf(() => listQuerySchema.parse({ status: 'a b' })), ['status'])
})

Deno.test('scoreSchema: operações e limites (delta 0..100 inteiro)', () => {
  assertEquals(scoreSchema.parse({ operation: 'set', delta: 80 }), { operation: 'set', delta: 80 })
  assertEquals(fieldsOf(() => scoreSchema.parse({ operation: 'multiply', delta: 1 })), ['operation'])
  assertEquals(fieldsOf(() => scoreSchema.parse({ operation: 'set', delta: -1 })), ['delta'])
  assertEquals(fieldsOf(() => scoreSchema.parse({ operation: 'set', delta: 101 })), ['delta'])
  assertEquals(fieldsOf(() => scoreSchema.parse({ operation: 'set', delta: 1.5 })), ['delta'])
})

Deno.test('addTagsSchema / replaceTagsSchema: tag única, lista, teto e vírgula', () => {
  assertEquals(addTagsSchema.parse({ tag: 'vip' }), { tag: 'vip' })
  assertEquals(fieldsOf(() => addTagsSchema.parse({ tags: [] })), ['tags'])
  assertEquals(fieldsOf(() => addTagsSchema.parse({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })), ['tags'])
  assertEquals(fieldsOf(() => addTagsSchema.parse({ tag: 'a,b' })), ['tag'])
  assertEquals(replaceTagsSchema.parse({ tags: [] }), { tags: [] })
  assertEquals(fieldsOf(() => replaceTagsSchema.parse({ tags: 'vip' })), ['tags'])
})

// ─── normalização ────────────────────────────────────────────────────────────

Deno.test('blankStringsToNull: "" vira null só nos campos de texto (como a UI), sem mutar a entrada', () => {
  const input = { name: '', email: '', phone: '  ', notes: '', tags: [], status: '' }
  const out = blankStringsToNull(input)
  assertEquals(out.email, null)
  assertEquals(out.phone, null)
  assertEquals(out.notes, null)
  assertEquals(out.name, '') // name continua inválido (a validação reclama)
  assertEquals(out.status, '') // status continua inválido
  assertEquals(input.email, '') // entrada intacta
})

Deno.test('formatCnpj: 14 dígitos viram a máscara gravada pela UI; já mascarado é preservado', () => {
  assertEquals(formatCnpj('12345678000190'), '12.345.678/0001-90')
  assertEquals(formatCnpj('12.345.678/0001-90'), '12.345.678/0001-90')
})

Deno.test('toLeadColumns: só as colunas enviadas; UF em maiúsculas; CNPJ mascarado; nada de org_id/created_by', () => {
  assertEquals(toLeadColumns({}), {})
  assertEquals(
    toLeadColumns({ name: 'A', state: 'sp', cnpj: '12345678000190', rating: null, assigned_to: null }),
    { name: 'A', state: 'SP', cnpj: '12.345.678/0001-90', rating: null, assigned_to: null },
  )
  const keys = Object.keys(toLeadColumns({ name: 'A', status: 'novo', tags: ['x'], notes: 'n' }))
  assertFalse(keys.includes('status') || keys.includes('tags')) // tratados pelo handler
  assertFalse(keys.includes('org_id') || keys.includes('created_by') || keys.includes('lead_score'))
})

Deno.test('formatNoteEntry: "[dd/mm/aaaa, hh:mm] texto" em America/Sao_Paulo (igual à automação)', () => {
  // 2026-10-02T17:30:00Z = 14:30 em Brasília (UTC-3)
  const entry = formatNoteEntry('Ligar amanhã', new Date('2026-10-02T17:30:00Z'))
  assert(/^\[02\/10\/2026,? 14:30\] Ligar amanhã$/.test(entry), entry)
})

// ─── tags ────────────────────────────────────────────────────────────────────

Deno.test('uniqueTagsCI / tagsMissingFrom: ignora maiúsculas como o TagPicker, mantém a 1ª grafia', () => {
  assertEquals(uniqueTagsCI(['vip', 'VIP', 'b', 'B', 'c']), ['vip', 'b', 'c'])
  assertEquals(tagsMissingFrom(['VIP'], ['vip', 'novo', 'NOVO']), ['novo'])
  assertEquals(tagsMissingFrom([], []), [])
})

Deno.test('tagsAdded / tagsRemoved: diferença EXATA (o que o banco enxerga), sem mutar', () => {
  const before = ['vip', 'a']
  assertEquals(tagsAdded(before, ['VIP', 'a']), ['VIP'])
  assertEquals(tagsRemoved(before, ['VIP', 'a']), ['vip'])
  assertEquals(before, ['vip', 'a'])
})

Deno.test('tagContainsLiteral: elemento entre aspas, com escape de barra e aspas', () => {
  assertEquals(tagContainsLiteral('vip'), '{"vip"}')
  assertEquals(tagContainsLiteral('a b,c'), '{"a b,c"}')
  assertEquals(tagContainsLiteral('x"}'), '{"x\\"}"}')
  assertEquals(tagContainsLiteral('a\\b'), '{"a\\\\b"}')
})

// ─── busca ───────────────────────────────────────────────────────────────────

Deno.test('sanitizeSearchTerm: remove a gramática do PostgREST, colapsa espaços e limita a 100', () => {
  assertEquals(sanitizeSearchTerm('Silva, (Souza)*'), 'Silva Souza')
  assertEquals(sanitizeSearchTerm('a"b\\c'), 'a b c')
  assertEquals(sanitizeSearchTerm(',,()'), '')
  assertEquals(sanitizeSearchTerm('x'.repeat(300)).length, 100)
})

Deno.test('buildSearchOrFilter: 3 condições entre aspas; 4ª (phone_digits) só com >= 4 dígitos; % e _ literais', () => {
  const plain = buildSearchOrFilter('acme')
  assertEquals(plain, 'name.ilike."%acme%",email.ilike."%acme%",phone.ilike."%acme%"')

  const withDigits = buildSearchOrFilter('11 99999')
  assert(withDigits.endsWith('phone_digits.ilike."%1199999%"'))

  const shortDigits = buildSearchOrFilter('ab 12')
  assertFalse(shortDigits.includes('phone_digits'))

  // "50%" e "a_b" são literais: `\%` e `\_` no LIKE, depois barra dobrada na gramática.
  assertEquals(buildSearchOrFilter('50%').split(',')[0], 'name.ilike."%50\\\\%%"')
  assert(buildSearchOrFilter('a_b').includes('"%a\\\\_b%"'))
})

Deno.test('buildSearchOrFilter: termo sanitizado nunca injeta condição nem fecha parêntese', () => {
  const filter = buildSearchOrFilter(sanitizeSearchTerm('x),org_id.neq.zzz,(y'))
  assertEquals(filter.split(',').length, 3) // só as 3 condições nossas
  assertFalse(/[()*]/.test(filter))
})

// ─── duplicata ───────────────────────────────────────────────────────────────

Deno.test('normalizeDomain: mesma normalização do regexp_replace de find_existing_duplicate_keys', () => {
  assertEquals(normalizeDomain('https://www.Acme.com.br/contato?x=1'), 'acme.com.br')
  assertEquals(normalizeDomain('http://acme.com.br'), 'acme.com.br')
  assertEquals(normalizeDomain('acme.com.br/'), 'acme.com.br')
  assertEquals(normalizePhoneDigits('(11) 99999-9999'), '11999999999')
})

Deno.test('isQueryableDomain: só alfabeto de hostname (sem _ % aspas) e com ponto', () => {
  assert(isQueryableDomain('acme.com.br'))
  assertFalse(isQueryableDomain(''))
  assertFalse(isQueryableDomain('localhost'))
  assertFalse(isQueryableDomain('a_b.com'))
  assertFalse(isQueryableDomain('a%b.com'))
  assertFalse(isQueryableDomain('a"b.com'))
})

// ─── campos personalizados ───────────────────────────────────────────────────

const DEFS: CustomFieldDef[] = [
  { key: 'segmento', field_type: 'select', options: ['varejo', 'servicos'] },
  { key: 'porte', field_type: 'number', options: null },
  { key: 'vip', field_type: 'boolean', options: null },
  { key: 'fundacao', field_type: 'date', options: null },
  { key: 'obs', field_type: 'text', options: null },
]

Deno.test('validateCustomFields: valores válidos de cada tipo; ""/null remove a chave', () => {
  const out = validateCustomFields(
    { segmento: 'varejo', porte: 3, vip: true, fundacao: '2020-02-29', obs: 'ok' },
    DEFS,
  )
  assertEquals(out.set, { segmento: 'varejo', porte: 3, vip: true, fundacao: '2020-02-29', obs: 'ok' })
  const removal = validateCustomFields({ obs: '', porte: null }, DEFS)
  assertEquals(removal.remove.sort(), ['obs', 'porte'])
  assertEquals(removal.set, {})
})

Deno.test('validateCustomFields: chave não definida na org e tipos errados são 400 com o caminho do campo', () => {
  const fields = fieldsOf(() =>
    validateCustomFields(
      { inexistente: 'x', porte: '3', vip: 'true', fundacao: '2021-02-30', segmento: 'outro', obs: 5 },
      DEFS,
    )
  )
  assertEquals(
    fields.sort(),
    ['custom_fields.fundacao', 'custom_fields.inexistente', 'custom_fields.obs', 'custom_fields.porte', 'custom_fields.segmento', 'custom_fields.vip'],
  )
})

Deno.test('applyCustomFieldChanges: merge sem mutar o objeto original', () => {
  const current = { a: 1, b: 2 }
  const next = applyCustomFieldChanges(current, { set: { c: 'x', a: 9 }, remove: ['b'] })
  assertEquals(next, { a: 9, c: 'x' })
  assertEquals(current, { a: 1, b: 2 })
  assertThrows(() => validateCustomFields({ x: 1 }, []), ApiError)
})

// ─── foto ────────────────────────────────────────────────────────────────────

Deno.test('photoObjectPath: extrai o caminho no bucket de URL assinada ou pública (mesma lógica da UI)', () => {
  assertEquals(photoObjectPath('https://h/storage/v1/object/sign/lead-photos/org1/a.jpg?token=abc'), 'org1/a.jpg')
  assertEquals(photoObjectPath('https://h/storage/v1/object/public/lead-photos/org1/a.jpg'), 'org1/a.jpg')
  assertEquals(photoObjectPath('https://lh3.googleusercontent.com/foto'), null)
  assertEquals(photoObjectPath(null), null)
  assertEquals(photoObjectPath('https://h/lead-photos/'), null)
})
