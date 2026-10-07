// Task 22 do plano BSUID: quem recebe a mensagem Meta -- telefone ou BSUID.
// Regra de ouro: telefone VÁLIDO sempre vence (o caminho de hoje); o BSUID só
// entra onde hoje o envio falharia (sem telefone / telefone inválido), e só com
// BSUID_SUPPORT ligado. Nunca passa BSUID por normalizeBrazilianPhone.

import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { makeFake, type Row } from './identity-test-fake.ts'
import { loadLeadIdentities, resolveBsuidFallback, resolveBsuidForPhonelessLead, resolveMetaRecipient, type LeadIdentity } from './recipient-resolve.ts'

const ORG = 'org-1'
const WABA = 'WABA-1'
const NOW = Date.now()
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()

function identity(over: Partial<LeadIdentity> = {}): LeadIdentity {
  return { bsuid: 'US.AAAA0000000000001', parent_bsuid: null, waba_id: WABA, last_seen_at: iso(10), superseded_at: null, ...over }
}

function setFlag(on: boolean): () => void {
  const prev = Deno.env.get('BSUID_SUPPORT')
  if (on) Deno.env.set('BSUID_SUPPORT', 'on')
  else Deno.env.delete('BSUID_SUPPORT')
  return () => {
    if (prev === undefined) Deno.env.delete('BSUID_SUPPORT')
    else Deno.env.set('BSUID_SUPPORT', prev)
  }
}

function withFlag<T>(on: boolean, fn: () => T): T {
  const restore = setFlag(on)
  try {
    return fn()
  } finally {
    restore()
  }
}

async function withFlagAsync<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  const restore = setFlag(on)
  try {
    return await fn()
  } finally {
    restore()
  }
}

const INSTANCE = { wabaId: WABA }

// ─── resolveMetaRecipient ───

Deno.test('resolveMetaRecipient - telefone válido SEMPRE vence, com ou sem interruptor, com ou sem identidades', () => {
  for (const on of [false, true]) {
    const r = withFlag(on, () => resolveMetaRecipient({ phone: '(81) 99999-0001' }, [identity()], INSTANCE))
    assertEquals(r, { kind: 'phone', to: '5581999990001' })
  }
})

Deno.test('resolveMetaRecipient - interruptor DESLIGADO: sem telefone válido é null (a falha de hoje), identidades ignoradas', () => {
  assertEquals(withFlag(false, () => resolveMetaRecipient({ phone: null }, [identity()], INSTANCE)), null)
  assertEquals(withFlag(false, () => resolveMetaRecipient({ phone: '123' }, [identity()], INSTANCE)), null)
})

Deno.test('resolveMetaRecipient - LIGADO: sem telefone, ou com telefone inválido, usa o BSUID', () => {
  for (const phone of [null, undefined, '', '123', 'abc']) {
    const r = withFlag(true, () => resolveMetaRecipient({ phone }, [identity()], INSTANCE))
    assertEquals(r, { kind: 'bsuid', recipientBsuid: 'US.AAAA0000000000001', source: 'bsuid', identityBsuid: 'US.AAAA0000000000001' })
  }
})

Deno.test('resolveMetaRecipient - um BSUID guardado no campo phone nunca é tratado como telefone', () => {
  const r = withFlag(true, () => resolveMetaRecipient({ phone: 'US.13491208655302741918' }, [], INSTANCE))
  assertEquals(r, null)
})

Deno.test('resolveMetaRecipient - prefere a identidade da MESMA WABA; senão a mais recente de qualquer WABA', () => {
  const same = identity({ bsuid: 'US.SAME00000000000001', waba_id: WABA, last_seen_at: iso(500) })
  const other = identity({ bsuid: 'US.OTHER0000000000002', waba_id: 'WABA-9', last_seen_at: iso(1) })
  const preferred = withFlag(true, () => resolveMetaRecipient({ phone: null }, [other, same], INSTANCE)) as { recipientBsuid: string }
  assertEquals(preferred.recipientBsuid, 'US.SAME00000000000001')
  const onlyOther = withFlag(true, () => resolveMetaRecipient({ phone: null }, [other], INSTANCE)) as { recipientBsuid: string }
  assertEquals(onlyOther.recipientBsuid, 'US.OTHER0000000000002')
})

Deno.test('resolveMetaRecipient - entre identidades da mesma WABA, a vista mais recentemente', () => {
  const older = identity({ bsuid: 'US.OLDER000000000001', last_seen_at: iso(600) })
  const newer = identity({ bsuid: 'US.NEWER000000000002', last_seen_at: iso(5) })
  const r = withFlag(true, () => resolveMetaRecipient({ phone: null }, [older, newer], INSTANCE)) as { recipientBsuid: string }
  assertEquals(r.recipientBsuid, 'US.NEWER000000000002')
})

