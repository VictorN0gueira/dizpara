// Task 18 do plano BSUID: captura de pares BSUID <-> lead pelos `statuses`
// (delivered/read trazem `recipient_id` + `recipient_user_id`). É o caminho de
// MAIOR volume do webhook, por isso tem interruptor próprio
// (BSUID_CAPTURE_STATUSES, que ainda exige BSUID_SUPPORT) e custo limitado:
// 1 leitura em lote por requisição, no máximo 20 pares, só os ausentes.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { makeFake, type Row } from '../_shared/whatsapp/identity-test-fake.ts'
import { captureStatusPairs, MAX_STATUS_PAIRS_PER_REQUEST } from './capture-status-pairs.ts'
import type { MetaStatus } from './extract-meta.ts'

const ORG = 'org-1'
const CTX = { orgId: ORG, wabaId: 'WABA-1' }
const PHONE_A = '5581999990001'
const PHONE_B = '5581999990002'
const BSUID_A = 'US.AAAA0000000000001'
const BSUID_B = 'US.BBBB0000000000002'

async function withFlags<T>(flags: { support: boolean; statuses: boolean }, fn: () => Promise<T>): Promise<T> {
  const prev = { s: Deno.env.get('BSUID_SUPPORT'), c: Deno.env.get('BSUID_CAPTURE_STATUSES') }
  const set = (name: string, on: boolean) => (on ? Deno.env.set(name, 'on') : Deno.env.delete(name))
  set('BSUID_SUPPORT', flags.support)
  set('BSUID_CAPTURE_STATUSES', flags.statuses)
  try {
    return await fn()
  } finally {
    if (prev.s === undefined) Deno.env.delete('BSUID_SUPPORT'); else Deno.env.set('BSUID_SUPPORT', prev.s)
    if (prev.c === undefined) Deno.env.delete('BSUID_CAPTURE_STATUSES'); else Deno.env.set('BSUID_CAPTURE_STATUSES', prev.c)
  }
}

function status(over: Partial<MetaStatus> = {}): MetaStatus {
  return { id: 'wamid.OUT1', status: 'delivered', timestamp: '1791396000', recipient_id: PHONE_A, recipient_user_id: BSUID_A, ...over }
}

function phoneFinder(known: Record<string, string>) {
  const asked: string[] = []
  return { asked, find: (phone: string) => { asked.push(phone); return Promise.resolve(known[phone] ? { id: known[phone] } : null) } }
}

function tables(): Record<string, Row[]> {
  return { lead_whatsapp_identities: [], leads: [] }
}

Deno.test('captureStatusPairs - interruptores: só roda com SUPPORT e CAPTURE ligados (ZERO consultas nos demais casos)', async () => {
  for (const flags of [{ support: false, statuses: false }, { support: true, statuses: false }, { support: false, statuses: true }]) {
    const { client, calls } = makeFake(tables())
    const phones = phoneFinder({ [PHONE_A]: 'lead-A' })
    const r = await withFlags(flags, () => captureStatusPairs(client, CTX, [status()], { findLeadByPhone: phones.find }))
    assertEquals(r, { checked: 0, linked: 0 })
    assertEquals(calls.length, 0)
    assertEquals(phones.asked.length, 0)
  }
})

Deno.test('captureStatusPairs - par novo: 1 leitura em lote, acha o lead pelo telefone e liga o BSUID (via status)', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const phones = phoneFinder({ [PHONE_A]: 'lead-A' })
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [status()], { findLeadByPhone: phones.find }))
  assertEquals(r, { checked: 1, linked: 1 })
  assertEquals(calls[0].op, 'select')
  assertEquals(calls[0].filters, [['eq', 'org_id', ORG], ['in', 'bsuid', [BSUID_A]]])
  const row = t.lead_whatsapp_identities[0]
  assertEquals(row.lead_id, 'lead-A')
  assertEquals(row.bsuid, BSUID_A)
  assertEquals(row.linked_via, 'status')
  assertEquals(row.waba_id, 'WABA-1')
})

Deno.test('captureStatusPairs - par já conhecido: só a leitura em lote, nenhuma busca por telefone nem escrita', async () => {
  const t = tables()
  t.lead_whatsapp_identities.push({ id: 'i1', org_id: ORG, lead_id: 'lead-A', bsuid: BSUID_A, last_seen_at: new Date().toISOString() })
  const { client, calls } = makeFake(t)
  const phones = phoneFinder({ [PHONE_A]: 'lead-A' })
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [status(), status({ status: 'read' })], { findLeadByPhone: phones.find }))
  assertEquals(r, { checked: 1, linked: 0 })
  assertEquals(calls.map(c => c.op), ['select'])
  assertEquals(phones.asked.length, 0)
})

