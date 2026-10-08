// supabase/functions/enrich-lead-website/index.ts
//
// Worker do enriquecimento de leads pelo site do próprio lead: reivindica linhas de `lead_enrichment_queue`, lê a home (e, se faltar
// e-mail, até 2 páginas de contato) respeitando robots.txt e grava e-mail + Instagram/Facebook/LinkedIn (empresa)/WhatsApp pelo
// RPC `settle_lead_enrichment` (migration 605). É só a cola: a lógica vive em `_shared/site-enrich/*`, toda testada.
//
// Chamado pelo cron `dizpara-lead-enrichment-heartbeat` (a cada minuto, só quando há trabalho devido) com X-Internal-Token — nunca
// pelo navegador. Termina sozinho em ~40 s (o runtime mata aos 60 s). Desligado por padrão: o interruptor vive no BANCO
// (`site_enrich_config`, migration 607) e só se liga por `site_enrich_set_config` — nenhuma variável de ambiente decide isto.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { classifyWebhookHost } from '../_shared/api/url-guard.ts'
import { safeFetch } from '../_shared/site-enrich/fetch-site.ts'
import { waitForSlot, type RateLimitDeps } from '../_shared/site-enrich/rate-limit.ts'
import { runWorkerLoop } from '../_shared/site-enrich/worker-loop.ts'
import { processRow, type ClaimedRow, type PageOptions, type SettleArgs } from '../_shared/site-enrich/worker-run.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// Cinco sites ao mesmo tempo. Cada linha tem prazo TOTAL de 20 s (o sinal vai a todo pedido: redirects lentos e corpo que pinga não
// passam disso); nenhum lote novo depois de 20 s e nenhuma página extra depois de 28 s — a invocação termina em ~40 s, abaixo dos
// 60 s do runtime (que mata a requisição sem log).
const BATCH_SIZE = 5
const START_BUDGET_MS = 20_000
const EXTRA_PAGE_BUDGET_MS = 28_000
const ROW_BUDGET_MS = 20_000