Deno.test('resolveMetaRecipient - identidade SUBSTITUÍDA (troca de número) nunca é usada para enviar', () => {
  const stale = identity({ superseded_at: iso(60) })
  assertEquals(withFlag(true, () => resolveMetaRecipient({ phone: null }, [stale], INSTANCE)), null)
  const fresh = identity({ bsuid: 'US.FRESH000000000003', last_seen_at: iso(300) })
  const r = withFlag(true, () => resolveMetaRecipient({ phone: null }, [stale, fresh], INSTANCE)) as { recipientBsuid: string }
  assertEquals(r.recipientBsuid, 'US.FRESH000000000003')
})

Deno.test('resolveMetaRecipient - só identidade de OUTRA WABA: com BSUID pai usa o PAI (vale entre portfólios); sem pai, o próprio BSUID', () => {
  const withParent = identity({ bsuid: 'US.OTHER0000000000002', parent_bsuid: 'US.ENT.PARENT00000005', waba_id: 'WABA-9' })
  assertEquals(withFlag(true, () => resolveMetaRecipient({ phone: null }, [withParent], INSTANCE)),
    { kind: 'bsuid', recipientBsuid: 'US.ENT.PARENT00000005', source: 'parent_bsuid', identityBsuid: 'US.OTHER0000000000002' })
  const noParent = identity({ bsuid: 'US.OTHER0000000000002', waba_id: 'WABA-9' })
  assertEquals((withFlag(true, () => resolveMetaRecipient({ phone: null }, [noParent], INSTANCE)) as { source: string }).source, 'bsuid')
})

Deno.test('resolveMetaRecipient - instância sem WABA conhecida: aceita a identidade mais recente, sem exigir WABA', () => {
  const r = withFlag(true, () => resolveMetaRecipient({ phone: null }, [identity({ waba_id: 'WABA-9' })], { wabaId: null })) as { recipientBsuid: string; source: string }
  assertEquals(r.recipientBsuid, 'US.AAAA0000000000001')
  assertEquals(r.source, 'bsuid')
})

Deno.test('resolveMetaRecipient - sem identidades: null (o resultado de hoje)', () => {
  assertEquals(withFlag(true, () => resolveMetaRecipient({ phone: null }, [], INSTANCE)), null)
})

// ─── loadLeadIdentities ───

function tables(): Record<string, Row[]> {
  return {
    lead_whatsapp_identities: [
      { org_id: ORG, lead_id: 'lead-1', bsuid: 'US.AAAA0000000000001', parent_bsuid: null, waba_id: WABA, last_seen_at: iso(5), superseded_at: null },
      { org_id: ORG, lead_id: 'lead-OUTRO', bsuid: 'US.ZZZZ0000000000009', parent_bsuid: null, waba_id: WABA, last_seen_at: iso(5), superseded_at: null },
      { org_id: 'org-2', lead_id: 'lead-1', bsuid: 'US.ORG20000000000008', parent_bsuid: null, waba_id: WABA, last_seen_at: iso(5), superseded_at: null },
    ],
  }
}

Deno.test('loadLeadIdentities - interruptor DESLIGADO: [] e ZERO consultas', async () => {
  const { client, calls } = makeFake(tables())
  assertEquals(await withFlagAsync(false, () => loadLeadIdentities(client, ORG, 'lead-1')), [])
  assertEquals(calls.length, 0)
})

Deno.test('loadLeadIdentities - LIGADO: só as identidades DAQUELE lead e DAQUELA org', async () => {
  const { client, calls } = makeFake(tables())
  const rows = await withFlagAsync(true, () => loadLeadIdentities(client, ORG, 'lead-1'))
  assertEquals(rows.map(r => r.bsuid), ['US.AAAA0000000000001'])
  assertEquals(calls.length, 1)
  assertEquals(calls[0].filters, [['eq', 'org_id', ORG], ['eq', 'lead_id', 'lead-1']])
})

Deno.test('loadLeadIdentities - erro do banco: [] e o log só tem o código (nunca o BSUID)', async () => {
  const { client } = makeFake(tables(), { errors: { 'lead_whatsapp_identities.select': { code: '42501', message: 'denied US.AAAA0000000000001' } } })
  const warns: string[] = []
  const original = console.warn
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')) }
  try {
    assertEquals(await withFlagAsync(true, () => loadLeadIdentities(client, ORG, 'lead-1')), [])
  } finally {
    console.warn = original
  }
  assertEquals(warns.join('\n').includes('42501'), true)
  assertEquals(warns.join('\n').includes('US.AAAA'), false)
})

Deno.test('loadLeadIdentities - entrada vazia: [] sem consultar', async () => {
  const { client, calls } = makeFake(tables())
  assertEquals(await withFlagAsync(true, () => loadLeadIdentities(client, '', 'lead-1')), [])
  assertEquals(await withFlagAsync(true, () => loadLeadIdentities(client, ORG, '')), [])
  assertEquals(calls.length, 0)
})

// ─── resolveBsuidFallback (o ponto único que os motores de envio chamam) ───

