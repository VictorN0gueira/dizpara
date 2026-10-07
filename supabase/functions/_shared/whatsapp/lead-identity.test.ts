import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { FakeTime } from 'https://deno.land/std@0.208.0/testing/time.ts'
import { findLeadByIdentity, linkIdentities, linkIdentity, looksLikeBsuid, sanitizeBsuid, supersedeIdentity, LINK_TIMEOUT_MS, LAST_SEEN_REFRESH_MS, type LinkParams } from './lead-identity.ts'
import { makeFake, type Row } from './identity-test-fake.ts'


function withFlag<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  const prev = Deno.env.get('BSUID_SUPPORT')
  if (on) Deno.env.set('BSUID_SUPPORT', 'on')
  else Deno.env.delete('BSUID_SUPPORT')
  return fn().finally(() => {
    if (prev === undefined) Deno.env.delete('BSUID_SUPPORT')
    else Deno.env.set('BSUID_SUPPORT', prev)
  })
}

async function captureWarns<T>(fn: () => Promise<T>): Promise<{ result: T; warns: string }> {
  const original = console.warn
  const lines: string[] = []
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
  try {
    const result = await fn()
    return { result, warns: lines.join('\n') }
  } finally {
    console.warn = original
  }
}

const ORG = 'org-1'
const OTHER_ORG = 'org-2'
const BSUID = 'US.TESTBSUID0001'
const PARENT = 'US.ENT.TESTPARENT01'
const NOW_ISO = () => new Date().toISOString()
const OLD_ISO = () => new Date(Date.now() - LAST_SEEN_REFRESH_MS - 60_000).toISOString()

function baseTables(): Record<string, Row[]> {
  return {
    lead_whatsapp_identities: [{ id: 'id-1', org_id: ORG, lead_id: 'lead-1', bsuid: BSUID, parent_bsuid: PARENT, username: 'usuario', last_seen_at: NOW_ISO() }],
    leads: [{ id: 'lead-1', org_id: ORG, unsubscribed_whatsapp: false, lgpd_erased_at: null }],
  }
}

// ─── findLeadByIdentity ───────────────────────────────────────────────────

Deno.test('findLeadByIdentity - interruptor DESLIGADO: null e ZERO consultas (produção de hoje)', async () => {
  const { client, calls } = makeFake(baseTables())
  const result = await withFlag(false, () => findLeadByIdentity(client, { orgId: ORG, bsuid: BSUID }))
  assertEquals(result, null)
  assertEquals(calls.length, 0)
})

Deno.test('findLeadByIdentity - acha pelo BSUID, com org_id e lgpd_erased_at IS NULL nos filtros', async () => {
  const { client, calls } = makeFake(baseTables())
  const result = await withFlag(true, () => findLeadByIdentity(client, { orgId: ORG, bsuid: BSUID }))
  assertEquals(result, { id: 'lead-1', unsubscribed_whatsapp: false })
  assertEquals(calls[0].filters, [['eq', 'org_id', ORG], ['eq', 'bsuid', BSUID]])
  assertEquals(calls[1].table, 'leads')
  assertEquals(calls[1].filters, [['eq', 'id', 'lead-1'], ['eq', 'org_id', ORG], ['is', 'lgpd_erased_at', null]])
})

Deno.test('findLeadByIdentity - devolve unsubscribed_whatsapp do lead (para o guard de opt-out)', async () => {
  const t = baseTables()
  t.leads[0].unsubscribed_whatsapp = true
  const { client } = makeFake(t)
  const result = await withFlag(true, () => findLeadByIdentity(client, { orgId: ORG, bsuid: BSUID }))
  assertEquals(result, { id: 'lead-1', unsubscribed_whatsapp: true })
})

Deno.test('findLeadByIdentity - BSUID de OUTRA org nunca casa', async () => {
  const { client } = makeFake(baseTables())
  const result = await withFlag(true, () => findLeadByIdentity(client, { orgId: OTHER_ORG, bsuid: BSUID }))
  assertEquals(result, null)
})

