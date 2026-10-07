// Task 13 do plano BSUID: mensagem `system` do tipo `user_changed_user_id`.
// Só roda com BSUID_SUPPORT ligado (o gate fica em index.ts; aqui o interruptor é
// ligado em cada teste). Prova o que o handler faz, o que NÃO faz (não grava
// mensagem, não cria lead, não pontua) e que nada pessoal vai para o log.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { makeFake, type Row } from '../_shared/whatsapp/identity-test-fake.ts'
import { handleSystemMessage, parseBsuidChange } from './handle-system-message.ts'
import type { MetaMessage } from './extract-meta.ts'

const ORG = 'org-1'
const PHONE = '5581999990001'
const OLD = 'US.OLDBSUID0000001'
const NEW = 'US.NEWBSUID0000002'
const NEW_PARENT = 'US.ENT.NEWPARENT00003'
const NAME = 'Maria Segredo'
const CTX = { instanceId: 'inst-1', orgId: ORG, wabaId: 'WABA-1' }

function withFlag<T>(fn: () => Promise<T>): Promise<T> {
  const prev = Deno.env.get('BSUID_SUPPORT')
  Deno.env.set('BSUID_SUPPORT', 'on')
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

function systemMsg(over: Partial<MetaMessage> = {}, system: Partial<NonNullable<MetaMessage['system']>> = {}): MetaMessage {
  return {
    from: PHONE, id: 'wamid.SYS1', timestamp: '1791396000', type: 'system',
    system: {
      body: `User ${NAME} changed from ${OLD} to ${NEW}`, wa_id: PHONE,
      user_id: NEW, parent_user_id: NEW_PARENT, type: 'user_changed_user_id', ...system,
    },
    ...over,
  }
}

function tablesWithOld(): Record<string, Row[]> {
  return {
    lead_whatsapp_identities: [
      { id: 'idn-old', org_id: ORG, lead_id: 'lead-1', bsuid: OLD, parent_bsuid: null, username: null, last_seen_at: new Date().toISOString() },
    ],
    leads: [{ id: 'lead-1', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null }],
  }
}

const byPhone = (known: Record<string, string>) => (phone: string) => Promise.resolve(known[phone] ? { id: known[phone] } : null)

// ─── parseBsuidChange ───

Deno.test('parseBsuidChange - lê "changed from <antigo> to <novo>" quando o novo bate com o user_id', () => {
  assertEquals(parseBsuidChange(`User ${NAME} changed from ${OLD} to ${NEW}`, NEW), OLD)
})

Deno.test('parseBsuidChange - sem coincidir com o user_id, sem formato de BSUID ou sem corpo: null', () => {
  assertEquals(parseBsuidChange(`User ${NAME} changed from ${OLD} to US.OUTRO00000009`, NEW), null)
  assertEquals(parseBsuidChange('User Maria changed from +55 81 9999-0001 to +55 81 9999-0002', NEW), null)
  assertEquals(parseBsuidChange(undefined, NEW), null)
  assertEquals(parseBsuidChange('', NEW), null)
})

Deno.test('parseBsuidChange - o NOME do perfil (controlado pelo usuário) não consegue forjar o BSUID antigo', () => {
  const forged = `User x changed from US.VICTIM00000001 to ${NEW} changed from ${OLD} to ${NEW}`
  assertEquals(parseBsuidChange(forged, NEW), OLD)
  // nome que termina imitando o formato, com o trecho real depois
  assertEquals(parseBsuidChange(`User changed from US.VICTIM00000001 to changed from ${OLD} to ${NEW}`, NEW), OLD)
  // nada depois do "to <novo>" pode ser aceito (âncora no fim)
  assertEquals(parseBsuidChange(`User changed from US.VICTIM00000001 to ${NEW} e mais texto`, NEW), null)
})

Deno.test('parseBsuidChange - entrada enorme não trava (limite de tamanho)', () => {
  const started = performance.now()
  assertEquals(parseBsuidChange('changed from ' + 'a'.repeat(200_000), NEW), null)
  assertEquals(performance.now() - started < 500, true)
})

// ─── handleSystemMessage ───

Deno.test('system - tipo que não é user_changed_user_id: ignorado, ZERO consultas, log sem PII', async () => {
  const { client, calls } = makeFake(tablesWithOld())
  const { result, logs } = await captureLogs(() => withFlag(() =>
    handleSystemMessage(client, systemMsg({}, { type: 'user_changed_number' }), CTX, { findLeadByPhone: byPhone({ [PHONE]: 'lead-1' }) })))
  assertEquals(result, 'ignored')
  assertEquals(calls.length, 0)
  assertEquals(logs.includes(PHONE) || logs.includes(NAME) || logs.includes(NEW), false)
})

Deno.test('system - lead achado pelo BSUID anterior (ou pelo telefone): liga o BSUID novo, marca o antigo como substituído e não grava mensagem', async () => {
  const tables = tablesWithOld()
  const { client } = makeFake(tables)
  const { result, logs } = await captureLogs(() => withFlag(() =>
    handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: byPhone({ [PHONE]: 'lead-1' }) })))
  assertEquals(result, 'identity_updated')

  const novo = tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!
  assertEquals(novo.lead_id, 'lead-1')
  assertEquals(novo.parent_bsuid, NEW_PARENT)
  assertEquals(novo.linked_via, 'system_message')
  assertEquals(novo.waba_id, 'WABA-1')
  assertEquals(typeof tables.lead_whatsapp_identities.find(r => r.bsuid === OLD)!.superseded_at, 'string')
  assertEquals(novo.superseded_at ?? null, null)

  // Não é uma conversa: nada de mensagem, lead novo ou pontuação.
  assertEquals(Object.keys(tables).sort(), ['lead_whatsapp_identities', 'leads', 'whatsapp_webhook_dedup'])
  assertEquals(tables.whatsapp_webhook_dedup.length, 1)
  for (const secret of [PHONE, NAME, OLD, NEW, NEW_PARENT, 'wamid.SYS1']) assertEquals(logs.includes(secret), false, `log vazou ${secret}`)
})

