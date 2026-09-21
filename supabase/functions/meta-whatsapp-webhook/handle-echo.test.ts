import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleMessageEcho } from './handle-echo.ts'

// Fake supabase com dispatch por tabela -- mesmo padrão de
// account-update.test.ts (o builder é "thenable", imitando o supabase-js
// real). handleMessageEcho só toca 2 tabelas: `leads` (via findLead, dentro
// de handle-echo.ts) e `whatsapp_messages` (o INSERT do echo em si).

interface Filters {
  // deno-lint-ignore no-explicit-any
  [key: string]: any
}

// deno-lint-ignore no-explicit-any
function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (val && typeof val === 'object' && 'in' in val) {
      if (!val.in.some((v: unknown) => v === row[key])) return false
    } else if (row[key] !== val) {
      return false
    }
  }
  return true
}

interface FakeLead {
  id: string
  org_id: string
  phone_digits: string
  unsubscribed_whatsapp?: boolean
  created_at?: string
}

interface FakeState {
  leads: FakeLead[]
  // deno-lint-ignore no-explicit-any
  insertedMessages: Record<string, any>[]
  // quando definido, todo INSERT em whatsapp_messages retorna este erro --
  // usado pra simular reentrega de webhook (unique violation) sem precisar
  // reimplementar a lógica real de índice único no fake.
  forcedInsertError: { message: string } | null
}

function makeFakeState(): FakeState {
  return { leads: [], insertedMessages: [], forcedInsertError: null }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let insertRow: Record<string, any> | null = null
      let isMaybeSingle = false

      const resolve = () => {
        if (table === 'leads') {
          const matches = state.leads.filter((l) => matchesFilters(l, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'whatsapp_messages') {
          if (state.forcedInsertError) {
            return { error: state.forcedInsertError }
          }
          state.insertedMessages.push(insertRow ?? {})
          return { error: null }
        }
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        order() { return builder },
        limit() { return builder },
        insert(row: Record<string, unknown>) { insertRow = row; return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(resolve()).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

const ORG_ID = 'org-1'
const INSTANCE_ID = 'inst-1'
const LEAD_ID = 'lead-1'
const CONTACT_PHONE = '5581999999999' // já em E.164 sem "+" -- mesmo formato de `msg.from`/`msg.to` na Meta

function leadWithPhone(phoneDigits: string): FakeLead {
  return { id: LEAD_ID, org_id: ORG_ID, phone_digits: phoneDigits, unsubscribed_whatsapp: false, created_at: '2026-01-01' }
}

Deno.test('handleMessageEcho - echo casa com lead existente: grava outbound/delivered', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {
    messages: [
      { from: '5581888888888', to: CONTACT_PHONE, id: 'wamid.echo-1', timestamp: '1700000000', text: { body: 'Oi, tudo bem?' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 1)
  const msg = state.insertedMessages[0]
  assertEquals(msg.direction, 'outbound')
  assertEquals(msg.status, 'delivered')
  assertEquals(msg.lead_id, LEAD_ID)
  assertEquals(msg.org_id, ORG_ID)
  assertEquals(msg.instance_id, INSTANCE_ID)
  assertEquals(msg.phone, CONTACT_PHONE)
  assertEquals(msg.body, 'Oi, tudo bem?')
  assertEquals(msg.external_id, 'wamid.echo-1')
  assertEquals(msg.sent_at, new Date(1700000000 * 1000).toISOString())
})

Deno.test('handleMessageEcho - echo sem lead correspondente: nao grava nada, nao erra', async () => {
  const state = makeFakeState()
  state.leads = [] // nenhum lead cadastrado com esse telefone
  const supabase = makeFakeSupabase(state)

  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {
    messages: [
      { from: '5581888888888', to: CONTACT_PHONE, id: 'wamid.echo-2', timestamp: '1700000000', text: { body: 'Oi' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleMessageEcho - echo duplicado (reentrega de webhook) nao gera erro', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  state.forcedInsertError = { message: 'duplicate key value violates unique constraint "whatsapp_messages_org_external_id_uniq"' }
  const supabase = makeFakeSupabase(state)

  // Não deve lançar exceção -- handleMessageEcho trata duplicate key como
  // reentrega esperada (mesmo padrão de logOfficialWhatsAppUsage).
  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {
    messages: [
      { from: '5581888888888', to: CONTACT_PHONE, id: 'wamid.echo-1', timestamp: '1700000000', text: { body: 'Oi, tudo bem?' } },
    ],
  })

  // insertedMessages fica vazio porque o fake responde erro em vez de
  // empurrar a linha -- o que importa aqui é que a função não lançou.
  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleMessageEcho - echo sem `to`/`id` reconhecivel: nao grava, nao erra', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {
    messages: [
      { from: '5581888888888', text: { body: 'sem to nem id' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleMessageEcho - value/messages ausentes: nao lanca, nao grava', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, undefined)
  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {})

  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleMessageEcho - mídia sem texto grava placeholder `[tipo]`', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleMessageEcho(supabase, INSTANCE_ID, ORG_ID, {
    messages: [
      { from: '5581888888888', to: CONTACT_PHONE, id: 'wamid.echo-3', timestamp: '1700000000', type: 'image' },
    ],
  })

  assertEquals(state.insertedMessages.length, 1)
  assertEquals(state.insertedMessages[0].body, '[image]')
})
