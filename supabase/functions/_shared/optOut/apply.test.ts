// Testes do applyOptOutSignal (fonte única usada pelos 2 webhooks e pelo e-mail inbound).
// Checa os 3 ramos (optout/pause/flag) e os efeitos no lead + notifications.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { applyOptOutSignal } from './apply.ts'
import type { OptOutSignal } from './detect.ts'

// ─── Supabase falso ─────────────────────────────────────────────────────────
interface Op {
  table: string
  op: 'select' | 'update' | 'insert'
  payload?: Record<string, unknown>
  patch?: Record<string, unknown>
  filterCol?: string
  filterVal?: unknown
}

function fakeSupabase(seedLead: { name: string | null; notes: string | null }, opts: { updateError?: Error } = {}) {
  const ops: Op[] = []
  const client = {
    from(table: string) {
      return {
        select(_cols: string) {
          return {
            eq(col: string, val: unknown) {
              return {
                async maybeSingle() {
                  ops.push({ table, op: 'select', filterCol: col, filterVal: val })
                  return { data: seedLead, error: null }
                },
              }
            },
          }
        },
        update(patch: Record<string, unknown>) {
          return {
            async eq(col: string, val: unknown) {
              if (opts.updateError) throw opts.updateError
              ops.push({ table, op: 'update', patch, filterCol: col, filterVal: val })
              return { error: null }
            },
          }
        },
        async insert(row: Record<string, unknown>) {
          ops.push({ table, op: 'insert', payload: row })
          return { error: null }
        },
      }
    },
  }
  return { client, ops }
}

const baseSignal = (level: OptOutSignal['level'], extra: Partial<OptOutSignal> = {}): OptOutSignal => ({
  level,
  category: 'pedido_direto',
  phrase: 'parar',
  excerpt: 'oi quero parar isso',
  ...extra,
})

// ─── OPTOUT ─────────────────────────────────────────────────────────────────
Deno.test('optout WhatsApp: grava unsubscribed_whatsapp, nota em notes e notificação 🚫', async () => {
  const { client, ops } = fakeSupabase({ name: 'Fulana', notes: 'nota anterior' })
  const r = await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L1', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'optout')

  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(update.patch!.unsubscribed_whatsapp, true)
  assertEquals(update.patch!.unsubscribed_reason, 'opt_out')
  // notes preservou a nota anterior E adicionou a nova
  const notes = update.patch!.notes as string
  assertEquals(notes.startsWith('nota anterior\n'), true)
  assertEquals(notes.includes('Descadastrado via WhatsApp'), true)

  const notif = ops.find(o => o.op === 'insert' && o.table === 'notifications')!
  const title = notif.payload!.title as string
  assertEquals(title.includes('🚫'), true)
  assertEquals(title.includes('Fulana'), true)
})

Deno.test('optout por e-mail: grava unsubscribed_email (não _whatsapp) e usa label e-mail na nota', async () => {
  const { client, ops } = fakeSupabase({ name: 'Fulana', notes: '' })
  await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L1', orgId: 'O1', channel: 'email' })
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(update.patch!.unsubscribed_email, true)
  assertEquals(update.patch!.unsubscribed_whatsapp, undefined)
  assertEquals((update.patch!.notes as string).includes('Descadastrado via e-mail'), true)
})

Deno.test('optout: lead sem notes existentes → notes só com a nota nova (sem \\n sobrando)', async () => {
  const { client, ops } = fakeSupabase({ name: null, notes: null })
  await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L1', orgId: 'O1', channel: 'whatsapp' })
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  const notes = update.patch!.notes as string
  assertEquals(notes.startsWith('Descadastrado'), true)
})

// ─── PAUSE ──────────────────────────────────────────────────────────────────
Deno.test('pause: grava contact_pause_at + reason estruturada; notificação ⏸️ com palavra e trecho', async () => {
  const { client, ops } = fakeSupabase({ name: 'Beltrana', notes: null })
  const sig = baseSignal('pause', { phrase: 'para de me mandar', excerpt: 'olha, para de me mandar isso' })
  const r = await applyOptOutSignal({ supabase: client, signal: sig, leadId: 'L2', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'pause')
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(typeof update.patch!.contact_pause_at, 'string')
  assertEquals(update.patch!.contact_pause_reason, 'pedido_direto: "para de me mandar"')
  const notif = ops.find(o => o.op === 'insert' && o.table === 'notifications')!
  assertEquals((notif.payload!.title as string).includes('⏸️'), true)
  const body = notif.payload!.body as string
  assertEquals(body.includes('para de me mandar'), true, 'palavra detectada tem que aparecer no body')
  assertEquals(body.includes('olha, para de me mandar isso'), true, 'trecho tem que aparecer no body')
  const meta = notif.payload!.metadata as Record<string, unknown>
  assertEquals(meta.action_kind, 'confirm_optout')
  assertEquals(meta.detected_phrase, 'para de me mandar')
  assertEquals(meta.message_excerpt, 'olha, para de me mandar isso')
})

// ─── FLAG ───────────────────────────────────────────────────────────────────
Deno.test('flag: grava contact_flag_at; corpo deixa claro que o envio NÃO foi pausado', async () => {
  const { client, ops } = fakeSupabase({ name: 'Ciclana', notes: null })
  const sig = baseSignal('flag', { phrase: 'sem interesse', category: 'sem_interesse', excerpt: 'obrigada mas sem interesse' })
  const r = await applyOptOutSignal({ supabase: client, signal: sig, leadId: 'L3', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'flag')
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(typeof update.patch!.contact_flag_at, 'string')
  assertEquals(update.patch!.contact_flag_reason, 'sem_interesse: "sem interesse"')
  const notif = ops.find(o => o.op === 'insert' && o.table === 'notifications')!
  const body = notif.payload!.body as string
  assertEquals(body.includes('NÃO foi pausado'), true)
})

// ─── Erro ───────────────────────────────────────────────────────────────────
Deno.test('nunca lança: erro no update devolve {acted:"none", error} em vez de propagar', async () => {
  const { client } = fakeSupabase({ name: null, notes: null }, { updateError: new Error('boom') })
  const r = await applyOptOutSignal({ supabase: client, signal: baseSignal('pause'), leadId: 'L4', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'none')
  assertEquals(r.error?.message, 'boom')
})
