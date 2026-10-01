import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleStatuses } from './handle-statuses.ts'
import type { MetaStatus } from './extract-meta.ts'

// Fake supabase com dispatch por tabela -- mesmo estilo de account-update.test.ts.
// Só cobre os métodos que handleStatuses de fato chama.
interface Recipient {
  id: string
  wa_message_id: string
  org_id: string
  campaign_id: string
  status: string
  delivered_at: string | null
  read_at: string | null
  error_kind: string | null
  error_msg: string | null
  claimed_at: string | null
}
interface Campaign { id: string; org_id: string; name: string; status: string }
interface Instance { id: string; name: string }

interface FakeState {
  recipients: Recipient[]
  campaigns: Campaign[]
  instances: Instance[]
  // deno-lint-ignore no-explicit-any
  campaignEvents: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  notifications: Record<string, any>[]
  // deno-lint-ignore no-explicit-any
  errorLogs: Record<string, any>[]
  // Simula uma falha de rede/DB num select específico (achado
  // silent-failure-hunter 2026-09-30) -- quando preenchido, qualquer
  // select/maybeSingle nessa tabela devolve {data: null, error} em vez do
  // resultado normal, pra testar o caminho de erro dos 2 selects do branch
  // billing_not_configured.
  forceSelectError: { table: string; message: string } | null
}

function makeFakeState(): FakeState {
  return { recipients: [], campaigns: [], instances: [], campaignEvents: [], notifications: [], errorLogs: [], forceSelectError: null }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      // deno-lint-ignore no-explicit-any
      const filters: Record<string, any> = {}
      let isMaybeSingle = false
      // deno-lint-ignore no-explicit-any
      let pendingPatch: Record<string, any> | null = null

      const applyPatchIfAny = () => {
        if (!pendingPatch) return
        if (table === 'campaign_recipients') {
          const target = state.recipients.find((r) => matches(r, filters))
          if (target) Object.assign(target, pendingPatch)
        }
        if (table === 'campaigns') {
          const target = state.campaigns.find((c) => matches(c, filters))
          if (target) Object.assign(target, pendingPatch)
        }
      }

      const builder = {
        eq(col: string, val: string) { filters[col] = val; return builder },
        is(col: string, val: null) { filters[col] = val; return builder },
        select(_cols?: string) { return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        // deno-lint-ignore no-explicit-any
        update(patch: Record<string, any>) { pendingPatch = patch; return builder },
        // deno-lint-ignore no-explicit-any
        insert(row: Record<string, any>) {
          if (table === 'campaign_events') state.campaignEvents.push(row)
          if (table === 'notifications') state.notifications.push(row)
          if (table === 'platform_error_log') state.errorLogs.push(row)
          return Promise.resolve({ error: null })
        },
        // deno-lint-ignore no-explicit-any
        then(resolve: any, reject: any) {
          if (pendingPatch) {
            applyPatchIfAny()
            return Promise.resolve({ error: null }).then(resolve, reject)
          }
          if (state.forceSelectError && state.forceSelectError.table === table) {
            const result = { data: null, error: { message: state.forceSelectError.message } }
            return Promise.resolve(result).then(resolve, reject)
          }
          let rows: unknown[] = []
          if (table === 'campaign_recipients') rows = state.recipients.filter((r) => matches(r, filters))
          if (table === 'campaigns') rows = state.campaigns.filter((c) => matches(c, filters))
          if (table === 'whatsapp_instances') rows = state.instances.filter((i) => matches(i, filters))
          const result = isMaybeSingle ? { data: rows[0] ?? null, error: null } : { data: rows, error: null }
          return Promise.resolve(result).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

// deno-lint-ignore no-explicit-any
function matches(row: Record<string, any>, filters: Record<string, any>): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (val === null) { if (row[key] !== null && row[key] !== undefined) return false; continue }
    if (row[key] !== val) return false
  }
  return true
}

function makeStatus(overrides: Partial<MetaStatus>): MetaStatus {
  return { id: 'wamid.1', status: 'sent', timestamp: '123', recipient_id: '5511999999999', ...overrides }
}

Deno.test('handleStatuses - delivered grava delivered_at', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: null,
  })
  const supabase = makeFakeSupabase(state)
  await handleStatuses(supabase, [makeStatus({ status: 'delivered' })], 'o1', 'i1')
  assertEquals(state.recipients[0].delivered_at !== null, true)
})

Deno.test('handleStatuses - failed com erro comum (não billing) marca falhou, sem pausar campanha', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: null,
  })
  state.campaigns.push({ id: 'c1', org_id: 'o1', name: 'Campanha X', status: 'enviando' })
  const supabase = makeFakeSupabase(state)
  await handleStatuses(supabase, [makeStatus({
    status: 'failed', errors: [{ code: 131026, message: 'Invalid number' }],
  })], 'o1', 'i1')
  assertEquals(state.recipients[0].status, 'falhou')
  assertEquals(state.recipients[0].error_kind, 'invalid_number')
  assertEquals(state.campaigns[0].status, 'enviando')
  assertEquals(state.notifications.length, 0)
})

