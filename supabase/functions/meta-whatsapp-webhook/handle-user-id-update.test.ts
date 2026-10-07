// Task 14 do plano BSUID: campo assinável `user_id_update` (a Meta avisa que o
// BSUID de um usuário mudou). Fixtures no formato da documentação da Meta.
// Só roda com BSUID_SUPPORT ligado (o gate fica em index.ts).

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { makeFake, type Row } from '../_shared/whatsapp/identity-test-fake.ts'
import { handleUserIdUpdate } from './handle-user-id-update.ts'
import { MAX_ITEMS_PER_CHANGE } from './cap-items-per-change.ts'

const ORG = 'org-1'
const CTX = { orgId: ORG, wabaId: 'WABA-1' }
const PHONE = '5581999990001'

function withFlag<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  const prev = Deno.env.get('BSUID_SUPPORT')
  if (on) Deno.env.set('BSUID_SUPPORT', 'on')
  else Deno.env.delete('BSUID_SUPPORT')
  return fn().finally(() => {
    if (prev === undefined) Deno.env.delete('BSUID_SUPPORT')
    else Deno.env.set('BSUID_SUPPORT', prev)
  })
}

async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string }> {
  const original = { warn: console.warn, log: console.log, error: console.error }
  const lines: string[] = []
  const sink = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
  console.warn = sink
  console.log = sink
  console.error = sink
  try {
    const result = await fn()
    return { result, logs: lines.join('\n') }
  } finally {
    console.warn = original.warn
    console.log = original.log
    console.error = original.error
  }
}

interface Item { wa_id?: string; user_id?: { previous?: string; current?: string }; parent_user_id?: { previous?: string; current?: string } }

function item(previous: string, current: string, extra: Partial<Item> = {}): Item {
  return {
    user_id: { previous, current },
    parent_user_id: { previous: 'US.ENT.OLDPARENT0001', current: 'US.ENT.NEWPARENT0002' },
    ...extra,
  }
}

function value(...items: Item[]) {
  return { messaging_product: 'whatsapp', metadata: { phone_number_id: 'PNID-1' }, user_id_update: items }
}

function tables(): Record<string, Row[]> {
  const now = new Date().toISOString()
  return {
    lead_whatsapp_identities: [
      { id: 'idn-a', org_id: ORG, lead_id: 'lead-A', bsuid: 'US.AAAAOLD0000001', last_seen_at: now },
      { id: 'idn-b', org_id: ORG, lead_id: 'lead-B', bsuid: 'US.BBBBOLD0000002', last_seen_at: now },
    ],
    leads: [
      { id: 'lead-A', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null },
      { id: 'lead-B', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null },
    ],
  }
}

const noPhone = () => Promise.resolve(null)

Deno.test('user_id_update - BSUID anterior conhecido: liga o novo (e o pai) ao mesmo lead e substitui o antigo', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX, value(item('US.AAAAOLD0000001', 'US.AAAANEW0000011')), { findLeadByPhone: noPhone }))
  assertEquals(r, { updated: 1, skipped: 0 })
  const novo = t.lead_whatsapp_identities.find(x => x.bsuid === 'US.AAAANEW0000011')!
  assertEquals(novo.lead_id, 'lead-A')
  assertEquals(novo.parent_bsuid, 'US.ENT.NEWPARENT0002')
  assertEquals(novo.linked_via, 'user_id_update')
  assertEquals(novo.waba_id, 'WABA-1')
  assertEquals(typeof t.lead_whatsapp_identities.find(x => x.bsuid === 'US.AAAAOLD0000001')!.superseded_at, 'string')
})

Deno.test('user_id_update - vários itens na mesma entrega: cada um vai para o SEU lead', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX,
    value(item('US.AAAAOLD0000001', 'US.AAAANEW0000011'), item('US.BBBBOLD0000002', 'US.BBBBNEW0000022')), { findLeadByPhone: noPhone }))
  assertEquals(r, { updated: 2, skipped: 0 })
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === 'US.AAAANEW0000011')!.lead_id, 'lead-A')
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === 'US.BBBBNEW0000022')!.lead_id, 'lead-B')
})

Deno.test('user_id_update - anterior desconhecido: usa o wa_id do evento para achar o lead', async () => {
  const t = tables()
  t.lead_whatsapp_identities = []
  const { client } = makeFake(t)
  const asked: string[] = []
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX,
    value(item('US.NAOCONHECIDO0001', 'US.NOVO00000000003', { wa_id: PHONE })),
    { findLeadByPhone: p => { asked.push(p); return Promise.resolve({ id: 'lead-B' }) } }))
  assertEquals(r, { updated: 1, skipped: 0 })
  assertEquals(asked, [PHONE])
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === 'US.NOVO00000000003')!.lead_id, 'lead-B')
})