// Ritmo: teto global do worker (não disputa com o worker do Google, que usa a chave 'google-api-queue-worker') e cortesia por site.
const GLOBAL_KEY = 'enrich-website-worker'
const GLOBAL_MAX_PER_SECOND = 10
const HOST_MAX_PER_SECOND = 1
const HOST_MAX_WAIT_MS = 3_000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function hostOf(url: string): string | null {
  try { return new URL(url).hostname.toLowerCase() } catch { return null }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  const internalToken = req.headers.get('x-internal-token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) return json({ error: 'Unauthorized' }, 401)

  const svc = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)

  // Interruptor geral desligado: não reivindica nada (as linhas ficam na fila). O cron continua chamando enquanto houver trabalho
  // devido, é barato. Falha ao ler = falha fechada (503): nunca reivindicar sem saber se está ligado.
  const { data: cfg, error: cfgErr } = await svc.from('site_enrich_config').select('enabled').maybeSingle()
  if (cfgErr) {
    console.error('[enrich-lead-website] leitura do interruptor falhou:', cfgErr.message)
    return json({ error: 'config_unavailable' }, 503)
  }
  if (cfg?.enabled !== true) return json({ enabled: false })

  // Liberação por organização (ligado E antecipada OU vigência já passada — decidido no banco, `site_enrich_enabled_for`): uma
  // consulta por org por invocação. Rejeita se o banco falhar, e o núcleo trata como retry (falha fechada).
  const enabledByOrg = new Map<string, Promise<boolean>>()
  const orgEnabled = (orgId: string): Promise<boolean> => {
    let cached = enabledByOrg.get(orgId)
    if (!cached) {
      cached = (async () => {
        const { data, error } = await svc.rpc('site_enrich_enabled_for', { p_org_id: orgId })
        if (error) throw new Error(error.message)
        return data === true
      })()
      enabledByOrg.set(orgId, cached)
      cached.catch(() => enabledByOrg.delete(orgId)) // erro não fica no cache: a próxima linha da org tenta de novo
    }
    return cached
  }

  const limiter: RateLimitDeps = {
    check: async (key, max, windowSeconds) => {
      const { data, error } = await svc.rpc('check_rate_limit', { p_key: key, p_max: max, p_window_seconds: windowSeconds })
      if (error) throw new Error(error.message)
      return data === true
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  }

  const fetchPage = async (url: string, opts?: PageOptions) => {
    const global = await waitForSlot(limiter, GLOBAL_KEY, GLOBAL_MAX_PER_SECOND, 1)
    if (global !== 'ok') console.warn(`[enrich-lead-website] ritmo global: ${global}, seguindo`)
    const host = hostOf(url)
    if (host) await waitForSlot(limiter, `enrich_host:${host}`, HOST_MAX_PER_SECOND, 1, { maxWaitMs: HOST_MAX_WAIT_MS })
    return safeFetch(url, { fetchImpl: fetch, classifyHost: (u) => classifyWebhookHost(u) }, { signal: opts?.signal, anyContentType: opts?.robots === true })
  }

  // Pagamento em dia por organização (o worker roda como service_role e ignora o portão do banco — CLAUDE.md): uma consulta por org
  // por invocação. Rejeita se o banco falhar, e o núcleo trata como retry (falha fechada).
  const paymentByOrg = new Map<string, Promise<boolean>>()
  const orgActive = (orgId: string): Promise<boolean> => {
    let cached = paymentByOrg.get(orgId)
    if (!cached) {
      cached = (async () => {
        const { data, error } = await svc.rpc('check_subscription_active', { p_org_id: orgId })
        if (error) throw new Error(error.message)
        return data === 'ok'
      })()
      paymentByOrg.set(orgId, cached)
      cached.catch(() => paymentByOrg.delete(orgId)) // erro não fica no cache: a próxima linha da org tenta de novo
    }
    return cached
  }

  // Lista de domínios bloqueados por pedido do dono do site (migration 606). Recebe o ORIGIN já normalizado pelo núcleo; rejeitar =
  // falha fechada (o núcleo vira retry), nunca ler o site sem saber se está bloqueado.
  const isDomainBlocked = async (origin: string): Promise<boolean> => {
    const { data, error } = await svc.rpc('_site_enrich_blocked', { p_website: origin })
    if (error) throw new Error(error.message)
    return data === true
  }

  const settle = async (a: SettleArgs): Promise<void> => {
    const { data, error } = await svc.rpc('settle_lead_enrichment', {
      p_queue_id: a.queueId, p_attempt: a.attempt, p_outcome: a.outcome, p_reason: a.reason, p_contacts: a.contacts,
      p_pages: a.pages, p_bytes: a.bytes, p_duration_ms: a.durationMs,
    })
    if (error) throw new Error(error.message)
    // o banco recusa com {ok:false} (linha já concluída por outra invocação, outcome inválido): não é erro do worker, só visibilidade
    if (data && (data as { ok?: boolean }).ok === false) {
      console.warn(`[enrich-lead-website] settle recusado (${(data as { error?: string }).error ?? '?'}) para a linha ${a.queueId}`)
    }
  }

  try {
    const summary = await runWorkerLoop({
      claim: async (batchSize) => {
        const { data, error } = await svc.rpc('claim_lead_enrichment_requests', { p_batch_size: batchSize })
        if (error) throw new Error(error.message)
        return (data ?? []) as ClaimedRow[]
      },
      processRow: (row, canContinue) => processRow(row, { fetchPage, settle, now: () => Date.now(), canContinue, orgEnabled, orgActive, isDomainBlocked, rowBudgetMs: ROW_BUDGET_MS }),
      now: () => Date.now(),
    }, { batchSize: BATCH_SIZE, startBudgetMs: START_BUDGET_MS, extraPageBudgetMs: EXTRA_PAGE_BUDGET_MS })
    return json(summary)
  } catch (e) {
    console.error('[enrich-lead-website] laço falhou:', e instanceof Error ? e.message : 'erro')
    return json({ error: 'worker_failed' }, 500)
  }
})
