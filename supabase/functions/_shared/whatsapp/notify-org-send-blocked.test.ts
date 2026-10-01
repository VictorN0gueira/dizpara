// supabase/functions/_shared/whatsapp/notify-org-send-blocked.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { notifyOrgSendBlocked, sendBlockedNotificationCategory, isSendBlockedNotifiableCode } from './notify-org-send-blocked.ts'

function fakeSupabase(opts: { existing?: { id: string } | null; lookupError?: { message: string } | null } = {}) {
  const inserted: Record<string, unknown>[] = []
  const existing = opts.existing ?? null
  const lookupError = opts.lookupError ?? null
  const supabase = {
    inserted,
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: existing, error: lookupError } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  return supabase
}

Deno.test('notifica com a mensagem certa para code=quality_red', async () => {
  const supabase = fakeSupabase()
  await notifyOrgSendBlocked({ supabase, orgId: 'org-1', instanceName: 'zap-principal', code: 'quality_red' })
  assertEquals(supabase.inserted.length, 1)
  const notif = supabase.inserted[0]
  assertEquals(notif.org_id, 'org-1')
  assertEquals(notif.type, 'error')
  assertEquals(notif.category, sendBlockedNotificationCategory('quality_red'))
  assertEquals((notif.body as string).includes('zap-principal'), true)
  assertEquals((notif.title as string).length > 0, true)
})

Deno.test('notifica com a mensagem certa para code=org_blocked', async () => {
  const supabase = fakeSupabase()
  await notifyOrgSendBlocked({ supabase, orgId: 'org-1', instanceName: 'zap-2', code: 'org_blocked' })
  assertEquals(supabase.inserted.length, 1)
  assertEquals(supabase.inserted[0].category, sendBlockedNotificationCategory('org_blocked'))
})

Deno.test('notifica com a mensagem certa para code=plan_ineligible', async () => {
  const supabase = fakeSupabase()
  await notifyOrgSendBlocked({ supabase, orgId: 'org-1', instanceName: 'zap-3', code: 'plan_ineligible' })
  assertEquals(supabase.inserted.length, 1)
  assertEquals(supabase.inserted[0].category, sendBlockedNotificationCategory('plan_ineligible'))
})

Deno.test('notifica com a mensagem certa para code=tier_daily_cap', async () => {
  const supabase = fakeSupabase()
  await notifyOrgSendBlocked({ supabase, orgId: 'org-1', instanceName: 'zap-4', code: 'tier_daily_cap' })
  assertEquals(supabase.inserted.length, 1)
  assertEquals(supabase.inserted[0].category, sendBlockedNotificationCategory('tier_daily_cap'))
})

Deno.test('categorias diferentes por code -- dedup é por org+motivo, não só por org+canal', () => {
  const codes = ['quality_red', 'org_blocked', 'plan_ineligible', 'tier_daily_cap'] as const
  const categories = codes.map((c) => sendBlockedNotificationCategory(c))
  assertEquals(new Set(categories).size, codes.length)
})

Deno.test('NÃO notifica de novo dentro da janela de dedup (mesmo org+motivo)', async () => {
  const supabase = fakeSupabase({ existing: { id: 'existing-notif' } })
  await notifyOrgSendBlocked({ supabase, orgId: 'org-1', instanceName: 'zap-principal', code: 'quality_red' })
  assertEquals(supabase.inserted.length, 0)
})

Deno.test('notifica mesmo se a checagem de dedup falhar (fail-open)', async () => {
  const supabase = fakeSupabase({ lookupError: { message: 'timeout' } })
  await notifyOrgSendBlocked({ supabase, orgId: 'org-2', instanceName: 'zap-5', code: 'tier_daily_cap' })
  assertEquals(supabase.inserted.length, 1)
})

Deno.test('isSendBlockedNotifiableCode — só os 4 motivos meta_official acionáveis retornam true', () => {
  assertEquals(isSendBlockedNotifiableCode('quality_red'), true)
  assertEquals(isSendBlockedNotifiableCode('org_blocked'), true)
  assertEquals(isSendBlockedNotifiableCode('plan_ineligible'), true)
  assertEquals(isSendBlockedNotifiableCode('tier_daily_cap'), true)
  // Os 2 motivos exclusivos de provider evolution (rotineiros, não acionáveis)
  // e valores ausentes/desconhecidos nunca devem notificar.
  assertEquals(isSendBlockedNotifiableCode('madrugada_floor'), false)
  assertEquals(isSendBlockedNotifiableCode('warmup_daily_cap'), false)
  assertEquals(isSendBlockedNotifiableCode(undefined), false)
  assertEquals(isSendBlockedNotifiableCode('motivo_inexistente'), false)
})

Deno.test('nunca lança mesmo se o insert falhar', async () => {
  const supabase = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: null, error: null } },
        async insert() { return { error: { message: 'insert falhou' } } },
      }
    },
  }
  await notifyOrgSendBlocked({ supabase, orgId: 'org-3', instanceName: 'zap-6', code: 'org_blocked' })
})