Deno.test('findLeadByIdentity - lead ANONIMIZADO (LGPD) nunca é reaproveitado', async () => {
  const t = baseTables()
  t.leads[0].lgpd_erased_at = '2026-10-01T00:00:00Z'
  const { client } = makeFake(t)
  const result = await withFlag(true, () => findLeadByIdentity(client, { orgId: ORG, bsuid: BSUID }))
  assertEquals(result, null)
})

Deno.test('findLeadByIdentity - sem BSUID próprio, cai no BSUID pai', async () => {
  const { client, calls } = makeFake(baseTables())
  const result = await withFlag(true, () => findLeadByIdentity(client, { orgId: ORG, bsuid: 'US.NAOEXISTE0001', parentBsuid: PARENT }))
  assertEquals(result, { id: 'lead-1', unsubscribed_whatsapp: false })
  assertEquals(calls[1].filters, [['eq', 'org_id', ORG], ['eq', 'parent_bsuid', PARENT]])
})

Deno.test('findLeadByIdentity - sem identificador plausível: null e ZERO consultas', async () => {
  for (const params of [
    { orgId: ORG },
    { orgId: ORG, bsuid: '' },
    { orgId: ORG, bsuid: 'ab' },
    { orgId: ORG, bsuid: 'x'.repeat(161) },
    { orgId: '', bsuid: BSUID },
  ]) {
    const { client, calls } = makeFake(baseTables())
    assertEquals(await withFlag(true, () => findLeadByIdentity(client, params)), null)
    assertEquals(calls.length, 0, JSON.stringify(params))
  }
})

Deno.test('findLeadByIdentity - erro do banco: null, não lança, e o log NÃO contém o BSUID nem a mensagem do erro', async () => {
  const { client } = makeFake(baseTables(), { errors: { 'lead_whatsapp_identities.select': { code: 'XX000', message: `Key (org_id, bsuid)=(${ORG}, ${BSUID})` } } })
  const { result, warns } = await captureWarns(() => withFlag(true, () => findLeadByIdentity(client, { orgId: ORG, bsuid: BSUID })))
  assertEquals(result, null)
  assertEquals(warns.includes('XX000'), true)
  assertEquals(warns.includes(BSUID), false)
})

// ─── linkIdentity ─────────────────────────────────────────────────────────

const LINK = { orgId: ORG, leadId: 'lead-1', wabaId: 'WABA-1', bsuid: 'US.TESTBSUID0002', parentBsuid: 'US.ENT.TESTPARENT02', username: '  novo_usuario  ', via: 'inbound' as const }

Deno.test('linkIdentity - interruptor DESLIGADO: false e ZERO consultas', async () => {
  const { client, calls } = makeFake(baseTables())
  assertEquals(await withFlag(false, () => linkIdentity(client, LINK)), false)
  assertEquals(calls.length, 0)
})

Deno.test('linkIdentity - identidade nova: lê, insere com os campos certos (username aparado) e devolve true', async () => {
  const { client, calls, tables } = makeFake(baseTables())
  assertEquals(await withFlag(true, () => linkIdentity(client, LINK)), true)
  assertEquals(calls.map(c => c.op), ['select', 'insert'])
  const inserted = tables.lead_whatsapp_identities.find(r => r.bsuid === 'US.TESTBSUID0002')!
  assertEquals(inserted.org_id, ORG)
  assertEquals(inserted.lead_id, 'lead-1')
  assertEquals(inserted.waba_id, 'WABA-1')
  assertEquals(inserted.parent_bsuid, 'US.ENT.TESTPARENT02')
  assertEquals(inserted.username, 'novo_usuario')
  assertEquals(inserted.linked_via, 'inbound')
})

Deno.test('linkIdentity - já ligada a ESTE lead e recente: só 1 leitura, NENHUMA escrita', async () => {
  const { client, calls } = makeFake(baseTables())
  assertEquals(await withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID, parentBsuid: PARENT, username: 'usuario', via: 'status' })), true)
  assertEquals(calls.map(c => c.op), ['select'])
})

