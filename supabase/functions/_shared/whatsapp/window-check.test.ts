import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

const NOW = Date.now()
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString() // 2h atrás
const OLD = new Date(NOW - 30 * 60 * 60 * 1000).toISOString() // 30h atrás

function fakeSupabase(byPhoneResult: { data: unknown; error: unknown } | 'no-call', byLeadResult?: { data: unknown; error: unknown }) {
  return {
    from: () => ({
      select: () => ({
        eq: (col: string, val: string) => {
          const filters: Record<string, string> = { [col]: val }
          const chain = {
            eq: (c2: string, v2: string) => { filters[c2] = v2; return chain },
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              if (filters.lead_id) {
                if (byLeadResult) return byLeadResult
                throw new Error('não deveria consultar por lead_id nesta chamada')
              }
              if (byPhoneResult === 'no-call') throw new Error('não deveria consultar por phone nesta chamada')
              return byPhoneResult
            },
          }
          return chain
        },
      }),
    }),
  }
}

Deno.test('isWithin24hWindow - mensagem inbound recente por telefone -> dentro da janela', async () => {
  const supabase = fakeSupabase({ data: { sent_at: RECENT }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), true)
})

Deno.test('isWithin24hWindow - mensagem inbound antiga por telefone -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: { sent_at: OLD }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})

Deno.test('isWithin24hWindow - sem nenhuma mensagem e sem leadId -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})

Deno.test('isWithin24hWindow - erro na consulta por telefone -> fail-open (true)', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'boom' } })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), true)
})

Deno.test('isWithin24hWindow - busca por telefone vazia, fallback por leadId encontra recente -> dentro da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null }, { data: { sent_at: RECENT }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), true)
})

Deno.test('isWithin24hWindow - busca por telefone vazia, fallback por leadId também vazio -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null }, { data: null, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), false)
})

Deno.test('isWithin24hWindow - achou por telefone -> NUNCA consulta por leadId (caminho rápido preservado)', async () => {
  const supabase = fakeSupabase({ data: { sent_at: RECENT }, error: null }) // sem byLeadResult -- lança se for chamado
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), true)
})

Deno.test('isWithin24hWindow - sem leadId fornecido, busca por telefone vazia -> nunca tenta fallback', async () => {
  const supabase = fakeSupabase({ data: null, error: null }) // sem byLeadResult -- lança se tentar consultar por lead_id
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})
