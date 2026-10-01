import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logAiUsage } from './log-ai-usage.ts'

function fakeSupabase(insertResult: { error: unknown }) {
  const calls: unknown[] = []
  return {
    client: {
      from(_table: string) {
        return {
          insert: (row: unknown) => {
            calls.push(row)
            return Promise.resolve(insertResult)
          },
        }
      },
      // deno-lint-ignore no-explicit-any
    } as any,
    calls,
  }
}

Deno.test('logAiUsage - grava custo calculado pra modelo conhecido', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'qualify_leads_manual',
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputTokens: 1000,
    outputTokens: 500,
  })
  assertEquals(calls.length, 1)
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.org_id, 'org-1')
  assertEquals(row.usage_site, 'qualify_leads_manual')
  assertEquals(row.model, 'gpt-4o-mini')
  assertEquals(row.input_tokens, 1000)
  assertEquals(row.output_tokens, 500)
  assertEquals(row.cost_known, true)
  assertEquals((row.cost_usd as number) > 0, true)
})

Deno.test('logAiUsage - modelo desconhecido grava cost_known false', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: null,
    usageSite: 'generate_blog_post',
    provider: 'openai',
    model: 'modelo-futuro-desconhecido',
    inputTokens: 100,
  })
  const row = calls[0] as Record<string, unknown>
  assertEquals(row.cost_known, false)
  assertEquals(row.org_id, null)
})

Deno.test('logAiUsage - nunca lanca mesmo se o insert falhar', async () => {
  const { client } = fakeSupabase({ error: { message: 'db fora do ar' } })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'whatsapp_audio_transcription',
    provider: 'openai',
    model: 'whisper-1',
    audioSeconds: 12,
  })
  // se chegou aqui sem throw, passou
})

Deno.test('logAiUsage - grava tools_called quando informado (inclusive lista vazia)', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'trigger_processor_ai_qualify',
    provider: 'openai',
    model: 'gpt-4o',
    inputTokens: 100,
    outputTokens: 20,
    toolsCalled: ['mover_estagio_pipeline', 'registrar_nota'],
  })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'trigger_processor_ai_qualify',
    provider: 'openai',
    model: 'gpt-4o',
    inputTokens: 100,
    outputTokens: 5,
    toolsCalled: [],
  })
  assertEquals((calls[0] as Record<string, unknown>).tools_called, ['mover_estagio_pipeline', 'registrar_nota'])
  assertEquals((calls[1] as Record<string, unknown>).tools_called, [])
})

Deno.test('logAiUsage - sem toolsCalled nem envia a coluna tools_called', async () => {
  const { client, calls } = fakeSupabase({ error: null })
  await logAiUsage(client, {
    orgId: 'org-1',
    usageSite: 'qualify_leads_manual',
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputTokens: 100,
  })
  assertEquals('tools_called' in (calls[0] as Record<string, unknown>), false)
})