Deno.test('handleStatuses - failed com billing_not_configured (achado 2026-09-28): reverte recipient e pausa a campanha', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: '2026-09-28T12:00:00Z',
  })
  state.campaigns.push({ id: 'c1', org_id: 'o1', name: 'teste template pago named (apagar)', status: 'enviando' })
  state.instances.push({ id: 'i1', name: 'WhatsApp Oficial Teste' })
  const supabase = makeFakeSupabase(state)
  await handleStatuses(supabase, [makeStatus({
    status: 'failed', errors: [{ code: 131042, message: 'Business eligibility payment issue' }],
  })], 'o1', 'i1')

  assertEquals(state.recipients[0].status, 'pendente')
  assertEquals(state.recipients[0].claimed_at, null)
  assertEquals(state.recipients[0].error_kind, null)
  assertEquals(state.recipients[0].error_msg, null)

  assertEquals(state.campaigns[0].status, 'pausada')
  // deno-lint-ignore no-explicit-any
  assertEquals((state.campaigns[0] as any).pause_reason, 'meta_billing')

  assertEquals(state.campaignEvents.length, 1)
  assertEquals(state.campaignEvents[0].event_type, 'paused_meta_billing')

  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].title.includes('teste template pago named (apagar)'), true)
  assertEquals(state.notifications[0].body.includes('WhatsApp Oficial Teste'), true)
})

Deno.test('handleStatuses - failed com billing_not_configured NÃO pausa/notifica de novo se a campanha já está pausada', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: null,
  })
  state.campaigns.push({ id: 'c1', org_id: 'o1', name: 'Campanha X', status: 'pausada' })
  state.instances.push({ id: 'i1', name: 'WhatsApp Oficial Teste' })
  const supabase = makeFakeSupabase(state)
  await handleStatuses(supabase, [makeStatus({
    status: 'failed', errors: [{ code: 131042, message: 'Business eligibility payment issue' }],
  })], 'o1', 'i1')

  // Recipient não deveria ter sido tocado -- segue 'enviado', não vira 'pendente' de novo.
  assertEquals(state.recipients[0].status, 'enviado')
  assertEquals(state.notifications.length, 0)
  assertEquals(state.campaignEvents.length, 0)
})

// Achado silent-failure-hunter 2026-09-30 (Achado A): os 2 selects do branch
// billing_not_configured não destructuravam `error` -- uma falha transitória
// de rede/DB ficava completamente muda (recipient/campaign undefined, pausa
// nunca acontecia, nenhum log). Os 2 testes abaixo cobrem cada select
// falhando isoladamente, confirmando que agora loga explicitamente via
// console.error (sem lançar -- o resto do batch de statuses[] não pode ser
// derrubado por isso).
Deno.test('handleStatuses - billing_not_configured com falha ao buscar recipient: loga erro explícito, não lança, não pausa', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: null,
  })
  state.campaigns.push({ id: 'c1', org_id: 'o1', name: 'Campanha X', status: 'enviando' })
  state.instances.push({ id: 'i1', name: 'WhatsApp Oficial Teste' })
  state.forceSelectError = { table: 'campaign_recipients', message: 'conexão recusada (simulado)' }
  const supabase = makeFakeSupabase(state)

  const originalError = console.error
  const loggedCalls: unknown[][] = []
  console.error = (...args: unknown[]) => { loggedCalls.push(args) }
  try {
    await handleStatuses(supabase, [makeStatus({
      status: 'failed', errors: [{ code: 131042, message: 'Business eligibility payment issue' }],
    })], 'o1', 'i1')
  } finally {
    console.error = originalError
  }

  // Nenhuma pausa deveria ter acontecido -- a falha de busca impede saber se
  // precisava pausar, então o comportamento seguro é não agir.
  assertEquals(state.campaigns[0].status, 'enviando')
  assertEquals(state.notifications.length, 0)
  assertEquals(state.campaignEvents.length, 0)
  // Mas a falha precisa ter deixado rastro -- esse é o ponto do achado.
  const loggedRecipientFailure = loggedCalls.some((call) =>
    String(call[0] ?? '').includes('falha ao buscar recipient') && String(call[0] ?? '').includes('conexão recusada (simulado)')
  )
  assertEquals(loggedRecipientFailure, true)
})

Deno.test('handleStatuses - billing_not_configured com falha ao buscar campaign: loga erro explícito, não lança, não pausa', async () => {
  const state = makeFakeState()
  state.recipients.push({
    id: 'r1', wa_message_id: 'wamid.1', org_id: 'o1', campaign_id: 'c1', status: 'enviado',
    delivered_at: null, read_at: null, error_kind: null, error_msg: null, claimed_at: null,
  })
  state.campaigns.push({ id: 'c1', org_id: 'o1', name: 'Campanha X', status: 'enviando' })
  state.instances.push({ id: 'i1', name: 'WhatsApp Oficial Teste' })
  state.forceSelectError = { table: 'campaigns', message: 'timeout (simulado)' }
  const supabase = makeFakeSupabase(state)

  const originalError = console.error
  const loggedCalls: unknown[][] = []
  console.error = (...args: unknown[]) => { loggedCalls.push(args) }
  try {
    await handleStatuses(supabase, [makeStatus({
      status: 'failed', errors: [{ code: 131042, message: 'Business eligibility payment issue' }],
    })], 'o1', 'i1')
  } finally {
    console.error = originalError
  }

  assertEquals(state.campaigns[0].status, 'enviando')
  assertEquals(state.notifications.length, 0)
  assertEquals(state.campaignEvents.length, 0)
  const loggedCampaignFailure = loggedCalls.some((call) =>
    String(call[0] ?? '').includes('falha ao buscar campaign') && String(call[0] ?? '').includes('timeout (simulado)')
  )
  assertEquals(loggedCampaignFailure, true)
})
