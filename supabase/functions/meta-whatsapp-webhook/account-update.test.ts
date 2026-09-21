import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleAccountUpdate } from './account-update.ts'

// Fake supabase com dispatch por tabela + matcher genérico de filtros --
// necessário porque handleAccountUpdate/pauseCampaignsForDegradedInstance
// tocam 4 tabelas diferentes (whatsapp_instances, notifications, campaigns
// duas vezes com filtros distintos, campaign_instance_configs), incompatível
// com o padrão de stub "encadeia e resolve sempre igual" já usado em
// window-check.test.ts (que só toca 1 tabela). Cada chamada de `.eq()`/`.in()`
// acumula um filtro; ao ser resolvido (via `.then()`, que o supabase-js real
// também expõe -- o builder é "thenable"), os filtros acumulados são
// aplicados contra as fixtures em memória, imitando o comportamento real do
// Postgrest o suficiente pra este teste.

interface Filters {
  // deno-lint-ignore no-explicit-any
  [key: string]: any
}

// deno-lint-ignore no-explicit-any
function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (val && typeof val === 'object' && 'in' in val) {
      if (!val.in.includes(row[key])) return false
    } else if (row[key] !== val) {
      return false
    }
  }
  return true
}

interface FakeState {
  instances: { id: string; org_id: string; waba_id: string; provider: string; phone_number_id?: string }[]
  campaigns: { id: string; org_id: string; whatsapp_instance_id: string | null; status: string }[]
  configs: { campaign_id: string; instance_id: string }[]
  // deno-lint-ignore no-explicit-any
  notifications: Record<string, any>[]
  pausedIds: string[]
}

function makeFakeState(): FakeState {
  return { instances: [], campaigns: [], configs: [], notifications: [], pausedIds: [] }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let updatePatch: Record<string, any> | null = null
      // deno-lint-ignore no-explicit-any
      let insertRow: Record<string, any> | null = null
      let isMaybeSingle = false

      const resolve = () => {
        if (table === 'whatsapp_instances') {
          if (updatePatch) return { error: null }
          const matches = state.instances.filter((i) => matchesFilters(i, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'notifications') {
          state.notifications.push(insertRow ?? {})
          return { error: null }
        }
        if (table === 'campaign_instance_configs') {
          const matches = state.configs.filter((c) => matchesFilters(c, filters))
          return { data: matches, error: null }
        }
        if (table === 'campaigns') {
          if (updatePatch) {
            const ids: string[] = filters.id?.in ?? []
            state.pausedIds.push(...ids)
            return { error: null }
          }
          const matches = state.campaigns.filter((c) => matchesFilters(c, filters))
          return { data: matches.map((c) => ({ id: c.id })), error: null }
        }
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        update(patch: Record<string, unknown>) { updatePatch = patch; return builder },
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

const WABA_ID = 'waba-1'
const INSTANCE_ID = 'inst-red-1'
const ORG_ID = 'org-1'

function baseInstance() {
  return { id: INSTANCE_ID, org_id: ORG_ID, waba_id: WABA_ID, provider: 'meta_official' }
}

Deno.test('handleAccountUpdate - RED pausa campanha single-instance E multi-instância, com 1 unica notificacao', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
    { id: 'camp-direct-other-instance', org_id: ORG_ID, whatsapp_instance_id: 'outra-instancia', status: 'enviando' },
    { id: 'camp-multi-1', org_id: ORG_ID, whatsapp_instance_id: null, status: 'agendada' },
    { id: 'camp-multi-ja-pausada', org_id: ORG_ID, whatsapp_instance_id: null, status: 'pausada' },
  ]
  state.configs = [
    { campaign_id: 'camp-multi-1', instance_id: INSTANCE_ID },
    { campaign_id: 'camp-multi-ja-pausada', instance_id: INSTANCE_ID },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'RED' })

  // Só a campanha direta (mesma instância, status pausável) e a multi-instância
  // com status pausável entram -- a de outra instância e a já pausada, não.
  assertEquals(new Set(state.pausedIds), new Set(['camp-direct-1', 'camp-multi-1']))
  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].type, 'error')
  assertEquals(state.notifications[0].org_id, ORG_ID)
})

Deno.test('handleAccountUpdate - YELLOW so notifica, nao pausa nada', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'YELLOW' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].type, 'warning')
  assertEquals(state.notifications[0].org_id, ORG_ID)
})

Deno.test('handleAccountUpdate - quality_rating normal (GREEN) nao notifica nem pausa', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'GREEN' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 0)
})
