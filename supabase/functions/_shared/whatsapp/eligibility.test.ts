// supabase/functions/_shared/whatsapp/eligibility.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { checkOfficialWhatsAppEligibility } from './eligibility.ts'

// deno-lint-ignore no-explicit-any
function fakeSupabaseOrg(org: { plan: string; official_whatsapp_blocked: boolean } | null, err = false): any {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve(
            err ? { data: null, error: { message: 'boom' } } : { data: org, error: null },
          ),
        }),
      }),
    }),
  }
}

Deno.test('checkOfficialWhatsAppEligibility — bloqueado pelo kill-switch', async () => {
  const r = await checkOfficialWhatsAppEligibility(
    fakeSupabaseOrg({ plan: 'business', official_whatsapp_blocked: true }),
    'org-1',
  )
  assertEquals(r, { eligible: false, reason: 'org_blocked' })
})

Deno.test('checkOfficialWhatsAppEligibility — plano sem direito', async () => {
  const r = await checkOfficialWhatsAppEligibility(
    fakeSupabaseOrg({ plan: 'basico', official_whatsapp_blocked: false }),
    'org-1',
  )
  assertEquals(r, { eligible: false, reason: 'plan_ineligible' })
})

Deno.test('checkOfficialWhatsAppEligibility — elegível (plano pro, sem bloqueio)', async () => {
  const r = await checkOfficialWhatsAppEligibility(
    fakeSupabaseOrg({ plan: 'pro', official_whatsapp_blocked: false }),
    'org-1',
  )
  assertEquals(r, { eligible: true })
})

Deno.test('checkOfficialWhatsAppEligibility — fail-open em erro de query', async () => {
  const r = await checkOfficialWhatsAppEligibility(fakeSupabaseOrg(null, true), 'org-1')
  assertEquals(r.eligible, true)
})
