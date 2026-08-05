// Correção pós-plano Anti-ban v3 (2026-07-31): reconciliação periódica do
// status real de conexão de TODAS as instâncias WhatsApp — ver o comentário
// completo em _shared/wa-connection-check.ts sobre o achado que motivou isto
// (queda real, silenciosa, sem notificação, por até 24h em produção).
//
// Disparada por pg_cron a cada 10min (353_wa_connection_reconcile_cron.sql)
// via net.http_post — mesmo padrão exato de check-asn-connectivity
// (352_asn_connectivity_check.sql): token interno, service_role, sem auth de
// usuário.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reconcileConnectedInstances, pruneGhostInstances } from '../_shared/wa-connection-check.ts'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) {
    console.warn('[check-wa-connections] token rejeitado')
    return new Response(JSON.stringify({ error: 'Forbidden — server-to-server only' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  try {
    const result = await reconcileConnectedInstances(supabase, EVO_URL, EVO_KEY)
    if (result.disconnected.length > 0) {
      console.warn('[check-wa-connections] instâncias reconciliadas para disconnected:', JSON.stringify(result.disconnected))
    }

    const prune = await pruneGhostInstances(supabase, EVO_URL, EVO_KEY)
    if (prune.deleted.length > 0) {
      console.warn('[check-wa-connections] instâncias fantasma apagadas (ausentes da Evolution):', JSON.stringify(prune.deleted))
    }

    return new Response(JSON.stringify({ ok: true, ...result, prune }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await logError(supabase, { functionName: 'check-wa-connections', error: e })
    console.error('[check-wa-connections] falhou:', msg)
    return new Response(JSON.stringify({ ok: false, error: 'Erro ao reconciliar conexões' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
