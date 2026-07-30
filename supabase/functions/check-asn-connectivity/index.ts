// Fase 6.5.1 do plano Anti-ban v3: sonda periódica de conectividade da VPS
// até endpoints da Meta/WhatsApp. Disparada por pg_cron a cada 15min
// (352_asn_connectivity_check.sql) via net.http_post — mesmo padrão de
// run-whatsapp-groups-sync (327).
//
// Detecta throttling de ASN (achado confirmado do plano: a Meta aplica
// rate-limit por ASN, com mensagem "Request hit ratelimit policy —
// destination matcher asn_list: <N>" — chatwoot#13540) ANTES do cliente
// perceber instâncias caindo em bloco. Roda no MESMO host/IP que a Evolution
// API usa pra falar com a Meta (self-hosted — este Edge Function container
// vive na mesma VPS, mesmo ASN 47583 confirmado no diagnóstico da Fase 0).
//
// Este probe NÃO detecta banimento de conta — só conectividade de rede.
// Ver Fase 6.6 do plano: "não existe mitigação forte na camada de rede".
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// Alvos deliberadamente leves (HEAD/GET de recurso estático) — o objetivo é
// medir alcançabilidade de rede, não fazer uma chamada de API de verdade.
const PROBE_TARGETS = [
  'https://web.whatsapp.com/',
  'https://graph.facebook.com/robots.txt',
] as const

interface ProbeResult {
  target: string
  ok: boolean
  status_code: number | null
  latency_ms: number
  error: string | null
}

async function probeTarget(target: string): Promise<ProbeResult> {
  const startedAt = Date.now()
  try {
    const res = await fetch(target, { method: 'GET', signal: AbortSignal.timeout(8_000) })
    return { target, ok: res.ok, status_code: res.status, latency_ms: Date.now() - startedAt, error: null }
  } catch (err) {
    return {
      target, ok: false, status_code: null, latency_ms: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) {
    console.warn('[check-asn-connectivity] token rejeitado')
    return new Response(JSON.stringify({ error: 'Forbidden — server-to-server only' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const results = await Promise.all(PROBE_TARGETS.map(probeTarget))

  const { error: insertErr } = await supabase.from('asn_connectivity_checks').insert(
    results.map(r => ({
      target: r.target, ok: r.ok, status_code: r.status_code, latency_ms: r.latency_ms, error: r.error,
    })),
  )
  if (insertErr) console.error('[check-asn-connectivity] falha ao gravar resultado:', insertErr.message)

  const allFailed = results.every(r => !r.ok)
  if (allFailed) {
    console.warn('[check-asn-connectivity] TODOS os alvos falharam — possível throttling de ASN:', JSON.stringify(results))
  }

  return new Response(JSON.stringify({ ok: !allFailed, results }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
