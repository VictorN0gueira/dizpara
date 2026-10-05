// Testes do applyOptOutSignal — fonte única usada pelos 2 webhooks + e-mail inbound.
// Cobre: optout (unsubscribed_whatsapp vs _email + nota), pause, flag, propagação
// de erro do PostgREST (lição CLAUDE.md — ignorar `.error` virou silêncio).

import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { applyOptOutSignal } from './apply.ts'
import type { OptOutSignal } from './detect.ts'

interface Op {
  table: string
  op: 'select' | 'update' | 'insert'
  payload?: Record<string, unknown>
  patch?: Record<string, unknown>
  filterCol?: string
  filterVal?: unknown
}

function fakeSupabase(
  seedLead: { name: string | null; notes: string | null },
  opts: {
    updateErrorPayload?: { message: string } // devolvido como { error } (não lança!)
    insertErrorPayload?: { message: string }
    selectErrorPayload?: { message: string }
  } = {},
) {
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
                  if (opts.selectErrorPayload) return { data: null, error: opts.selectErrorPayload }
                  return { data: seedLead, error: null }
                },
              }
            },
          }
        },
        update(patch: Record<string, unknown>) {
          return {
            async eq(col: string, val: unknown) {
              ops.push({ table, op: 'update', patch, filterCol: col, filterVal: val })
              if (opts.updateErrorPayload) return { error: opts.updateErrorPayload }
              return { error: null }
            },
          }
        },
        async insert(row: Record<string, unknown>) {
          ops.push({ table, op: 'insert', payload: row })
          if (opts.insertErrorPayload) return { error: opts.insertErrorPayload }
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
  const notes = update.patch!.notes as string
  assertEquals(notes.startsWith('nota anterior\n'), true)
  assertEquals(notes.includes('Descadastrado via WhatsApp'), true)
  const notif = ops.find(o => o.op === 'insert' && o.table === 'notifications')!
  assertEquals((notif.payload!.title as string).includes('🚫'), true)
  assertEquals((notif.payload!.title as string).includes('Fulana'), true)
})

Deno.test('optout e-mail: grava unsubscribed_email (não _whatsapp)', async () => {
  const { client, ops } = fakeSupabase({ name: 'Fulana', notes: '' })
  await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L1', orgId: 'O1', channel: 'email' })
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(update.patch!.unsubscribed_email, true)
  assertEquals(update.patch!.unsubscribed_whatsapp, undefined)
  assertEquals((update.patch!.notes as string).includes('Descadastrado via e-mail'), true)
})

Deno.test('optout: lead sem notes → só a nota nova (sem \\n sobrando)', async () => {
  const { client, ops } = fakeSupabase({ name: null, notes: null })
  await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L1', orgId: 'O1', channel: 'whatsapp' })
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals((update.patch!.notes as string).startsWith('Descadastrado'), true)
})

// ─── PAUSE ──────────────────────────────────────────────────────────────────
Deno.test('pause: grava contact_pause_at + reason; notificação ⏸️ com palavra e trecho', async () => {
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
  assertEquals(body.includes('para de me mandar'), true, 'palavra tem que aparecer no body')
  assertEquals(body.includes('olha, para de me mandar isso'), true, 'trecho tem que aparecer no body')
  const meta = notif.payload!.metadata as Record<string, unknown>
  assertEquals(meta.action_kind, 'confirm_optout')
  assertEquals(meta.detected_phrase, 'para de me mandar')
})

// ─── FLAG ───────────────────────────────────────────────────────────────────
Deno.test('flag: grava contact_flag_at; corpo deixa claro que NÃO pausou', async () => {
  const { client, ops } = fakeSupabase({ name: 'Ciclana', notes: null })
  const sig = baseSignal('flag', { phrase: 'sem interesse', category: 'sem_interesse', excerpt: 'obrigada mas sem interesse' })
  const r = await applyOptOutSignal({ supabase: client, signal: sig, leadId: 'L3', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'flag')
  const update = ops.find(o => o.op === 'update' && o.table === 'leads')!
  assertEquals(typeof update.patch!.contact_flag_at, 'string')
  assertEquals(update.patch!.contact_flag_reason, 'sem_interesse: "sem interesse"')
  const notif = ops.find(o => o.op === 'insert' && o.table === 'notifications')!
  assertEquals((notif.payload!.body as string).includes('NÃO foi pausado'), true)
})

// ─── Validação de .error do PostgREST (CRÍTICO) ──────────────────────────────
Deno.test('CRÍTICO: UPDATE que devolve {error} (RLS, trigger) NÃO reporta sucesso', async () => {
  // Antes dessa versão, applyOptOutSignal ignorava `error` e devolvia acted:'optout'
  // sem ter descadastrado nada — exatamente a lição `data`/`error` do CLAUDE.md.
  const { client } = fakeSupabase(
    { name: null, notes: null },
    { updateErrorPayload: { message: 'new row violates row-level security policy' } },
  )
  const r = await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L4', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'none', 'erro no update NUNCA pode reportar sucesso')
  assert(r.error?.message.includes('leads.update(optout)'))
  assert(r.error?.message.includes('row-level security'))
})

Deno.test('CRÍTICO: INSERT da notificação com erro também devolve {acted:none}', async () => {
  const { client } = fakeSupabase(
    { name: 'X', notes: null },
    { insertErrorPayload: { message: 'notifications pkey conflict' } },
  )
  const r = await applyOptOutSignal({ supabase: client, signal: baseSignal('pause'), leadId: 'L5', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'none')
  assert(r.error?.message.includes('notifications.insert(pause)'))
})

Deno.test('CRÍTICO: SELECT inicial com erro também devolve {acted:none}', async () => {
  const { client } = fakeSupabase(
    { name: 'X', notes: null },
    { selectErrorPayload: { message: 'connection lost' } },
  )
  const r = await applyOptOutSignal({ supabase: client, signal: baseSignal('optout'), leadId: 'L6', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'none')
  assert(r.error?.message.includes('leads.select'))
})

Deno.test('nunca lança: exceção inesperada também vira {acted:none, error}', async () => {
  const client = {
    from: () => { throw new Error('boom inesperado') },
  }
  const r = await applyOptOutSignal({ supabase: client as unknown as Parameters<typeof applyOptOutSignal>[0]['supabase'], signal: baseSignal('pause'), leadId: 'L7', orgId: 'O1', channel: 'whatsapp' })
  assertEquals(r.acted, 'none')
  assertEquals(r.error?.message, 'boom inesperado')
})
