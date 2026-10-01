import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { fetchWabaHealth } from '../_shared/whatsapp/waba-health.ts'

// Cron diário de renovação do token de acesso da Meta (WhatsApp API
// Oficial, Fase 1). Token do System User criado pela Embedded Signup
// Configuration expira em 60 dias (Meta não permite token permanente pra
// acessar WABA de terceiro). Renova qualquer instância meta_official
// vencendo em até 10 dias -- margem generosa pra tentar de novo no dia
// seguinte se uma renovação falhar (o cron roda diariamente).
//
// Acionado só por public.trigger_meta_token_refresh() (migration 518) via
// net.http_post -- autenticação Bearer CRON_SECRET, padrão idêntico a
// billing-snapshot/index.ts e run-radar-scans/index.ts (mesmo segredo
// compartilhado usado por todo cron do sistema, nunca SERVICE_KEY).
//
// Ver docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase1-conexao-design.md,
// seção "Design do cron meta-token-refresh".

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''
const META_APP_SECRET = Deno.env.get('META_APP_SECRET') ?? ''
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

// Timeout de rede em toda chamada à Graph API -- mesmo padrão estabelecido
// por meta-embedded-signup-callback/index.ts (Task 1 desta fase) e
// run-radar-scans/index.ts: sem isso, uma Graph API lenta/travada prende o
// worker da Edge Function indefinidamente.
const FETCH_TIMEOUT_MS = 15_000

// Nome usado como chave em cron_job_heartbeats (migration 543) -- consultado
// pelo watchdog check_meta_token_refresh_cron_health(), que alerta se não
// há sucesso registrado há mais de 30h. Ver comentário completo na
// migration sobre por que isso é necessário (net.http_post é assíncrono --
// cron.job_run_details por si só não revela se a Edge Function de fato
// rodou/terminou com sucesso).
const HEARTBEAT_JOB_NAME = 'meta-token-refresh'