Deno.test('system - sem telefone (usuário com username): acha o lead pelo BSUID ANTIGO que vem no corpo', async () => {
  const tables = tablesWithOld()
  const { client } = makeFake(tables)
  const msg = systemMsg({ from: undefined }, { wa_id: undefined })
  const result = await withFlag(() => handleSystemMessage(client, msg, CTX, { findLeadByPhone: byPhone({}) }))
  assertEquals(result, 'identity_updated')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-1')
  assertEquals(typeof tables.lead_whatsapp_identities.find(r => r.bsuid === OLD)!.superseded_at, 'string')
})

Deno.test('system - sem telefone nem corpo útil: usa o from_user_id da própria mensagem como BSUID antigo', async () => {
  const tables = tablesWithOld()
  const { client } = makeFake(tables)
  const msg = systemMsg({ from: undefined, from_user_id: OLD }, { wa_id: undefined, body: 'User' })
  const result = await withFlag(() => handleSystemMessage(client, msg, CTX, { findLeadByPhone: byPhone({}) }))
  assertEquals(result, 'identity_updated')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-1')
})

Deno.test('system - nome de perfil forjado NÃO liga o BSUID novo ao lead de outra pessoa', async () => {
  const tables = tablesWithOld()
  tables.lead_whatsapp_identities.push({ id: 'idn-vit', org_id: ORG, lead_id: 'lead-VITIMA', bsuid: 'US.VICTIM00000001', last_seen_at: new Date().toISOString() })
  tables.leads.push({ id: 'lead-VITIMA', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null })
  const { client } = makeFake(tables)
  const msg = systemMsg({ from: undefined }, {
    wa_id: undefined,
    body: `User x changed from US.VICTIM00000001 to ${NEW} changed from ${OLD} to ${NEW}`,
  })
  const result = await withFlag(() => handleSystemMessage(client, msg, CTX, { findLeadByPhone: byPhone({}) }))
  assertEquals(result, 'identity_updated')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-1')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === 'US.VICTIM00000001')!.superseded_at ?? null, null)
})