Deno.test('resolveBsuidFallback - interruptor DESLIGADO: null e ZERO consultas', async () => {
  const { client, calls } = makeFake(tables())
  assertEquals(await withFlagAsync(false, () => resolveBsuidFallback(client, ORG, 'lead-1', { phone: null }, WABA)), null)
  assertEquals(calls.length, 0)
})

Deno.test('resolveBsuidFallback - telefone VÁLIDO: null e ZERO consultas (o caminho de hoje nem encosta na tabela)', async () => {
  const { client, calls } = makeFake(tables())
  assertEquals(await withFlagAsync(true, () => resolveBsuidFallback(client, ORG, 'lead-1', { phone: '(81) 99999-0001' }, WABA)), null)
  assertEquals(calls.length, 0)
})

Deno.test('resolveBsuidFallback - sem telefone e com identidade: devolve o destinatário BSUID (uma consulta)', async () => {
  const { client, calls } = makeFake(tables())
  const r = await withFlagAsync(true, () => resolveBsuidFallback(client, ORG, 'lead-1', { phone: null }, WABA))
  assertEquals(r, { kind: 'bsuid', recipientBsuid: 'US.AAAA0000000000001', source: 'bsuid', identityBsuid: 'US.AAAA0000000000001' })
  assertEquals(calls.length, 1)
})

Deno.test('resolveBsuidFallback - telefone inválido e com identidade: usa o BSUID', async () => {
  const { client } = makeFake(tables())
  const r = await withFlagAsync(true, () => resolveBsuidFallback(client, ORG, 'lead-1', { phone: '123' }, WABA))
  assertEquals(r?.kind, 'bsuid')
})

Deno.test('resolveBsuidFallback - sem telefone e SEM identidade: null (a falha de hoje continua valendo)', async () => {
  const { client } = makeFake(tables())
  assertEquals(await withFlagAsync(true, () => resolveBsuidFallback(client, ORG, 'lead-SEM-IDENTIDADE', { phone: null }, WABA)), null)
})

Deno.test('resolveBsuidFallback - erro ao ler as identidades: null (nunca derruba o envio)', async () => {
  const { client } = makeFake(tables(), { errors: { 'lead_whatsapp_identities.select': { code: '42501', message: 'denied' } } })
  const original = console.warn
  console.warn = () => {}
  try {
    assertEquals(await withFlagAsync(true, () => resolveBsuidFallback(client, ORG, 'lead-1', { phone: null }, WABA)), null)
  } finally {
    console.warn = original
  }
})

// ─── resolveBsuidForPhonelessLead (lead SEM telefone nos motores de automação) ───
// trigger-processor/flow-processor abortam ANTES do ramo Meta quando o lead não tem
// telefone; este passo resolve a instância sozinho e só deixa passar o que é Meta + identidade.

function phonelessTables(provider = 'meta_official'): Record<string, Row[]> {
  return {
    ...tables(),
    whatsapp_instances: [{ id: 'inst-1', org_id: ORG, provider, waba_id: WABA }],
  }
}

Deno.test('resolveBsuidForPhonelessLead - interruptor DESLIGADO: null e ZERO consultas (a automação segue abortando como hoje)', async () => {
  const { client, calls } = makeFake(phonelessTables())
  assertEquals(await withFlagAsync(false, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', 'inst-1')), null)
  assertEquals(calls.length, 0)
})

Deno.test('resolveBsuidForPhonelessLead - instância Meta e lead com identidade: devolve o destinatário BSUID', async () => {
  const { client } = makeFake(phonelessTables())
  const r = await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', 'inst-1'))
  assertEquals(r?.kind, 'bsuid')
  assertEquals(r?.recipientBsuid, 'US.AAAA0000000000001')
})

Deno.test('resolveBsuidForPhonelessLead - instância EVOLUTION: null e NÃO consulta identidades (Evolution nunca recebe BSUID)', async () => {
  const { client, calls } = makeFake(phonelessTables('evolution'))
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', 'inst-1')), null)
  assertEquals(calls.every(c => c.table === 'whatsapp_instances'), true)
})

Deno.test('resolveBsuidForPhonelessLead - instância de OUTRA org ou inexistente: null (nunca cruza organização)', async () => {
  const { client } = makeFake(phonelessTables())
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, 'org-2', 'lead-1', 'inst-1')), null)
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', 'inst-nao-existe')), null)
})

Deno.test('resolveBsuidForPhonelessLead - sem instância informada, ou lead sem identidade: null', async () => {
  const { client } = makeFake(phonelessTables())
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', undefined)), null)
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-SEM-IDENTIDADE', 'inst-1')), null)
})

Deno.test('resolveBsuidForPhonelessLead - erro ao ler a instância: null (nunca derruba a automação)', async () => {
  const { client } = makeFake(phonelessTables(), { errors: { 'whatsapp_instances.select': { code: '42501', message: 'denied' } } })
  assertEquals(await withFlagAsync(true, () => resolveBsuidForPhonelessLead(client, ORG, 'lead-1', 'inst-1')), null)
})