Deno.test('user_id_update - sem lead (anterior desconhecido e sem telefone): ignorado, nada é criado, log sem PII', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const { result, logs } = await captureLogs(() => withFlag(true, () =>
    handleUserIdUpdate(client, CTX, value(item('US.NAOCONHECIDO0001', 'US.NOVO00000000003', { wa_id: PHONE })), { findLeadByPhone: noPhone })))
  assertEquals(result, { updated: 0, skipped: 1 })
  assertEquals(calls.filter(c => c.op !== 'select').length, 0)
  for (const secret of [PHONE, 'US.NAOCONHECIDO0001', 'US.NOVO00000000003']) assertEquals(logs.includes(secret), false, `log vazou ${secret}`)
})

Deno.test('user_id_update - item malformado (sem current, sem previous, ou iguais) é pulado sem consultar nada', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX, value(
    { user_id: { previous: 'US.AAAAOLD0000001' } },
    { user_id: { current: 'US.AAAANEW0000011' } },
    { user_id: { previous: 'US.SAME00000000009', current: 'US.SAME00000000009' } },
    {},
  ), { findLeadByPhone: noPhone }))
  assertEquals(r, { updated: 0, skipped: 4 })
  assertEquals(calls.length, 0)
})

Deno.test('user_id_update - repetição do mesmo evento é idempotente (não duplica identidade)', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const v = value(item('US.AAAAOLD0000001', 'US.AAAANEW0000011'))
  await withFlag(true, () => handleUserIdUpdate(client, CTX, v, { findLeadByPhone: noPhone }))
  const sizeAfterFirst = t.lead_whatsapp_identities.length
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX, v, { findLeadByPhone: noPhone }))
  assertEquals(r.updated, 1)
  assertEquals(t.lead_whatsapp_identities.length, sizeAfterFirst)
})

Deno.test('user_id_update - BSUID novo já é de OUTRO lead: não move (skipped)', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const r = await withFlag(true, () => handleUserIdUpdate(client, CTX, value(item('US.AAAAOLD0000001', 'US.BBBBOLD0000002')), { findLeadByPhone: noPhone }))
  assertEquals(r, { updated: 0, skipped: 1 })
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === 'US.BBBBOLD0000002')!.lead_id, 'lead-B')
})

Deno.test(`user_id_update - teto de ${MAX_ITEMS_PER_CHANGE} itens por entrega: o resto é ignorado e avisado`, async () => {
  const t = tables()
  t.lead_whatsapp_identities = []
  const { client } = makeFake(t)
  const items = Array.from({ length: MAX_ITEMS_PER_CHANGE + 20 }, (_, i) => item(`US.PREV${String(i).padStart(8, '0')}`, `US.CURR${String(i).padStart(8, '0')}`, { wa_id: PHONE }))
  const { result, logs } = await captureLogs(() => withFlag(true, () =>
    handleUserIdUpdate(client, CTX, value(...items), { findLeadByPhone: () => Promise.resolve({ id: 'lead-A' }) })))
  assertEquals(result.updated, MAX_ITEMS_PER_CHANGE)
  assertEquals(logs.includes(String(MAX_ITEMS_PER_CHANGE)), true)
})

Deno.test('user_id_update - um item que falha não impede os seguintes', async () => {
  const t = tables()
  t.lead_whatsapp_identities = []
  const { client } = makeFake(t)
  let n = 0
  const r = await captureLogs(() => withFlag(true, () => handleUserIdUpdate(client, CTX,
    value(item('US.PREVBOOM0000001', 'US.CURRBOOM0000001', { wa_id: PHONE }), item('US.PREVOK000000002', 'US.CURROK000000002', { wa_id: PHONE })),
    { findLeadByPhone: () => (++n === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({ id: 'lead-A' })) })))
  assertEquals(r.result, { updated: 1, skipped: 1 })
  assertEquals(t.lead_whatsapp_identities.some(x => x.bsuid === 'US.CURROK000000002'), true)
})

Deno.test('user_id_update - value ausente ou user_id_update que não é lista: nada acontece, sem lançar', async () => {
  const { client, calls } = makeFake(tables())
  for (const v of [undefined, {}, { user_id_update: 'x' }, { user_id_update: null }, { user_id_update: [] }]) {
    const r = await withFlag(true, () => handleUserIdUpdate(client, CTX, v as never, { findLeadByPhone: noPhone }))
    assertEquals(r, { updated: 0, skipped: 0 })
  }
  assertEquals(calls.length, 0)
})

Deno.test('user_id_update - interruptor DESLIGADO: nada é consultado nem gravado', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const r = await withFlag(false, () => handleUserIdUpdate(client, CTX, value(item('US.AAAAOLD0000001', 'US.AAAANEW0000011')), { findLeadByPhone: noPhone }))
  assertEquals(r, { updated: 0, skipped: 1 })
  assertEquals(calls.length, 0)
})
