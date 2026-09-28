import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { pauseCampaignForMetaBilling } from './campaign-billing-pause.ts'

// Fake supabase com dispatch por tabela -- mesmo estilo já usado em
// account-update.test.ts, mas sem matcher de filtro genérico porque este
// helper faz .update()/.insert() diretos por id, sem consulta condicional.
interface FakeState {
  // deno-lint-ignore no-explicit-any
  recipientUpdates: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  campaignUpdates: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  campaignEvents: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  notifications: Record<string, any>[]
}

function makeFakeState(): FakeState {
  return { recipientUpdates: [], campaignUpdates: [], campaignEvents: [], notifications: [] }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      return {
        // deno-lint-ignore no-explicit-any
        update(patch: Record<string, any>) {
          return {
            eq(_col: string, _val: string) {
              if (table === 'campaign_recipients') state.recipientUpdates.push(patch)
              if (table === 'campaigns') state.campaignUpdates.push(patch)
              return Promise.resolve({ error: null })
            },
          }
        },
        // deno-lint-ignore no-explicit-any
        insert(row: Record<string, any>) {
          if (table === 'campaign_events') state.campaignEvents.push(row)
          if (table === 'notifications') state.notifications.push(row)
          return Promise.resolve({ error: null })
        },
      }
    },
  }
}

Deno.test('pauseCampaignForMetaBilling - reverte recipient pra pendente limpando erro', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)
  await pauseCampaignForMetaBilling(supabase, {
    recipientId: 'r1', campaignId: 'c1', orgId: 'o1',
    campaignName: 'Campanha X', instanceName: 'Instância Y',
  })
  assertEquals(state.recipientUpdates, [
    { status: 'pendente', claimed_at: null, error_msg: null, error_kind: null },
  ])
})

Deno.test('pauseCampaignForMetaBilling - pausa a campanha com pause_reason meta_billing', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)
  await pauseCampaignForMetaBilling(supabase, {
    recipientId: 'r1', campaignId: 'c1', orgId: 'o1',
    campaignName: 'Campanha X', instanceName: 'Instância Y',
  })
  assertEquals(state.campaignUpdates, [
    { status: 'pausada', pause_reason: 'meta_billing' },
  ])
})

Deno.test('pauseCampaignForMetaBilling - registra evento paused_meta_billing na timeline', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)
  await pauseCampaignForMetaBilling(supabase, {
    recipientId: 'r1', campaignId: 'c1', orgId: 'o1',
    campaignName: 'Campanha X', instanceName: 'Instância Y',
  })
  assertEquals(state.campaignEvents.length, 1)
  assertEquals(state.campaignEvents[0].event_type, 'paused_meta_billing')
  assertEquals(state.campaignEvents[0].campaign_id, 'c1')
  assertEquals(state.campaignEvents[0].org_id, 'o1')
})

Deno.test('pauseCampaignForMetaBilling - notifica com nome da campanha e da instância', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)
  await pauseCampaignForMetaBilling(supabase, {
    recipientId: 'r1', campaignId: 'c1', orgId: 'o1',
    campaignName: 'Campanha X', instanceName: 'Instância Y',
  })
  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].org_id, 'o1')
  assertEquals(state.notifications[0].type, 'error')
  assertEquals(state.notifications[0].link, '/campaigns/c1')
  assertEquals(state.notifications[0].title.includes('Campanha X'), true)
  assertEquals(state.notifications[0].body.includes('Instância Y'), true)
})
