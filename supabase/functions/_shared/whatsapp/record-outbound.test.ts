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
