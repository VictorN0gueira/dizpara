import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleContactSync } from './handle-contact-sync.ts'

// Fake supabase com dispatch por tabela -- mesmo padrão de
// handle-echo.test.ts/account-update.test.ts (o builder é "thenable",
// imitando o supabase-js real). handleContactSync toca 2 tabelas: `leads`
// (via findLead, dentro de handle-contact-sync.ts) e
// `whatsapp_synced_contacts` (update de remove / upsert de add).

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

interface FakeSyncedContact {
  instance_id: string
  org_id: string
  phone: string
  matched_lead_id: string | null
  removed_at: string | null
  synced_at: string
}

interface FakeState {
  leads: FakeLead[]
  syncedContacts: FakeSyncedContact[]
  // Registra cada UPDATE feito em whatsapp_history_sync_log -- usado só pra
  // confirmar que o fix do bug de sync travado em 0% (Bloco 5, Task 2) grava
  // a conclusão do sync; não precisa de estado de linha completo, só do
  // rastro de chamadas.
  historySyncLogUpdates: { filters: Filters; payload: Record<string, unknown> }[]
}

function makeFakeState(): FakeState {
  return { leads: [], syncedContacts: [], historySyncLogUpdates: [] }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let row: Record<string, any> | null = null
      let isMaybeSingle = false
      let mode: 'select' | 'update' | 'upsert' = 'select'

      const resolve = () => {
        if (table === 'leads') {
          const matches = state.leads.filter((l) => matchesFilters(l, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'whatsapp_synced_contacts') {
          if (mode === 'update') {
            state.syncedContacts = state.syncedContacts.map((c) =>
              matchesFilters(c, filters) ? { ...c, ...row } : c
            )
            return { error: null }
          }
          if (mode === 'upsert') {
            const idx = state.syncedContacts.findIndex(
              (c) => c.instance_id === row!.instance_id && c.phone === row!.phone,
            )
            if (idx >= 0) {
              state.syncedContacts[idx] = { ...state.syncedContacts[idx], ...row } as FakeSyncedContact
            } else {
              state.syncedContacts.push(row as FakeSyncedContact)
            }
            return { error: null }
          }
        }
        if (table === 'whatsapp_history_sync_log' && mode === 'update') {
          state.historySyncLogUpdates.push({ filters: { ...filters }, payload: row as Record<string, unknown> })
          return { error: null }
        }
        throw new Error(`tabela/modo inesperado no fakeSupabase: ${table}/${mode}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { mode = 'select'; return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        order() { return builder },
        limit() { return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        update(r: Record<string, unknown>) { mode = 'update'; row = r; return builder },
        // deno-lint-ignore no-explicit-any
        upsert(r: Record<string, unknown>, _opts?: any) { mode = 'upsert'; row = r; return builder },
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
const CONTACT_PHONE = '5581999999999' // já em E.164 sem "+" -- mesmo formato de contact.phone_number na Meta

function leadWithPhone(phoneDigits: string): FakeLead {
  return { id: LEAD_ID, org_id: ORG_ID, phone_digits: phoneDigits, unsubscribed_whatsapp: false, created_at: '2026-01-01' }
}

Deno.test('handleContactSync - add com lead casado grava matched_lead_id', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    state_sync: [{ type: 'contact', action: 'add', contact: { phone_number: CONTACT_PHONE } }],
  })

  assertEquals(state.syncedContacts.length, 1)
  const row = state.syncedContacts[0]
  assertEquals(row.instance_id, INSTANCE_ID)
  assertEquals(row.org_id, ORG_ID)
  assertEquals(row.phone, CONTACT_PHONE)
  assertEquals(row.matched_lead_id, LEAD_ID)
  assertEquals(row.removed_at, null)
})

Deno.test('handleContactSync - add sem lead correspondente grava matched_lead_id null', async () => {
  const state = makeFakeState()
  state.leads = [] // nenhum lead cadastrado com esse telefone
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    state_sync: [{ type: 'contact', action: 'add', contact: { phone_number: CONTACT_PHONE } }],
  })

  assertEquals(state.syncedContacts.length, 1)
  assertEquals(state.syncedContacts[0].matched_lead_id, null)
})

Deno.test('handleContactSync - action ausente e tratada como add (caso positivo implicito)', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    state_sync: [{ type: 'contact', contact: { phone_number: CONTACT_PHONE } }],
  })

  assertEquals(state.syncedContacts.length, 1)
  assertEquals(state.syncedContacts[0].matched_lead_id, LEAD_ID)
})

Deno.test('handleContactSync - remove marca removed_at sem apagar a linha', async () => {
  const state = makeFakeState()
  state.syncedContacts = [{
    instance_id: INSTANCE_ID, org_id: ORG_ID, phone: CONTACT_PHONE,
    matched_lead_id: LEAD_ID, removed_at: null, synced_at: '2026-01-01T00:00:00.000Z',
  }]
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    state_sync: [{ type: 'contact', action: 'remove', contact: { phone_number: CONTACT_PHONE } }],
  })

  // a linha continua existindo (nunca DELETE) -- só removed_at é preenchido.
  assertEquals(state.syncedContacts.length, 1)
  assertEquals(state.syncedContacts[0].removed_at !== null, true)
  assertEquals(state.syncedContacts[0].matched_lead_id, LEAD_ID) // preservado, não mexido pelo remove
})

Deno.test('handleContactSync - reentrega/duplicata do mesmo contato nao erra nem duplica linha', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  const item = { type: 'contact' as const, action: 'add' as const, contact: { phone_number: CONTACT_PHONE } }
  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, { state_sync: [item] })
  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, { state_sync: [item] }) // reentrega do mesmo webhook

  // upsert com onConflict (instance_id, phone) sobrescreve em vez de duplicar.
  assertEquals(state.syncedContacts.length, 1)
})

Deno.test('handleContactSync - item sem contact.phone_number reconhecivel: nao grava, nao erra', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    state_sync: [{ type: 'contact', action: 'add' }],
  })

  assertEquals(state.syncedContacts.length, 0)
})

Deno.test('handleContactSync - item type diferente de contact e ignorado', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {
    // deno-lint-ignore no-explicit-any
    state_sync: [{ type: 'group', action: 'add', contact: { phone_number: CONTACT_PHONE } } as any],
  })

  assertEquals(state.syncedContacts.length, 0)
})

Deno.test('handleContactSync - value/state_sync ausentes: nao lanca, nao grava', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, undefined)
  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, {})

  assertEquals(state.syncedContacts.length, 0)
})

// Bug real (Bloco 5, Task 2, ver memória project_meta_sync_stuck_at_zero_2026_09_25):
// triggerSingleSync grava whatsapp_history_sync_log com status='in_progress'
// ANTES de pedir o sync à Meta, mas nada marcava a linha como 'completed'
// depois -- a barra de progresso da UI ficava travada em "Sincronizando...
// 0%" pra sempre, mesmo com o sync bem-sucedido. smb_app_state_sync é um
// disparo ÚNICO (sem phase/chunk_order como o sync de histórico paginado),
// então qualquer entrega válida deste webhook -- mesmo com state_sync=[]
// (nenhum contato novo) -- é o sync inteiro concluído.
Deno.test('handleContactSync marca whatsapp_history_sync_log como completed apos processar o payload', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleContactSync(supabase, INSTANCE_ID, ORG_ID, { state_sync: [] })

  assertEquals(state.historySyncLogUpdates.length, 1)
  const update = state.historySyncLogUpdates[0]
  assertEquals(update.filters.instance_id, INSTANCE_ID)
  assertEquals(update.filters.sync_type, 'smb_app_state_sync')
  assertEquals(update.payload.status, 'completed')
})
