// supabase/functions/_shared/whatsapp/usage-log.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { FakeTime } from 'https://deno.land/std@0.208.0/testing/time.ts'
import { logOfficialWhatsAppUsage } from './usage-log.ts'

// Fake supabase com dispatch por tabela -- toca 2 tabelas
// (whatsapp_official_usage_log via insert, whatsapp_conversation_prices via
// select encadeado), mesmo padrão de builder "thenable" já usado em
// account-update.test.ts, mas mais simples aqui porque cada tabela só tem 1
// operação relevante por teste.
interface FakeState {
  inserted: Record<string, unknown>[]
  priceResult: { data: { price_usd: number } | null; error: { message: string } | null }
  fromCalls: string[]
}

function makeFakeState(priceUsd: number | null): FakeState {
  return {
    inserted: [],
    priceResult: priceUsd === null ? { data: null, error: null } : { data: { price_usd: priceUsd }, error: null },
    fromCalls: [],
  }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      state.fromCalls.push(table)
      if (table === 'whatsapp_official_usage_log') {
        return {
          insert(row: Record<string, unknown>) {
            state.inserted.push(row)
            return Promise.resolve({ error: null })
          },
        }
      }
      if (table === 'whatsapp_conversation_prices') {
        return {
          select() { return this },
          eq() { return this },
          lte() { return this },
          order() { return this },
          limit() { return this },
          maybeSingle: () => Promise.resolve(state.priceResult),
        }
      }
      throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
    },
  }
}

Deno.test('logOfficialWhatsAppUsage - grava linha quando billable=true e category presente', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
  })

  assertEquals(state.inserted.length, 1)
  assertEquals(state.inserted[0].category, 'MARKETING')
  assertEquals(state.inserted[0].cost_usd, 0.0625)
  assertEquals(state.inserted[0].wamid, 'wamid-1')
  assertEquals(state.inserted[0].org_id, 'org-1')
  assertEquals(state.inserted[0].instance_id, 'inst-1')
  assertEquals(state.inserted[0].country, 'BR')
  assertEquals(state.inserted[0].billable, true)
})

Deno.test('logOfficialWhatsAppUsage - grava campaign_id quando campaignId e informado', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
    campaignId: 'campaign-1',
  })

  assertEquals(state.inserted.length, 1)
  assertEquals(state.inserted[0].campaign_id, 'campaign-1')
})

Deno.test('logOfficialWhatsAppUsage - grava campaign_id nulo quando campaignId esta ausente', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
  })

  assertEquals(state.inserted.length, 1)
  assertEquals(state.inserted[0].campaign_id, null)
})

Deno.test('logOfficialWhatsAppUsage - nao grava nada quando billable=false', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: false, pricing_model: 'PMP', category: 'utility' },
  })

  assertEquals(state.inserted.length, 0)
  assertEquals(state.fromCalls.length, 0)
})

Deno.test('logOfficialWhatsAppUsage - nao grava nada quando pricing esta ausente', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: undefined,
  })

  assertEquals(state.inserted.length, 0)
})

Deno.test('logOfficialWhatsAppUsage - nao grava nada quando category esta ausente', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP' },
  })

  assertEquals(state.inserted.length, 0)
})

Deno.test('logOfficialWhatsAppUsage - grava cost_usd=0 quando nao ha preco de referencia cadastrado', async () => {
  const state = makeFakeState(null)
  const supabase = makeFakeSupabase(state)

  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'service' },
  })

  assertEquals(state.inserted.length, 1)
  assertEquals(state.inserted[0].cost_usd, 0)
})

// Achado silent-failure-hunter 2026-09-30 (Achado B): sem preço cadastrado
// pra uma categoria/país, a função silenciosamente gravava custo 0 sem
// NENHUM rastro de que uma mensagem genuinamente faturável (billable=true,
// confirmado pela Meta) pode estar sub-relatando consumo real nos painéis de
// custo. Este teste confirma que agora um console.warn explícito é emitido
// -- sem mudar o comportamento de gravar cost_usd=0 (não há preço real pra
// usar em vez disso, só diagnosticabilidade).
Deno.test('logOfficialWhatsAppUsage - loga warning explícito quando nao ha preco cadastrado (diagnosticabilidade)', async () => {
  const state = makeFakeState(null)
  const supabase = makeFakeSupabase(state)

  const originalWarn = console.warn
  const loggedCalls: unknown[][] = []
  console.warn = (...args: unknown[]) => { loggedCalls.push(args) }
  try {
    await logOfficialWhatsAppUsage({
      supabase,
      orgId: 'org-1',
      instanceId: 'inst-1',
      wamid: 'wamid-1',
      pricing: { billable: true, pricing_model: 'PMP', category: 'service' },
    })
  } finally {
    console.warn = originalWarn
  }

  const loggedMissingPrice = loggedCalls.some((call) =>
    String(call[0] ?? '').includes('sem preço cadastrado') && String(call[0] ?? '').includes('categoria=SERVICE') && String(call[0] ?? '').includes('país=BR')
  )
  assertEquals(loggedMissingPrice, true)
})

