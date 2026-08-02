import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

interface ScheduledSearch {
  id: string
  org_id: string
  query: string
  location: string
  max_results: number
}

// Limite de buscas processadas por chamada para evitar estourar o timeout
const MAX_BATCH = 5

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Apenas chamadas internas — pg_cron usa CRON_SECRET; outras chamadas internas
  // (Edge Function → Edge Function) usam SUPABASE_SERVICE_ROLE_KEY
  const auth = req.headers.get('Authorization')
  const valid = [SERVICE_KEY, CRON_SECRET].filter(Boolean).map(t => `Bearer ${t}`)
  if (!auth || !valid.includes(auth)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

    // Cleanup de buscas travadas em 'running' há mais de 10 minutos.
    // Se a invocação anterior do cron crashou antes de concluir, a linha fica
    // presa em 'running' indefinidamente bloqueando re-tentativas futuras.
    await supabase
      .from('scheduled_searches')
      .update({ status: 'failed', error_msg: 'Timeout — processo anterior não finalizou' })
      .eq('status', 'running')
      .lt('started_at', new Date(Date.now() - 10 * 60_000).toISOString())

    // Busca agendamentos vencidos
    const { data: due } = await supabase
      .from('scheduled_searches')
      .select('id, org_id, query, location, max_results')
      .eq('status', 'pending')
      .lte('scheduled_at', new Date().toISOString())
      .order('scheduled_at', { ascending: true })
      .limit(MAX_BATCH)

    if (!due?.length) {
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const results: { id: string; status: string; inserted?: number; error?: string }[] = []

    for (const s of due as ScheduledSearch[]) {
      // Lock atômico — UPDATE só executa se ainda está pending
      const { data: locked } = await supabase
        .from('scheduled_searches')
        .update({ status: 'running', started_at: new Date().toISOString() })
        .eq('id', s.id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle()

      if (!locked) {
        // Outro worker já pegou
        results.push({ id: s.id, status: 'skipped' })
        continue
      }

      try {
        // Invoca collect-leads em modo interno (service role + org_id explícito).
        // 90s: a expansão automática (região + variações de nicho + zonas + estado ≈ 12
        // consultas com paginação) pode passar de 55s em alvos grandes. Abortar cedo
        // descolaria a contagem (collect-leads seguiria inserindo + consumindo cota do
        // lado dele enquanto aqui marcaríamos falha). Alinhado ao run-radar-scans.
        // X-Internal-Token é o que faz collect-leads reconhecer isto como chamada
        // de serviço e usar org_id do body — sem ele, cai no modo "usuário" e tenta
        // supabase.auth.getUser(SERVICE_KEY), que falha com Unauthorized (mesmo bug
        // corrigido em run-radar-scans).
        const res = await fetch(`${SUPABASE_URL}/functions/v1/collect-leads`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${SERVICE_KEY}`,
            'X-Internal-Token': INTERNAL_FUNCTION_TOKEN,
          },
          body: JSON.stringify({
            org_id: s.org_id,
            query: s.query,
            location: s.location,
            maxResults: s.max_results,
          }),
          signal: AbortSignal.timeout(90_000),
        })

        const json = await res.json() as Record<string, unknown>
        if (!res.ok) {
          throw new Error(String(json.error ?? `Erro ${res.status}`))
        }

        const insertedCount = Number(json.inserted ?? 0)
        const skippedCount = Number(json.skipped ?? 0)
        const apiCalls = Number(json.api_calls_used ?? 0)

        // Captura os IDs dos leads recém-inseridos para o relatório
        // (usa a janela de tempo: criados após started_at desta busca específica)
        const { data: newLeads } = await supabase
          .from('leads')
          .select('id')
          .eq('org_id', s.org_id)
          .eq('source', 'google_maps')
          .gte('created_at', locked.id ? new Date(Date.now() - 60_000).toISOString() : new Date().toISOString())
          .order('created_at', { ascending: false })
          .limit(insertedCount)

        const insertedIds = (newLeads ?? []).map(l => l.id)

        await supabase
          .from('scheduled_searches')
          .update({
            status: 'completed',
            completed_at: new Date().toISOString(),
            inserted_count: insertedCount,
            skipped_count: skippedCount,
            api_calls_used: apiCalls,
            inserted_lead_ids: insertedIds,
          })
          .eq('id', s.id)

        results.push({ id: s.id, status: 'completed', inserted: insertedCount })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        await logError(supabase, { functionName: 'run-scheduled-searches', error: err, orgId: s.org_id })
        await supabase
          .from('scheduled_searches')
          .update({
            status: 'failed',
            completed_at: new Date().toISOString(),
            error_msg: errMsg,
          })
          .eq('id', s.id)

        // Notifica o usuário do erro
        await supabase.from('notifications').insert({
          org_id: s.org_id,
          title: `Busca agendada falhou`,
          body: `A busca de "${s.query}" em ${s.location} falhou: ${errMsg}`,
          type: 'error',
          link: '/leads',
        })

        results.push({ id: s.id, status: 'failed', error: errMsg })
      }
    }

    return new Response(JSON.stringify({ processed: results.length, results }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('run-scheduled-searches error:', err)
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