Deno.test('linkIdentity - já ligada mas antiga (> 1 h): atualiza last_seen_at', async () => {
  const t = baseTables()
  t.lead_whatsapp_identities[0].last_seen_at = OLD_ISO()
  const { client, calls, tables } = makeFake(t)
  assertEquals(await withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID, via: 'inbound' })), true)
  assertEquals(calls.map(c => c.op), ['select', 'update'])
  assertEquals(Date.parse(tables.lead_whatsapp_identities[0].last_seen_at) > Date.parse(OLD_ISO()), true)
})

Deno.test('linkIdentity - username mudou: atualiza o username mesmo sem estar antiga', async () => {
  const { client, calls, tables } = makeFake(baseTables())
  assertEquals(await withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID, username: 'outro_nome', via: 'inbound' })), true)
  assertEquals(calls.map(c => c.op), ['select', 'update'])
  assertEquals(tables.lead_whatsapp_identities[0].username, 'outro_nome')
})

Deno.test('linkIdentity - BSUID já é de OUTRO lead: NÃO move, NÃO escreve, devolve false e avisa sem PII', async () => {
  const { client, calls, tables } = makeFake(baseTables())
  const { result, warns } = await captureWarns(() => withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-OUTRO', bsuid: BSUID, via: 'inbound' })))
  assertEquals(result, false)
  assertEquals(calls.map(c => c.op), ['select'])
  assertEquals(tables.lead_whatsapp_identities[0].lead_id, 'lead-1')
  assertEquals(warns.includes('identity_conflict'), true)
  assertEquals(warns.includes(BSUID), false)
})

Deno.test('linkIdentity - 23505 mas a releitura NÃO acha a linha vencedora (sumiu): não dá para confirmar, false (a corrida real está nos testes com racingClient)', async () => {
  const { client } = makeFake(baseTables(), { errors: { 'lead_whatsapp_identities.insert': { code: '23505', message: 'duplicate key' } } })
  assertEquals(await withFlag(true, () => linkIdentity(client, LINK)), false)
})

Deno.test('linkIdentity - erro do banco: false, não lança e o log só tem o código (nunca o BSUID)', async () => {
  const { client } = makeFake(baseTables(), { errors: { 'lead_whatsapp_identities.insert': { code: '42501', message: `denied for ${LINK.bsuid}` } } })
  const { result, warns } = await captureWarns(() => withFlag(true, () => linkIdentity(client, LINK)))
  assertEquals(result, false)
  assertEquals(warns.includes('42501'), true)
  assertEquals(warns.includes(LINK.bsuid), false)
  assertEquals(warns.includes(LINK.username.trim()), false)
})

Deno.test('linkIdentity - entrada inválida (BSUID curto, sem lead/org): false e ZERO consultas', async () => {
  for (const p of [{ ...LINK, bsuid: 'ab' }, { ...LINK, bsuid: 'x'.repeat(161) }, { ...LINK, leadId: '' }, { ...LINK, orgId: '' }]) {
    const { client, calls } = makeFake(baseTables())
    assertEquals(await withFlag(true, () => linkIdentity(client, p)), false)
    assertEquals(calls.length, 0)
  }
})

Deno.test('linkIdentity - consulta que nunca responde: desiste em 2 s e devolve false (nunca trava a mensagem)', async () => {
  const { client } = makeFake(baseTables(), { hang: ['lead_whatsapp_identities.select'] })
  const time = new FakeTime()
  try {
    const { result } = await captureWarns(() => withFlag(true, async () => {
      const pending = linkIdentity(client, LINK)
      await time.tickAsync(LINK_TIMEOUT_MS + 1)
      return await pending
    }))
    assertEquals(result, false)
  } finally {
    time.restore()
  }
})

// ─── supersedeIdentity ────────────────────────────────────────────────────

Deno.test('supersedeIdentity - interruptor DESLIGADO: false e ZERO consultas', async () => {
  const { client, calls } = makeFake(baseTables())
  assertEquals(await withFlag(false, () => supersedeIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID })), false)
  assertEquals(calls.length, 0)
})