Deno.test('logOfficialWhatsAppUsage - NAO loga warning de preco ausente quando ha preco cadastrado', async () => {
  const state = makeFakeState(0.0625)
  const supabase = makeFakeSupabase(state)

  const originalWarn = console.warn
  const loggedCalls: unknown[][] = []
  console.warn = (...args: unknown[]) => { loggedCalls.push(args) }
  try {
    await logOfficialWhatsAppUsage({
      supabase,
      orgId: 'org-1',
      instanceId: 'inst-1',
      wamid: 'wamid-1',
      pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
    })
  } finally {
    console.warn = originalWarn
  }

  assertEquals(loggedCalls.length, 0)
})

Deno.test('logOfficialWhatsAppUsage - duplicate key (reentrega de webhook) nao loga como erro fatal', async () => {
  const state = makeFakeState(0.0625)
  // deno-lint-ignore no-explicit-any
  const supabase: any = {
    from(table: string) {
      if (table === 'whatsapp_official_usage_log') {
        return {
          insert: () => Promise.resolve({ error: { message: 'duplicate key value violates unique constraint "idx_whatsapp_official_usage_log_wamid"' } }),
        }
      }
      if (table === 'whatsapp_conversation_prices') {
        return {
          select() { return this },
          eq() { return this },
          lte() { return this },
          order() { return this },
          limit() { return this },
          maybeSingle: () => Promise.resolve(state.priceResult),
        }
      }
      throw new Error(`tabela inesperada: ${table}`)
    },
  }

  // Não deve lançar -- reentrega de webhook é esperada, não é erro fatal.
  await logOfficialWhatsAppUsage({
    supabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
  })
})

// `effective_from` é a data de vigência do TARIFÁRIO DA META (whatsapp_conversation_prices espelha o rate card da Meta), não uma
// data que o cliente lê — então segue o dia em UTC, igual ao frontend (src/shared/lib/whatsappConversationPrice.ts). Trocar por
// Brasília (a regra do produto vale para o que o cliente vê) faria o log de custo usar o preço antigo entre 21:00 e 24:00 de Brasília
// (00:00–03:00 UTC do dia da vigência) enquanto a estimativa do wizard já usa o novo.
Deno.test('logOfficialWhatsAppUsage - o preco vigente e buscado pelo dia em UTC (tarifario da Meta), nao pelo dia de Brasilia', async () => {
  // 01:00 UTC de 05/10 = 22:00 de 04/10 em Brasília: os dois dias DIFEREM, então o teste distingue as duas regras.
  const time = new FakeTime(new Date('2026-10-05T01:00:00.000Z'))
  try {
    const lteArgs: unknown[][] = []
    // deno-lint-ignore no-explicit-any
    const supabase: any = {
      from(table: string) {
        if (table === 'whatsapp_official_usage_log') return { insert: () => Promise.resolve({ error: null }) }
        if (table === 'whatsapp_conversation_prices') {
          return {
            select() { return this },
            eq() { return this },
            lte(...args: unknown[]) { lteArgs.push(args); return this },
            order() { return this },
            limit() { return this },
            maybeSingle: () => Promise.resolve({ data: { price_usd: 0.0625 }, error: null }),
          }
        }
        throw new Error(`tabela inesperada: ${table}`)
      },
    }

    await logOfficialWhatsAppUsage({
      supabase,
      orgId: 'org-1',
      instanceId: 'inst-1',
      wamid: 'wamid-utc',
      pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
    })

    assertEquals(lteArgs, [['effective_from', '2026-10-05']])
  } finally {
    time.restore()
  }
})
