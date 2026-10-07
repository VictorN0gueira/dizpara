// Núcleo comum da troca de BSUID (mensagem `system` e campo `user_id_update`).
// Regra de resolução: BSUID ANTERIOR primeiro (é a chave direta da rotação -- o
// telefone é justamente o que mudou), depois os telefones confiáveis que a
// própria Meta mandou. Nunca cria lead; nunca move identidade de outro lead.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { makeFake, type Row } from './identity-test-fake.ts'
import { rotateBsuid, type RotationInput } from './bsuid-rotation.ts'

const ORG = 'org-1'
const OLD = 'US.OLDBSUID0000001'
const NEW = 'US.NEWBSUID0000002'
const NEW_PARENT = 'US.ENT.NEWPARENT00003'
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

function input(over: Partial<RotationInput> = {}): RotationInput {
  return { orgId: ORG, wabaId: 'WABA-1', newBsuid: NEW, newParentBsuid: NEW_PARENT, previousBsuids: [OLD], phones: [PHONE], via: 'user_id_update', ...over }
}

function tables(): Record<string, Row[]> {
  return {
    lead_whatsapp_identities: [
      { id: 'idn-old', org_id: ORG, lead_id: 'lead-1', bsuid: OLD, parent_bsuid: null, last_seen_at: new Date().toISOString() },
    ],
    leads: [
      { id: 'lead-1', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null },
      { id: 'lead-FONE', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null },
    ],
  }
}

function phoneFinder(known: Record<string, string>) {
  const asked: string[] = []
  const find = (phone: string) => { asked.push(phone); return Promise.resolve(known[phone] ? { id: known[phone] } : null) }
  return { find, asked }
}

Deno.test('rotateBsuid - interruptor DESLIGADO: disabled, ZERO consultas (nem busca por telefone)', async () => {
  const t = tables()
  const { client, calls } = makeFake(t)
  const phones = phoneFinder({ [PHONE]: 'lead-FONE' })
  assertEquals(await withFlag(false, () => rotateBsuid(client, input(), phones.find)), 'disabled')
  assertEquals(calls.length, 0)
  assertEquals(phones.asked.length, 0)
})

Deno.test('rotateBsuid - BSUID anterior conhecido: liga o novo ao MESMO lead, substitui o antigo e nem consulta o telefone', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const phones = phoneFinder({ [PHONE]: 'lead-FONE' })
  assertEquals(await withFlag(true, () => rotateBsuid(client, input(), phones.find)), 'identity_updated')

  const novo = t.lead_whatsapp_identities.find(r => r.bsuid === NEW)!
  assertEquals(novo.lead_id, 'lead-1')
  assertEquals(novo.parent_bsuid, NEW_PARENT)
  assertEquals(novo.linked_via, 'user_id_update')
  assertEquals(novo.waba_id, 'WABA-1')
  assertEquals(typeof t.lead_whatsapp_identities.find(r => r.bsuid === OLD)!.superseded_at, 'string')
  assertEquals(phones.asked.length, 0)
})

Deno.test('rotateBsuid - anterior desconhecido, telefone confiável acha o lead: liga o novo a ele', async () => {
  const t = tables()
  t.lead_whatsapp_identities = []
  const { client } = makeFake(t)
  const phones = phoneFinder({ [PHONE]: 'lead-FONE' })
  assertEquals(await withFlag(true, () => rotateBsuid(client, input({ via: 'system_message' }), phones.find)), 'identity_updated')
  assertEquals(t.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-FONE')
  assertEquals(t.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.linked_via, 'system_message')
  assertEquals(phones.asked, [PHONE])
})

Deno.test('rotateBsuid - ninguém corresponde: no_lead e NENHUMA escrita (nunca cria lead)', async () => {
  const t = tables()
  t.lead_whatsapp_identities = []
  const { client, calls } = makeFake(t)
  assertEquals(await withFlag(true, () => rotateBsuid(client, input(), phoneFinder({}).find)), 'no_lead')
  assertEquals(calls.filter(c => c.op !== 'select').length, 0)
})

Deno.test('rotateBsuid - BSUID novo já é de OUTRO lead: link_failed, nada é movido nem substituído', async () => {
  const t = tables()
  t.lead_whatsapp_identities.push({ id: 'idn-new', org_id: ORG, lead_id: 'lead-OUTRO', bsuid: NEW, last_seen_at: new Date().toISOString() })
  const { client } = makeFake(t)
  assertEquals(await withFlag(true, () => rotateBsuid(client, input(), phoneFinder({}).find)), 'link_failed')
  assertEquals(t.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-OUTRO')
  assertEquals(t.lead_whatsapp_identities.find(r => r.bsuid === OLD)!.superseded_at ?? null, null)
})

Deno.test('rotateBsuid - anterior igual ao novo é ignorado (nada a rotacionar, nunca se auto-substitui)', async () => {
  const t = tables()
  const { client } = makeFake(t)
  const phones = phoneFinder({ [PHONE]: 'lead-FONE' })
  await withFlag(true, () => rotateBsuid(client, input({ previousBsuids: [NEW] }), phones.find))
  assertEquals(t.lead_whatsapp_identities.find(r => r.bsuid === NEW)?.superseded_at ?? null, null)
})

Deno.test('rotateBsuid - lead anonimizado (LGPD) nunca é reaproveitado, nem por BSUID nem por telefone', async () => {
  const t = tables()
  t.leads[0].lgpd_erased_at = '2026-01-01T00:00:00.000Z'
  const { client } = makeFake(t)
  assertEquals(await withFlag(true, () => rotateBsuid(client, input({ phones: [] }), phoneFinder({}).find)), 'no_lead')
  assertEquals(t.lead_whatsapp_identities.some(r => r.bsuid === NEW), false)
})