Deno.test('supersedeIdentity - marca superseded_at SÓ da identidade daquele lead e org, ainda não substituída', async () => {
  const { client, calls, tables } = makeFake(baseTables())
  assertEquals(await withFlag(true, () => supersedeIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID })), true)
  assertEquals(calls.map(c => c.op), ['update'])
  assertEquals(calls[0].filters, [['eq', 'org_id', ORG], ['eq', 'lead_id', 'lead-1'], ['eq', 'bsuid', BSUID], ['is', 'superseded_at', null]])
  assertEquals(typeof tables.lead_whatsapp_identities[0].superseded_at, 'string')
})

Deno.test('supersedeIdentity - BSUID de OUTRO lead (ou outra org) não é tocado', async () => {
  for (const p of [{ orgId: ORG, leadId: 'lead-OUTRO', bsuid: BSUID }, { orgId: OTHER_ORG, leadId: 'lead-1', bsuid: BSUID }]) {
    const { client, tables } = makeFake(baseTables())
    await withFlag(true, () => supersedeIdentity(client, p))
    assertEquals(tables.lead_whatsapp_identities[0].superseded_at, undefined)
  }
})

Deno.test('supersedeIdentity - já substituída: não regrava (superseded_at fica com o primeiro valor)', async () => {
  const tables = baseTables()
  tables.lead_whatsapp_identities[0].superseded_at = '2026-01-01T00:00:00.000Z'
  const { client } = makeFake(tables)
  await withFlag(true, () => supersedeIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID }))
  assertEquals(tables.lead_whatsapp_identities[0].superseded_at, '2026-01-01T00:00:00.000Z')
})

Deno.test('supersedeIdentity - erro do banco: false e o log só tem o código (nunca o BSUID)', async () => {
  const { client } = makeFake(baseTables(), { errors: { 'lead_whatsapp_identities.update': { code: '42501', message: `denied for ${BSUID}` } } })
  const { result, warns } = await captureWarns(() => withFlag(true, () => supersedeIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID })))
  assertEquals(result, false)
  assertEquals(warns.includes('42501'), true)
  assertEquals(warns.includes(BSUID), false)
})

Deno.test('supersedeIdentity - entrada inválida: false e ZERO consultas', async () => {
  for (const p of [{ orgId: ORG, leadId: 'lead-1', bsuid: 'ab' }, { orgId: '', leadId: 'lead-1', bsuid: BSUID }, { orgId: ORG, leadId: '', bsuid: BSUID }]) {
    const { client, calls } = makeFake(baseTables())
    assertEquals(await withFlag(true, () => supersedeIdentity(client, p)), false)
    assertEquals(calls.length, 0)
  }
})

Deno.test('looksLikeBsuid - BSUID e BSUID pai sim; telefone, texto solto e vazios não', () => {
  assertEquals(looksLikeBsuid('US.13491208655302741918'), true)
  assertEquals(looksLikeBsuid('US.ENT.11815799212886844830'), true)
  assertEquals(looksLikeBsuid('5581999990001'), false)
  assertEquals(looksLikeBsuid('+55 81 99999-0001'), false)
  assertEquals(looksLikeBsuid('US.'), false)
  assertEquals(looksLikeBsuid(''), false)
  assertEquals(looksLikeBsuid(undefined), false)
  assertEquals(looksLikeBsuid(12345), false)
  assertEquals(looksLikeBsuid('US.' + 'x'.repeat(200)), false)
})

// ─── Correções da revisão independente (Task 30) ──────────────────────────

Deno.test('sanitizeBsuid - devolve o valor plausível e null para tudo que o CHECK/isPlausibleId recusaria (nunca derruba o INSERT de mensagem)', () => {
  assertEquals(sanitizeBsuid('US.13491208655302741918'), 'US.13491208655302741918')
  assertEquals(sanitizeBsuid('US.ENT.11815799212886844830'), 'US.ENT.11815799212886844830')
  for (const bad of ['', 'ab', 'x'.repeat(161), undefined, null, 12345, {}, ['US.X']]) {
    assertEquals(sanitizeBsuid(bad as unknown as string), null)
  }
})