// Best-effort: uma falha ao gravar o heartbeat nunca pode derrubar a
// resposta real do cron -- só console.error, mesmo padrão de resiliência
// do resto deste arquivo (try/catch por item, nunca propaga pra fora).
// deno-lint-ignore no-explicit-any
async function recordHeartbeat(supabase: any, patch: Record<string, unknown>): Promise<void> {
  try {
    const { error } = await supabase
      .from('cron_job_heartbeats')
      .upsert({ job_name: HEARTBEAT_JOB_NAME, ...patch }, { onConflict: 'job_name' })
    if (error) console.error('[meta-token-refresh] falha ao gravar heartbeat:', error.message)
  } catch (e) {
    console.error('[meta-token-refresh] erro inesperado ao gravar heartbeat:', e instanceof Error ? e.message : String(e))
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const auth = req.headers.get('Authorization') ?? ''
  if (auth !== `Bearer ${CRON_SECRET}` || !CRON_SECRET) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Renova quem vence em até 10 dias -- margem generosa pra tentar de novo
  // no dia seguinte se uma renovação falhar (o cron roda diariamente).
  const { data: expiring, error: fetchErr } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id')
    .eq('provider', 'meta_official')
    .lt('meta_token_expires_at', new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString())

  if (fetchErr) {
    console.error('[meta-token-refresh] falha ao buscar instâncias expirando:', fetchErr)
    await logError(supabase, { functionName: 'meta-token-refresh', error: fetchErr, context: { step: 'fetch_expiring' } })
    await recordHeartbeat(supabase, {
      last_run_at: new Date().toISOString(),
      last_error: fetchErr.message ?? String(fetchErr),
    })
    return new Response(JSON.stringify({ error: 'internal' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let renewed = 0
  let failed = 0

  // Uma instância com erro nunca pode travar as outras -- try/catch POR
  // ITEM (não um único try/catch em volta do loop inteiro), mesmo espírito
  // de resiliência que os outros crons deste projeto já têm
  // (run-radar-scans/index.ts é o precedente mais próximo).
  for (const inst of expiring ?? []) {
    try {
      const { data: currentToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
      if (tokenErr || !currentToken) {
        console.error(`[meta-token-refresh] instância ${inst.id} sem token no Vault, pulando:`, tokenErr)
        await logError(supabase, { functionName: 'meta-token-refresh', error: tokenErr ?? new Error('token vazio no Vault'), orgId: inst.org_id, context: { step: 'get_meta_token', instanceId: inst.id }, severity: 'warning' })
        failed++
        continue
      }

      let refreshRes: Response
      try {
        refreshRes = await fetch(
          `${GRAPH_BASE}/oauth/access_token?grant_type=fb_exchange_token&client_id=${META_APP_ID}&client_secret=${META_APP_SECRET}&fb_exchange_token=${encodeURIComponent(currentToken)}`,
          { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
        )
      } catch (e) {
        console.error(`[meta-token-refresh] erro de rede ao renovar token da instância ${inst.id}:`, e instanceof Error ? e.message : String(e))
        await logError(supabase, { functionName: 'meta-token-refresh', error: e, orgId: inst.org_id, context: { step: 'refresh_fetch', instanceId: inst.id } })
        failed++
        continue
      }
      if (!refreshRes.ok) {
        const errBody = await refreshRes.text()
        console.error(`[meta-token-refresh] falha ao renovar token da instância ${inst.id}:`, errBody)
        await logError(supabase, { functionName: 'meta-token-refresh', error: new Error(errBody.slice(0, 500)), orgId: inst.org_id, context: { step: 'refresh_response', instanceId: inst.id } })
        failed++
        continue
      }
      const refreshJson = await refreshRes.json() as { access_token?: string; expires_in?: number }
      if (!refreshJson.access_token) {
        console.error(`[meta-token-refresh] resposta sem access_token pra instância ${inst.id}`)
        await logError(supabase, { functionName: 'meta-token-refresh', error: new Error('resposta sem access_token'), orgId: inst.org_id, context: { step: 'refresh_response_missing_token', instanceId: inst.id } })
        failed++
        continue
      }

      // Usa o expires_in real devolvido pela Meta quando presente -- a Task 1
      // já confirmou que a resposta de oauth/access_token tem a forma
      // { access_token, expires_in }, mas o refresh (grant_type=
      // fb_exchange_token) nunca teve esse campo lido de fato até agora.
      // Sem isso, uma validade real menor que 60 dias faria o token sair da
      // janela de renovação (`< now() + 10 dias`) antes de vencer de
      // verdade -- exatamente o "cliente perde conexão sem aviso" que este
      // cron existe pra evitar. Fallback pros 60 dias documentados só se a
      // Meta não mandar expires_in.
      const expiresInMs = typeof refreshJson.expires_in === 'number' && refreshJson.expires_in > 0
        ? refreshJson.expires_in * 1000
        : 60 * 24 * 60 * 60 * 1000

      const { error: updateErr } = await supabase
        .from('whatsapp_instances')
        .update({
          // meta_access_token dispara o trigger de Vault da migration 515
          // (trg_whatsapp_instance_meta_token_vault_sync) de novo.
          meta_access_token: refreshJson.access_token,
          meta_token_expires_at: new Date(Date.now() + expiresInMs).toISOString(),
        })
        .eq('id', inst.id)

      if (updateErr) {
        console.error(`[meta-token-refresh] falha ao salvar token renovado da instância ${inst.id}:`, updateErr)
        await logError(supabase, { functionName: 'meta-token-refresh', error: updateErr, orgId: inst.org_id, context: { step: 'save_renewed_token', instanceId: inst.id } })
        failed++
      } else {
        renewed++
      }
    } catch (err) {
      // Erro inesperado (ex.: exceção não prevista acima) -- nunca pode
      // travar as outras instâncias do lote.
      console.error(`[meta-token-refresh] erro inesperado na instância ${inst.id}:`, err)
      await logError(supabase, { functionName: 'meta-token-refresh', error: err, orgId: inst.org_id, context: { step: 'unexpected', instanceId: inst.id } })
      failed++
    }
  }

  // Bloco 5 (Fase 3): saúde/pagamento da WABA -- roda em TODAS as instâncias
  // meta_official conectadas (não só as com token vencendo), já que é o
  // único cron diário deste canal e refresh_waba_health via
  // check-whatsapp-status só dispara quando alguém abre a tela de Conexões.
  const { data: allMetaInstances } = await supabase
    .from('whatsapp_instances')
    .select('id, phone_number_id')
    .eq('provider', 'meta_official')
    .eq('status', 'connected')

  for (const inst of allMetaInstances ?? []) {
    if (!inst.phone_number_id) continue
    try {
      const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
      if (tokenErr || !accessToken) continue
      const health = await fetchWabaHealth(inst.phone_number_id, accessToken)
      if (health.isGone) {
        await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', inst.id)
        continue
      }
      if (health.ok) {
        await supabase.from('whatsapp_instances').update({
          billing_status: health.billingStatus,
          billing_checked_at: new Date().toISOString(),
          waba_health: health.rawHealth,
          ...(health.qualityRating ? { quality_rating: health.qualityRating } : {}),
          ...(health.messagingLimitTier ? { messaging_limit_tier: health.messagingLimitTier } : {}),
        }).eq('id', inst.id)
      }
    } catch (e) {
      console.error(`[meta-token-refresh] falha ao checar saude da WABA da instancia ${inst.id} (Bloco 5):`, e instanceof Error ? e.message : String(e))
    }
  }

  const summary = { renewed, failed, total: (expiring ?? []).length }

  // Run inteiro chegou até aqui = sucesso do cron em si, mesmo que
  // falhas pontuais por instância tenham acontecido (já contadas em
  // `failed` e já visíveis via logError/platform_error_log individualmente
  // -- o heartbeat aqui é sobre "o cron está vivo", não "zero erros").
  await recordHeartbeat(supabase, {
    last_run_at: new Date().toISOString(),
    last_success_at: new Date().toISOString(),
    last_error: null,
    last_run_summary: summary,
  })

  return new Response(JSON.stringify(summary), {
    status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
