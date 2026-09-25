import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resumeCampaignsWaitingForTemplate } from './campaign-template-resume.ts'

// Mesmo padrão de fake supabase (dispatch por tabela) já usado em
// meta-whatsapp-webhook/template-status-update.test.ts.

interface FakeCampaign {
  id: string
  org_id: string
  name: string
  channel: string
  status: string
  pause_reason: string | null
  whatsapp_template_id: string | null
  next_batch_step_id: string | null
}

interface FakeState {
  campaigns: FakeCampaign[]
  stepsChannel: Record<string, string>
  // deno-lint-ignore no-explicit-any
  notifications: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  campaignEvents: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  updatedCampaigns: { id: string; patch: Record<string, any> }[]
}

function makeFakeState(): FakeState {
  return { campaigns: [], stepsChannel: {}, notifications: [], campaignEvents: [], updatedCampaigns: [] }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {}
      // deno-lint-ignore no-explicit-any
      let updatePatch: Record<string, any> | null = null
      // deno-lint-ignore no-explicit-any
      let insertRow: Record<string, any> | null = null
      let isMaybeSingle = false
      let isSingle = false

      const matches = (row: Record<string, unknown>) => Object.entries(filters).every(([k, v]) => row[k] === v)

      const resolve = () => {
        if (table === 'campaigns') {
          if (updatePatch) {
            // deno-lint-ignore no-explicit-any
            const idx = state.campaigns.findIndex((c) => matches(c as any))
            if (idx === -1) return isMaybeSingle ? { data: null, error: null } : { data: [], error: null }
            state.campaigns[idx] = { ...state.campaigns[idx], ...updatePatch }
            state.updatedCampaigns.push({ id: state.campaigns[idx].id, patch: updatePatch })
            return isMaybeSingle ? { data: { id: state.campaigns[idx].id }, error: null } : { data: [{ id: state.campaigns[idx].id }], error: null }
          }
          // deno-lint-ignore no-explicit-any
          const rows = state.campaigns.filter((c) => matches(c as any))
          return { data: rows, error: null }
        }
        if (table === 'campaign_steps') {
          const stepId = filters.id as string
          const channel = state.stepsChannel[stepId]
          const row = channel ? { channel } : null
          return (isSingle || isMaybeSingle) ? { data: row, error: null } : { data: row ? [row] : [], error: null }
        }
        if (table === 'campaign_events') {
          state.campaignEvents.push(insertRow ?? {})
          return { data: null, error: null }
        }
        if (table === 'notifications') {
          state.notifications.push(insertRow ?? {})
          return { data: null, error: null }
        }
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        update(patch: Record<string, unknown>) { updatePatch = patch; return builder },
        insert(row: Record<string, unknown>) { insertRow = row; return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        single() { isSingle = true; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(resolve()).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

function stubFetch(ok: boolean): { restore: () => void; calls: { url: string; body: unknown }[] } {
  const original = globalThis.fetch
  const calls: { url: string; body: unknown }[] = []
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (url: any, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body as string) : null })
    return { ok, status: ok ? 200 : 500, text: async () => '{}' } as any
    // deno-lint-ignore no-explicit-any
  }) as any
  return { restore: () => { globalThis.fetch = original }, calls }
}

const TEMPLATE_ID = 'tpl-1'

function baseCampaign(overrides: Partial<FakeCampaign> = {}): FakeCampaign {
  return {
    id: 'camp-1', org_id: 'org-1', name: 'Campanha X', channel: 'whatsapp',
    status: 'pausada', pause_reason: 'template_pending', whatsapp_template_id: TEMPLATE_ID,
    next_batch_step_id: null,
    ...overrides,
  }
}

Deno.test('resumeCampaignsWaitingForTemplate - approved retoma a campanha e dispara o proximo lote', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign()]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'approved')
    assertEquals(state.updatedCampaigns.length, 1)
    assertEquals(state.updatedCampaigns[0].patch.status, 'enviando')
    assertEquals(state.updatedCampaigns[0].patch.pause_reason, null)
    assertEquals(fetchStub.calls.length, 1)
    assertEquals(fetchStub.calls[0].url.includes('/send-whatsapp'), true)
    assertEquals((fetchStub.calls[0].body as { campaign_id: string }).campaign_id, 'camp-1')
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - approved mas claim ja foi pego por outra instancia nao dispara nada', async () => {
  const state = makeFakeState()
  // status já não é mais 'pausada'/'template_pending' -- outra instância já retomou.
  state.campaigns = [baseCampaign({ status: 'enviando', pause_reason: null })]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'approved')
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - rejected marca template_unavailable, notifica e loga evento, sem tentar enviar', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign()]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'rejected')
    assertEquals(state.updatedCampaigns.length, 1)
    assertEquals(state.updatedCampaigns[0].patch.pause_reason, 'template_unavailable')
    assertEquals(state.notifications.length, 1)
    assertEquals(state.notifications[0].org_id, 'org-1')
    assertEquals(state.campaignEvents.length, 1)
    assertEquals(state.campaignEvents[0].event_type, 'paused_template_unavailable')
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - pending nao mexe em nada (campanha continua esperando)', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign()]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'pending')
    assertEquals(state.updatedCampaigns.length, 0)
    assertEquals(state.notifications.length, 0)
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - so mexe em campanhas do template certo', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign({ id: 'camp-outro-template', whatsapp_template_id: 'tpl-outro' })]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'approved')
    assertEquals(state.updatedCampaigns.length, 0)
    assertEquals(fetchStub.calls.length, 0)
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - step_id de sequencia com canal email despacha pro send-email com step_id', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign({ next_batch_step_id: 'step-1' })]
  state.stepsChannel = { 'step-1': 'email' }
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'approved')
    assertEquals(fetchStub.calls.length, 1)
    assertEquals(fetchStub.calls[0].url.includes('/send-email'), true)
    assertEquals((fetchStub.calls[0].body as { step_id: string }).step_id, 'step-1')
  } finally {
    fetchStub.restore()
  }
})

Deno.test('resumeCampaignsWaitingForTemplate - varias campanhas esperando o mesmo template sao todas processadas', async () => {
  const state = makeFakeState()
  state.campaigns = [baseCampaign({ id: 'camp-1' }), baseCampaign({ id: 'camp-2' })]
  const supabase = makeFakeSupabase(state)
  const fetchStub = stubFetch(true)
  try {
    await resumeCampaignsWaitingForTemplate(supabase, TEMPLATE_ID, 'approved')
    assertEquals(state.updatedCampaigns.length, 2)
    assertEquals(fetchStub.calls.length, 2)
  } finally {
    fetchStub.restore()
  }
})
