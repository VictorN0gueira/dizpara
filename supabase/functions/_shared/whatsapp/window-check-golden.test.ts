// Golden do FORMATO das consultas da janela de 24h (Task 2 do plano BSUID).
//
// window-check.test.ts cobre o resultado (dentro/fora/fail-open) mas o fake
// dele descarta a tabela e os filtros. Aqui cada consulta é gravada por
// inteiro -- tabela, colunas, filtros NA ORDEM, ordenação, limite -- para que
// a Task 19 (BSUID como 3º passo, só quando não há telefone) não consiga
// alterar o caminho por telefone: 1º por `phone`, 2º por `lead_id`, e nunca
// o 2º quando o 1º achou.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

type Op = unknown[]
interface RecordedQuery { table: string; ops: Op[] }

function recordingSupabase(results: Array<{ data: unknown; error: unknown }>) {
  const queries: RecordedQuery[] = []
  const client = {
    from(table: string) {
      const q: RecordedQuery = { table, ops: [] }
      queries.push(q)
      // deno-lint-ignore no-explicit-any
      const chain: any = {
        select: (cols: string) => { q.ops.push(['select', cols]); return chain },
        eq: (col: string, val: unknown) => { q.ops.push(['eq', col, val]); return chain },
        order: (col: string, opts: unknown) => { q.ops.push(['order', col, opts]); return chain },
        limit: (n: number) => { q.ops.push(['limit', n]); return chain },
        maybeSingle: async () => { q.ops.push(['maybeSingle']); return results.shift() ?? { data: null, error: null } },
      }
      return chain
    },
  }
  return { client, queries }
}

const RECENT = () => new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()

const PHONE_QUERY: RecordedQuery = {
  table: 'whatsapp_messages',
  ops: [
    ['select', 'sent_at'],
    ['eq', 'instance_id', 'inst1'],
    ['eq', 'direction', 'inbound'],
    ['eq', 'phone', '5581999999999'],
    ['order', 'sent_at', { ascending: false }],
    ['limit', 1],
    ['maybeSingle'],
  ],
}

const LEAD_QUERY: RecordedQuery = {
  table: 'whatsapp_messages',
  ops: [
    ['select', 'sent_at'],
    ['eq', 'instance_id', 'inst1'],
    ['eq', 'direction', 'inbound'],
    ['eq', 'lead_id', 'lead-1'],
    ['order', 'sent_at', { ascending: false }],
    ['limit', 1],
    ['maybeSingle'],
  ],
}

Deno.test('golden janela 24h - achou por telefone: UMA consulta, com estes filtros nesta ordem', async () => {
  const { client, queries } = recordingSupabase([{ data: { sent_at: RECENT() }, error: null }])
  assertEquals(await isWithin24hWindow(client, 'inst1', '5581999999999', 'lead-1'), true)
  assertEquals(queries, [PHONE_QUERY])
})

Deno.test('golden janela 24h - telefone vazio + leadId: 1ª por telefone, 2ª por lead_id (nesta ordem)', async () => {
  const { client, queries } = recordingSupabase([
    { data: null, error: null },
    { data: { sent_at: RECENT() }, error: null },
  ])
  assertEquals(await isWithin24hWindow(client, 'inst1', '5581999999999', 'lead-1'), true)
  assertEquals(queries, [PHONE_QUERY, LEAD_QUERY])
})

Deno.test('golden janela 24h - telefone vazio sem leadId: só a consulta por telefone', async () => {
  const { client, queries } = recordingSupabase([{ data: null, error: null }])
  assertEquals(await isWithin24hWindow(client, 'inst1', '5581999999999'), false)
  assertEquals(queries, [PHONE_QUERY])
})

Deno.test('golden janela 24h - erro na consulta por telefone: fail-open sem 2ª consulta', async () => {
  const { client, queries } = recordingSupabase([{ data: null, error: { message: 'boom' } }])
  assertEquals(await isWithin24hWindow(client, 'inst1', '5581999999999', 'lead-1'), true)
  assertEquals(queries, [PHONE_QUERY])
})
