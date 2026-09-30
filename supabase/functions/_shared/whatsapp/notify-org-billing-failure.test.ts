// supabase/functions/_shared/whatsapp/notify-org-billing-failure.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { notifyOrgBillingFailure, BILLING_FAILURE_NOTIFICATION_CATEGORY } from './notify-org-billing-failure.ts'

Deno.test('notifica quando não há notificação recente', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: null, error: null } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-1', instanceName: 'teste-zap' })
  assertEquals(inserted.length, 1)
  assertEquals(inserted[0].org_id, 'org-1')
  assertEquals(inserted[0].category, BILLING_FAILURE_NOTIFICATION_CATEGORY)
  assertEquals(inserted[0].type, 'error')
})

Deno.test('NÃO notifica de novo dentro da janela de dedup', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: { id: 'existing-notif' }, error: null } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-1', instanceName: 'teste-zap' })
  assertEquals(inserted.length, 0)
})

Deno.test('notifica mesmo se a checagem de dedup falhar (fail-open)', async () => {
  const inserted: Record<string, unknown>[] = []
  const fake = {
    from(table: string) {
      if (table !== 'notifications') throw new Error(`tabela inesperada: ${table}`)
      return {
        select() { return this },
        eq() { return this },
        gte() { return this },
        limit() { return this },
        async maybeSingle() { return { data: null, error: { message: 'timeout' } } },
        async insert(payload: Record<string, unknown>) {
          inserted.push(payload)
          return { error: null }
        },
      }
    },
  }
  await notifyOrgBillingFailure({ supabase: fake, orgId: 'org-2', instanceName: 'zap-2' })
  assertEquals(inserted.length, 1)
})