Deno.test('system - BSUID novo já pertence a OUTRO lead: não move, devolve link_failed', async () => {
  const tables = tablesWithOld()
  tables.lead_whatsapp_identities.push({ id: 'idn-new', org_id: ORG, lead_id: 'lead-OUTRO', bsuid: NEW, last_seen_at: new Date().toISOString() })
  const { client } = makeFake(tables)
  const { result, logs } = await captureLogs(() => withFlag(() =>
    handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: byPhone({ [PHONE]: 'lead-1' }) })))
  assertEquals(result, 'link_failed')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-OUTRO')
  assertEquals(logs.includes(NEW), false)
})

Deno.test('system - nenhum lead achado: no_lead, nada é criado, aviso sem PII', async () => {
  const tables: Record<string, Row[]> = { lead_whatsapp_identities: [], leads: [] }
  const { client } = makeFake(tables)
  const { result, logs } = await captureLogs(() => withFlag(() =>
    handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: byPhone({}) })))
  assertEquals(result, 'no_lead')
  assertEquals(tables.lead_whatsapp_identities.length, 0)
  assertEquals(logs.includes('sem lead correspondente'), true)
  for (const secret of [PHONE, NAME, OLD, NEW]) assertEquals(logs.includes(secret), false, `log vazou ${secret}`)
})

Deno.test('system - evento repetido (mesmo wamid): duplicate, sem nenhuma escrita nova', async () => {
  const tables = tablesWithOld()
  tables.whatsapp_webhook_dedup = [{ org_id: ORG, external_id: 'wamid.SYS1' }]
  const { client, calls } = makeFake(tables)
  const result = await withFlag(() => handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: byPhone({ [PHONE]: 'lead-1' }) }))
  assertEquals(result, 'duplicate')
  assertEquals(calls.filter(c => c.table === 'lead_whatsapp_identities').length, 0)
})

Deno.test('system - falha inesperada (BSUID anterior desconhecido e a busca por telefone lança): error, nunca propaga', async () => {
  const { client } = makeFake({ ...tablesWithOld(), lead_whatsapp_identities: [] })
  const { result } = await captureLogs(() => withFlag(() =>
    handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: () => Promise.reject(new Error('boom')) })))
  assertEquals(result, 'error')
})

Deno.test('system - lead anonimizado (LGPD) nunca é reaproveitado', async () => {
  const tables = tablesWithOld()
  tables.leads[0].lgpd_erased_at = '2026-01-01T00:00:00.000Z'
  const { client } = makeFake(tables)
  const msg = systemMsg({ from: undefined }, { wa_id: undefined })
  const result = await withFlag(() => handleSystemMessage(client, msg, CTX, { findLeadByPhone: byPhone({}) }))
  assertEquals(result, 'no_lead')
  assertEquals(tables.lead_whatsapp_identities.some(r => r.bsuid === NEW), false)
})

Deno.test('system - BSUID anterior desconhecido: o lead é achado pelo TELEFONE do próprio evento', async () => {
  const tables: Record<string, Row[]> = { ...tablesWithOld(), lead_whatsapp_identities: [] }
  const { client } = makeFake(tables)
  const result = await withFlag(() => handleSystemMessage(client, systemMsg(), CTX, { findLeadByPhone: byPhone({ [PHONE]: 'lead-1' }) }))
  assertEquals(result, 'identity_updated')
  assertEquals(tables.lead_whatsapp_identities.find(r => r.bsuid === NEW)!.lead_id, 'lead-1')
})
