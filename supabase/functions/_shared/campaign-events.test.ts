import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logCampaignEvent, logCampaignEventOnce, logBatchSent } from './campaign-events.ts'

function makeFakeSupabase(insertResult: { error: Error | null }) {
  const calls: unknown[] = []
  return {
    calls,
    from(table: string) {
      return {
        insert(payload: unknown) {
          calls.push({ table, payload })
          return Promise.resolve(insertResult)
        },
      }
    },
  }
}

Deno.test('logCampaignEvent - insere na tabela campaign_events com os campos corretos', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
    message: 'Campanha iniciada',
  })
  assertEquals(supabase.calls.length, 1)
  const call = supabase.calls[0] as { table: string; payload: Record<string, unknown> }
  assertEquals(call.table, 'campaign_events')
  assertEquals(call.payload.campaign_id, 'camp-1')
  assertEquals(call.payload.org_id, 'org-1')
  assertEquals(call.payload.event_type, 'campaign_started')
  assertEquals(call.payload.message, 'Campanha iniciada')
})

Deno.test('logCampaignEvent - severity default eh info quando omitido', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'batch_sent',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.severity, 'info')
})

Deno.test('logCampaignEvent - metadata default eh objeto vazio quando omitido', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'batch_sent',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.metadata, {})
})

Deno.test('logCampaignEvent - stepId omitido gera step_id null no payload', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.step_id, null)
})

Deno.test('logCampaignEvent - nunca lanca quando o insert falha (best-effort)', async () => {
  const supabase = makeFakeSupabase({ error: new Error('conexao perdida') })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
})

Deno.test('logCampaignEvent - nunca lanca quando o proprio client.from() lanca', async () => {
  const supabase = {
    from() {
      throw new Error('client quebrado')
    },
  }
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
})

Deno.test('logBatchSent - insere event_type batch_sent com metadata sent/failed/duration_ms', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logBatchSent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    sent: 8,
    failed: 2,
    durationMs: 1500,
  })
  assertEquals(supabase.calls.length, 1)
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.event_type, 'batch_sent')
  assertEquals(call.payload.metadata, { sent: 8, failed: 2, duration_ms: 1500 })
})

// Fake com a cadeia de leitura que logCampaignEventOnce usa (from().select().eq()...limit()) e o insert.
function makeFakeSupabaseOnce(existentes: unknown[], erroNaConsulta: Error | null = null) {
  const filtros: string[] = []
  const inserts: unknown[] = []
  const consulta = {
    select() {
      return consulta
    },
    eq(coluna: string, valor: unknown) {
      filtros.push(`eq:${coluna}=${valor}`)
      return consulta
    },
    is(coluna: string, valor: unknown) {
      filtros.push(`is:${coluna}=${valor}`)
      return consulta
    },
    limit() {
      return Promise.resolve({ data: existentes, error: erroNaConsulta })
    },
  }
  return {
    filtros,
    inserts,
    from() {
      return {
        ...consulta,
        insert(payload: unknown) {
          inserts.push(payload)
          return Promise.resolve({ error: null })
        },
      }
    },
  }
}

const EVENTO_MIDIA = { campaignId: 'camp-1', orgId: 'org-1', eventType: 'media_dropped', metadata: { reason: 'unresolved' } }

Deno.test('logCampaignEventOnce - grava quando a campanha ainda não tem evento igual, filtrando por campanha, tipo, passo e motivo', async () => {
  const supabase = makeFakeSupabaseOnce([])
  await logCampaignEventOnce(supabase, EVENTO_MIDIA)
  assertEquals(supabase.inserts.length, 1)
  assertEquals(supabase.filtros.includes('eq:campaign_id=camp-1'), true)
  assertEquals(supabase.filtros.includes('eq:event_type=media_dropped'), true)
  assertEquals(supabase.filtros.includes('is:step_id=null'), true)
  assertEquals(supabase.filtros.includes('eq:metadata->>reason=unresolved'), true)
})

Deno.test('logCampaignEventOnce - NÃO grava quando já existe um evento igual (uma linha por campanha, não uma por destinatário)', async () => {
  const supabase = makeFakeSupabaseOnce([{ id: 'e1' }])
  await logCampaignEventOnce(supabase, EVENTO_MIDIA)
  assertEquals(supabase.inserts.length, 0)
})

Deno.test('logCampaignEventOnce - com stepId filtra pelo passo; sem metadata.reason não filtra por motivo', async () => {
  const supabase = makeFakeSupabaseOnce([])
  await logCampaignEventOnce(supabase, { campaignId: 'camp-1', orgId: 'org-1', eventType: 'media_dropped', stepId: 'step-1' })
  assertEquals(supabase.filtros.includes('eq:step_id=step-1'), true)
  assertEquals(supabase.filtros.includes('is:step_id=null'), false)
  assertEquals(supabase.filtros.some((f) => f.startsWith('eq:metadata')), false)
  assertEquals(supabase.inserts.length, 1)
})

Deno.test('logCampaignEventOnce - se a checagem falha, grava mesmo assim (um evento a mais é melhor que nenhum)', async () => {
  const supabase = makeFakeSupabaseOnce([], new Error('timeout'))
  await logCampaignEventOnce(supabase, EVENTO_MIDIA)
  assertEquals(supabase.inserts.length, 1)
})

Deno.test('logCampaignEventOnce - nunca lança quando o client quebra', async () => {
  const supabase = {
    from() {
      throw new Error('client quebrado')
    },
  }
  await logCampaignEventOnce(supabase, EVENTO_MIDIA)
})