// Cliente que simula a corrida: o 1º SELECT não acha nada, o INSERT perde (23505) e o 2º SELECT
// devolve a linha que a OUTRA requisição inseriu (de `winnerLeadId`).
function racingClient(winnerLeadId: string) {
  let selects = 0
  const inserts: unknown[] = []
  const client = {
    from: () => ({
      select: () => {
        // deno-lint-ignore no-explicit-any
        const chain: any = {
          eq: () => chain,
          maybeSingle: () => {
            selects++
            return Promise.resolve({
              data: selects === 1 ? null : { id: 'id-vencedor', lead_id: winnerLeadId, parent_bsuid: null, username: null, last_seen_at: new Date().toISOString() },
              error: null,
            })
          },
        }
        return chain
      },
      insert: (row: unknown) => {
        inserts.push(row)
        return Promise.resolve({ error: { code: '23505', message: 'duplicate key' } })
      },
    }),
  }
  return { client, counts: () => ({ selects, inserts: inserts.length }) }
}

Deno.test('linkIdentity - corrida 23505 cujo VENCEDOR é o MESMO lead: benigno (true)', async () => {
  const { client, counts } = racingClient('lead-1')
  assertEquals(await withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID, via: 'inbound' })), true)
  assertEquals(counts(), { selects: 2, inserts: 1 })
})

Deno.test('linkIdentity - corrida 23505 cujo vencedor é OUTRO lead: conflito (false) e aviso sem PII -- nunca "ligado" por engano', async () => {
  const { client } = racingClient('lead-OUTRO')
  const { result, warns } = await captureWarns(() => withFlag(true, () => linkIdentity(client, { orgId: ORG, leadId: 'lead-1', bsuid: BSUID, via: 'inbound' })))
  assertEquals(result, false)
  assertEquals(warns.includes('identity_conflict'), true)
  assertEquals(warns.includes(BSUID), false)
})

const mkLink = (n: number): LinkParams => ({ orgId: ORG, leadId: `lead-${n}`, bsuid: `US.LINK${String(n).padStart(10, '0')}`, via: 'inbound' })

Deno.test('linkIdentities - interruptor DESLIGADO: nada é feito e ZERO consultas', async () => {
  const { client, calls } = makeFake(baseTables())
  const r = await withFlag(false, () => linkIdentities(client, [mkLink(1), mkLink(2)]))
  assertEquals(r, { attempted: 0, linked: 0, skipped: 2 })
  assertEquals(calls.length, 0)
})

Deno.test('linkIdentities - grava todos quando cabem no orçamento', async () => {
  const tables = baseTables()
  tables.lead_whatsapp_identities = []
  const { client } = makeFake(tables)
  const r = await withFlag(true, () => linkIdentities(client, [mkLink(1), mkLink(2), mkLink(3)]))
  assertEquals(r, { attempted: 3, linked: 3, skipped: 0 })
  assertEquals(tables.lead_whatsapp_identities.length, 3)
})

Deno.test('linkIdentities - ORÇAMENTO TOTAL de tempo: ao estourar, os vínculos restantes são pulados (nunca estoura o prazo do webhook)', async () => {
  const tables = baseTables()
  tables.lead_whatsapp_identities = []
  const { client } = makeFake(tables)
  // relógio falso: 0 (início), depois 1000, 2000, 6000, ... -> o 3º vínculo já chega com o orçamento (4000) estourado.
  const times = [0, 1000, 2000, 6000, 7000, 8000]
  let i = 0
  const now = () => times[Math.min(i++, times.length - 1)]
  const { result, warns } = await captureWarns(() => withFlag(true, () => linkIdentities(client, [mkLink(1), mkLink(2), mkLink(3), mkLink(4)], 4000, now)))
  assertEquals(result, { attempted: 2, linked: 2, skipped: 2 })
  assertEquals(tables.lead_whatsapp_identities.length, 2)
  assertEquals(warns.includes('orçamento'), true)
})

Deno.test('linkIdentities - um vínculo que falha não impede os seguintes', async () => {
  const tables = baseTables()
  tables.lead_whatsapp_identities = []
  const { client } = makeFake(tables)
  const bad: LinkParams = { orgId: ORG, leadId: 'lead-x', bsuid: 'ab', via: 'inbound' } // BSUID implausível => false
  const r = await withFlag(true, () => linkIdentities(client, [bad, mkLink(2)]))
  assertEquals(r, { attempted: 2, linked: 1, skipped: 0 })
})
