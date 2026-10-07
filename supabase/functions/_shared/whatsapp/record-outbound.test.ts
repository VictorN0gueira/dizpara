import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { recordOutbound } from './record-outbound.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

const FAKE_INTERACTIVE: InteractiveMessage = {
  v: 1,
  kind: 'reply',
  buttons: [{ kind: 'reply', label: 'Sim', id: 'btn1' }],
}

// deno-lint-ignore no-explicit-any
function fakeSupabase(errorResult: { message: string } | null = null): { supabase: any; getPayload: () => unknown; getTable: () => string | undefined } {
  let payload: unknown
  let table: string | undefined
  const supabase = {
    from: (t: string) => {
      table = t
      return {
        insert: (p: unknown) => {
          payload = p
          return Promise.resolve({ error: errorResult })
        },
      }
    },
  }
  return { supabase, getPayload: () => payload, getTable: () => table }
}

const BASE = {
  orgId: 'org-1', instanceId: 'inst-1', leadId: 'lead-1', phone: '5581999999999',
}

Deno.test('recordOutbound - grava body com o texto REAL renderizado, nao um generico', async () => {
  const { supabase, getPayload, getTable } = fakeSupabase()
  await recordOutbound({
    supabase, ...BASE, renderedText: 'Ola Maria, tudo bem?', waMessageId: 'wamid.1', variant: 'template', interactive: null,
  })
  assertEquals(getTable(), 'whatsapp_messages')
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.body, 'Ola Maria, tudo bem?')
  assertEquals(payload.external_id, 'wamid.1')
  assertEquals(payload.direction, 'outbound')
  assertEquals(payload.status, 'delivered')
  assertEquals(payload.org_id, 'org-1')
  assertEquals(payload.instance_id, 'inst-1')
  assertEquals(payload.lead_id, 'lead-1')
  assertEquals(payload.phone, '5581999999999')
  assertEquals('interactive_sent' in payload, false)
})

Deno.test('recordOutbound - renderedText vazio vira placeholder de midia', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({ supabase, ...BASE, renderedText: '', waMessageId: 'wamid.2', variant: 'template', interactive: null })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.body, '[mídia]')
})

Deno.test('recordOutbound - interactive_sent grava o OBJETO real (nao um booleano) quando variant=free E interactive presente', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({ supabase, ...BASE, renderedText: 'Voce tem interesse?', waMessageId: 'wamid.3', variant: 'free', interactive: FAKE_INTERACTIVE })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.interactive_sent, FAKE_INTERACTIVE)
})

Deno.test('recordOutbound - variant=free sem interativa (null) NAO grava interactive_sent', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({ supabase, ...BASE, renderedText: 'Oi', waMessageId: 'wamid.4', variant: 'free', interactive: null })
  const payload = getPayload() as Record<string, unknown>
  assertEquals('interactive_sent' in payload, false)
})

Deno.test('recordOutbound - variant=template com interactive presente (nao deveria acontecer) tambem NAO grava interactive_sent', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({ supabase, ...BASE, renderedText: 'Ola', waMessageId: 'wamid.5', variant: 'template', interactive: FAKE_INTERACTIVE })
  const payload = getPayload() as Record<string, unknown>
  assertEquals('interactive_sent' in payload, false)
})

Deno.test('recordOutbound - grava variant no payload do insert (template)', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({
    supabase, ...BASE, renderedText: 'Ola', waMessageId: 'wamid.6', variant: 'template', interactive: null,
  })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.variant, 'template')
})

Deno.test('recordOutbound - grava variant no payload do insert (free)', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({
    supabase, ...BASE, renderedText: 'Oi, tudo bem?', waMessageId: 'wamid.7', variant: 'free', interactive: null,
  })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.variant, 'free')
})

Deno.test('recordOutbound - erro no insert eh logado e nao lanca', async () => {
  const { supabase } = fakeSupabase({ message: 'boom' })
  let threw = false
  try {
    await recordOutbound({ supabase, ...BASE, renderedText: 'Oi', waMessageId: null, variant: 'free', interactive: null })
  } catch {
    threw = true
  }
  assertEquals(threw, false)
})

// ─── BSUID (Task 20 do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md) ───
// Parâmetros opcionais: sem eles o INSERT é EXATAMENTE o de sempre (mesmas chaves).

Deno.test('recordOutbound BSUID - sem bsuid, o payload tem EXATAMENTE as chaves de sempre (nenhuma coluna nova)', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({ supabase, ...BASE, renderedText: 'Oi', waMessageId: 'wamid.9', variant: 'free', interactive: null })
  assertEquals(Object.keys(getPayload() as Record<string, unknown>).sort(), [
    'body', 'direction', 'external_id', 'instance_id', 'lead_id', 'org_id', 'phone', 'sent_at', 'status', 'variant',
  ])
})

Deno.test('recordOutbound BSUID - telefone e BSUID: grava os dois (contact_bsuid / contact_parent_bsuid) e mantém o resto', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({
    supabase, ...BASE, renderedText: 'Oi', waMessageId: 'wamid.10', variant: 'template', interactive: null,
    bsuid: 'US.13491208655302741918', parentBsuid: 'US.ENT.11815799212886844830',
  })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.phone, '5581999999999')
  assertEquals(payload.contact_bsuid, 'US.13491208655302741918')
  assertEquals(payload.contact_parent_bsuid, 'US.ENT.11815799212886844830')
  assertEquals(payload.body, 'Oi')
})

Deno.test('recordOutbound BSUID - lead SEM telefone: grava só o BSUID, sem a chave phone', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({
    supabase, orgId: 'org-1', instanceId: 'inst-1', leadId: 'lead-1', phone: null,
    renderedText: 'Oi', waMessageId: 'wamid.11', variant: 'free', interactive: null, bsuid: 'US.13491208655302741918',
  })
  const payload = getPayload() as Record<string, unknown>
  assertEquals('phone' in payload && payload.phone !== null && payload.phone !== undefined, false)
  assertEquals(payload.contact_bsuid, 'US.13491208655302741918')
  assertEquals(payload.contact_parent_bsuid, null)
})

Deno.test('recordOutbound BSUID - telefone + só o BSUID pai: grava contact_parent_bsuid e contact_bsuid nulo (o CHECK da 602 exige phone OU contact_bsuid, então o pai NUNCA vai sozinho sem telefone: os motores só passam o BSUID próprio da identidade)', async () => {
  const { supabase, getPayload } = fakeSupabase()
  await recordOutbound({
    supabase, ...BASE, renderedText: 'Oi', waMessageId: 'wamid.12', variant: 'free', interactive: null, parentBsuid: 'US.ENT.11815799212886844830',
  })
  const payload = getPayload() as Record<string, unknown>
  assertEquals(payload.phone, '5581999999999')
  assertEquals(payload.contact_bsuid, null)
  assertEquals(payload.contact_parent_bsuid, 'US.ENT.11815799212886844830')
})
