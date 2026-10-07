// Task 28 do plano BSUID: exportação LGPD (export-user-data) inclui as colunas de
// contato por BSUID e as identidades. Regra de ouro: o export NUNCA regride -- se
// a migration 602 ainda não existe no banco, as mensagens saem como sempre.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { fetchIdentitiesForExport, fetchMessagesForExport, MESSAGE_COLUMNS, MESSAGE_COLUMNS_LEGACY } from './lgpd-export.ts'

interface Call { table: string; columns: string; filters: Record<string, unknown>; order?: string; limit?: number }

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>

// `failWhen`: decide, pela lista de colunas pedida, se a consulta devolve erro (simula coluna inexistente).
function fakeClient(rows: Record<string, Row[]>, failWhen?: (table: string, columns: string) => { message: string; code?: string } | null) {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      return {
        select(columns: string) {
          const call: Call = { table, columns, filters: {} }
          calls.push(call)
          // deno-lint-ignore no-explicit-any
          const chain: any = {
            eq: (c: string, v: unknown) => { call.filters[c] = v; return chain },
            order: (c: string) => { call.order = c; return chain },
            limit: (n: number) => { call.limit = n; return chain },
            // deno-lint-ignore no-explicit-any
            then: (resolve: (v: any) => unknown, reject?: (e: unknown) => unknown) => {
              const error = failWhen?.(table, columns) ?? null
              const data = error ? null : (rows[table] ?? []).filter(r => Object.entries(call.filters).every(([k, v]) => r[k] === v))
              return Promise.resolve({ data, error }).then(resolve, reject)
            },
          }
          return chain
        },
      }
    },
  }
  return { client, calls }
}

Deno.test('fetchMessagesForExport - pede as colunas de BSUID além das de sempre', async () => {
  const { client, calls } = fakeClient({ whatsapp_messages: [{ org_id: 'org-1', id: 'm1', phone: null, contact_bsuid: 'US.X0000000001' }] })
  const { data, error } = await fetchMessagesForExport(client, 'org-1', 10_000)
  assertEquals(error, null)
  assertEquals(data?.length, 1)
  assertEquals(calls.length, 1)
  assertEquals(calls[0].columns, MESSAGE_COLUMNS)
  assertEquals(calls[0].columns.includes('contact_bsuid'), true)
  assertEquals(calls[0].columns.includes('contact_parent_bsuid'), true)
  assertEquals(calls[0].filters, { org_id: 'org-1' })
  assertEquals(calls[0].limit, 10_000)
})

Deno.test('fetchMessagesForExport - as colunas legadas são exatamente as que o export já pedia (sem regressão)', () => {
  assertEquals(MESSAGE_COLUMNS_LEGACY, 'id, lead_id, phone, direction, body, media_url, media_type, status, sent_at, created_at')
  for (const column of MESSAGE_COLUMNS_LEGACY.split(', ')) assertEquals(MESSAGE_COLUMNS.split(', ').includes(column), true)
})

Deno.test('fetchMessagesForExport - schema ainda sem a migration 602 (coluna inexistente): refaz a consulta COM as colunas legadas', async () => {
  const { client, calls } = fakeClient(
    { whatsapp_messages: [{ org_id: 'org-1', id: 'm1', phone: '5581999990001' }] },
    (_t, columns) => (columns.includes('contact_bsuid') ? { message: 'column whatsapp_messages.contact_bsuid does not exist', code: '42703' } : null),
  )
  const warns: string[] = []
  const original = console.warn
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')) }
  try {
    const { data, error } = await fetchMessagesForExport(client, 'org-1', 10_000)
    assertEquals(error, null)
    assertEquals(data?.length, 1)
  } finally {
    console.warn = original
  }
  assertEquals(calls.map(c => c.columns), [MESSAGE_COLUMNS, MESSAGE_COLUMNS_LEGACY])
  assertEquals(warns.length > 0, true)
})

Deno.test('fetchMessagesForExport - erro que NÃO é de coluna (ex.: permissão) também tenta o legado e devolve o erro se falhar de novo', async () => {
  const { client, calls } = fakeClient({}, () => ({ message: 'permission denied', code: '42501' }))
  const original = console.warn
  console.warn = () => {}
  try {
    const { data, error } = await fetchMessagesForExport(client, 'org-1', 10)
    assertEquals(data, null)
    assertEquals(error?.code, '42501')
  } finally {
    console.warn = original
  }
  assertEquals(calls.length, 2)
})

Deno.test('fetchIdentitiesForExport - só a org pedida, com as colunas de identidade e SEM nenhum dado de outra org', async () => {
  const { client, calls } = fakeClient({
    lead_whatsapp_identities: [
      { org_id: 'org-1', lead_id: 'lead-1', bsuid: 'US.AAAA0000000001', username: 'maria', linked_via: 'inbound' },
      { org_id: 'org-2', lead_id: 'lead-9', bsuid: 'US.ZZZZ0000000009', username: 'outra', linked_via: 'inbound' },
    ],
  })
  const { data, error } = await fetchIdentitiesForExport(client, 'org-1', 10_000)
  assertEquals(error, null)
  assertEquals(data?.map(r => r.bsuid), ['US.AAAA0000000001'])
  assertEquals(calls[0].filters, { org_id: 'org-1' })
  for (const column of ['lead_id', 'bsuid', 'parent_bsuid', 'username', 'waba_id', 'linked_via', 'first_seen_at', 'last_seen_at', 'superseded_at']) {
    assertEquals(calls[0].columns.split(', ').includes(column), true, `coluna ${column}`)
  }
})

Deno.test('fetchIdentitiesForExport - tabela inexistente (migration 602 não aplicada): devolve lista vazia e o erro, sem lançar', async () => {
  const { client } = fakeClient({}, () => ({ message: 'relation "public.lead_whatsapp_identities" does not exist', code: '42P01' }))
  const { data, error } = await fetchIdentitiesForExport(client, 'org-1', 10_000)
  assertEquals(data, [])
  assertEquals(error?.code, '42P01')
})