Deno.test('captureStatusPairs - só delivered/read com telefone E BSUID entram; sent, failed e incompletos são ignorados', async () => {
  const { client, calls } = makeFake(tables())
  const phones = phoneFinder({})
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [
    status({ status: 'sent' }),
    status({ status: 'failed' }),
    status({ recipient_id: undefined }),
    status({ recipient_user_id: undefined }),
    status({ recipient_id: BSUID_A }), // "telefone" que na verdade é BSUID
  ], { findLeadByPhone: phones.find }))
  assertEquals(r, { checked: 0, linked: 0 })
  assertEquals(calls.length, 0)
})

Deno.test('captureStatusPairs - delivered e read do MESMO BSUID viram 1 par só (dedup em memória)', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const phones = phoneFinder({ [PHONE_A]: 'lead-A' })
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX,
    [status(), status({ status: 'read' }), status({ id: 'wamid.OUT2' })], { findLeadByPhone: phones.find }))
  assertEquals(r, { checked: 1, linked: 1 })
  assertEquals(phones.asked, [PHONE_A])
  assertEquals(calls.filter(c => c.op === 'select' && c.filters.some(f => f[0] === 'in')).length, 1)
})

Deno.test(`captureStatusPairs - teto de ${MAX_STATUS_PAIRS_PER_REQUEST} pares por requisição: o resto é ignorado`, async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const phones = phoneFinder({})
  const many = Array.from({ length: MAX_STATUS_PAIRS_PER_REQUEST + 15 }, (_, i) =>
    status({ id: `wamid.${i}`, recipient_id: `55819999${String(i).padStart(5, '0')}`, recipient_user_id: `US.PAIR${String(i).padStart(10, '0')}` }))
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, many, { findLeadByPhone: phones.find }))
  assertEquals(r.checked, MAX_STATUS_PAIRS_PER_REQUEST)
  const batch = calls[0].filters.find(f => f[0] === 'in')![2] as string[]
  assertEquals(batch.length, MAX_STATUS_PAIRS_PER_REQUEST)
  assertEquals(phones.asked.length, MAX_STATUS_PAIRS_PER_REQUEST)
})

Deno.test('captureStatusPairs - telefone sem lead: nada é criado nem vinculado', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [status()], { findLeadByPhone: phoneFinder({}).find }))
  assertEquals(r, { checked: 1, linked: 0 })
  assertEquals(t.lead_whatsapp_identities.length, 0)
})

Deno.test('captureStatusPairs - dois leads, dois pares: cada BSUID vai para o SEU lead', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const phones = phoneFinder({ [PHONE_A]: 'lead-A', [PHONE_B]: 'lead-B' })
  const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [
    status(), status({ id: 'wamid.OUT2', recipient_id: PHONE_B, recipient_user_id: BSUID_B }),
  ], { findLeadByPhone: phones.find }))
  assertEquals(r, { checked: 2, linked: 2 })
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === BSUID_A)!.lead_id, 'lead-A')
  assertEquals(t.lead_whatsapp_identities.find(x => x.bsuid === BSUID_B)!.lead_id, 'lead-B')
})

Deno.test('captureStatusPairs - erro na leitura em lote: avisa só o código, não lança e não grava', async () => {
  const t = tables()
  const { client } = makeFake(t, { errors: { 'lead_whatsapp_identities.select': { code: '42501', message: `denied ${BSUID_A} ${PHONE_A}` } } })
  const warns: string[] = []
  const original = console.warn
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')) }
  try {
    const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [status()], { findLeadByPhone: phoneFinder({ [PHONE_A]: 'lead-A' }).find }))
    assertEquals(r, { checked: 1, linked: 0 })
  } finally {
    console.warn = original
  }
  assertEquals(t.lead_whatsapp_identities.length, 0)
  const joined = warns.join('\n')
  assertEquals(joined.includes('42501'), true)
  assertEquals(joined.includes(BSUID_A) || joined.includes(PHONE_A), false)
})

Deno.test('captureStatusPairs - falha na busca por telefone de um par não impede os seguintes', async () => {
  const t = tables()
  const { client } = makeFake(t)
  let n = 0
  const original = console.warn
  console.warn = () => {}
  try {
    const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, [
      status(), status({ id: 'wamid.OUT2', recipient_id: PHONE_B, recipient_user_id: BSUID_B }),
    ], { findLeadByPhone: () => (++n === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({ id: 'lead-B' })) }))
    assertEquals(r.linked, 1)
  } finally {
    console.warn = original
  }
  assertEquals(t.lead_whatsapp_identities.some(x => x.bsuid === BSUID_B), true)
})

Deno.test('captureStatusPairs - lista vazia ou inválida: nada acontece', async () => {
  const { client, calls } = makeFake(tables())
  for (const list of [[], undefined as unknown as MetaStatus[]]) {
    const r = await withFlags({ support: true, statuses: true }, () => captureStatusPairs(client, CTX, list, { findLeadByPhone: phoneFinder({}).find }))
    assertEquals(r, { checked: 0, linked: 0 })
  }
  assertEquals(calls.length, 0)
})
