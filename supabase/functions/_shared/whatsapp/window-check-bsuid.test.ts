// Task 19 do plano BSUID: janela de 24h para lead SEM telefone. A ordem atual
// (telefone -> lead_id) fica intacta -- window-check-golden.test.ts e
// window-check.test.ts continuam provando isso --; o BSUID entra só como
// ÚLTIMO passo e SÓ quando não há telefone.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

const RECENT = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
const OLD = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString()
const BSUID = 'US.13491208655302741918'

type Answer = { data: unknown; error: unknown }
interface Query { filters: Record<string, string> }

// Responde conforme a coluna filtrada (phone / lead_id / contact_bsuid) e grava a ordem das consultas.
function fakeSupabase(answers: { phone?: Answer; lead?: Answer; bsuid?: Answer }) {
  const queries: Query[] = []
  const client = {
    from: () => ({
      select: () => ({
        eq: (col: string, val: string) => {
          const query: Query = { filters: { [col]: val } }
          queries.push(query)
          const chain = {
            eq: (c2: string, v2: string) => { query.filters[c2] = v2; return chain },
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              const key = query.filters.contact_bsuid ? 'bsuid' : query.filters.lead_id ? 'lead' : 'phone'
              const answer = answers[key]
              if (!answer) throw new Error(`não deveria consultar por ${key} nesta chamada`)
              return answer
            },
          }
          return chain
        },
      }),
    }),
  }
  return { client, queries }
}

const empty: Answer = { data: null, error: null }
const order = (queries: Query[]) => queries.map(q => (q.filters.contact_bsuid ? 'bsuid' : q.filters.lead_id ? 'lead' : 'phone'))

Deno.test('window-check BSUID - sem telefone, só BSUID recente: dentro da janela, consultando por contact_bsuid', async () => {
  const { client, queries } = fakeSupabase({ bsuid: { data: { sent_at: RECENT }, error: null } })
  assertEquals(await isWithin24hWindow(client, 'inst1', undefined, undefined, BSUID), true)
  assertEquals(order(queries), ['bsuid'])
  assertEquals(queries[0].filters.contact_bsuid, BSUID)
  assertEquals(queries[0].filters.instance_id, 'inst1')
  assertEquals(queries[0].filters.direction, 'inbound')
})

Deno.test('window-check BSUID - sem telefone: BSUID antigo ou ausente = fora da janela', async () => {
  assertEquals(await isWithin24hWindow(fakeSupabase({ bsuid: { data: { sent_at: OLD }, error: null } }).client, 'inst1', null, undefined, BSUID), false)
  assertEquals(await isWithin24hWindow(fakeSupabase({ bsuid: empty }).client, 'inst1', null, undefined, BSUID), false)
})

Deno.test('window-check BSUID - sem telefone, com lead: tenta lead_id PRIMEIRO e o BSUID por último', async () => {
  const { client, queries } = fakeSupabase({ lead: empty, bsuid: { data: { sent_at: RECENT }, error: null } })
  assertEquals(await isWithin24hWindow(client, 'inst1', undefined, 'lead-1', BSUID), true)
  assertEquals(order(queries), ['lead', 'bsuid'])
})

Deno.test('window-check BSUID - sem telefone, lead_id acha recente: NUNCA consulta o BSUID', async () => {
  const { client, queries } = fakeSupabase({ lead: { data: { sent_at: RECENT }, error: null } })
  assertEquals(await isWithin24hWindow(client, 'inst1', undefined, 'lead-1', BSUID), true)
  assertEquals(order(queries), ['lead'])
})

Deno.test('window-check BSUID - COM telefone o BSUID nunca é consultado (caminho de hoje intacto)', async () => {
  const { client, queries } = fakeSupabase({ phone: empty, lead: empty }) // sem `bsuid` -- lança se consultar
  assertEquals(await isWithin24hWindow(client, 'inst1', '5581999999999', 'lead-1', BSUID), false)
  assertEquals(order(queries), ['phone', 'lead'])
})

Deno.test('window-check BSUID - sem telefone, sem lead e sem BSUID: fora da janela e ZERO consultas', async () => {
  const { client, queries } = fakeSupabase({})
  assertEquals(await isWithin24hWindow(client, 'inst1', undefined), false)
  assertEquals(await isWithin24hWindow(client, 'inst1', '', undefined, ''), false)
  assertEquals(queries.length, 0)
})

Deno.test('window-check BSUID - erro na consulta por BSUID: fail-open (mesma filosofia do telefone)', async () => {
  const { client } = fakeSupabase({ bsuid: { data: null, error: { message: 'boom' } } })
  const original = console.error
  console.error = () => {}
  try {
    assertEquals(await isWithin24hWindow(client, 'inst1', undefined, undefined, BSUID), true)
  } finally {
    console.error = original
  }
})
