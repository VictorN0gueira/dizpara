// Edge Function que envia o resumo semanal do Radar de Oportunidades por email,
// por org que tenha ao menos 1 monitor ativo. Mesmo padrão de weekly-report
// (supabase/functions/weekly-report/index.ts): cron-only, nodemailer direto,
// debounce via cron_runs, destinatário = primeiro membro (owner) da org.
// Chamada apenas via pg_cron (X-Internal-Token) — toda segunda-feira 12:10 UTC.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { radarDigestTemplate } from '../_shared/transactional-templates.ts'
import { logError } from '../_shared/log-error.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SMTP_HOST     = Deno.env.get('TRANSACTIONAL_SMTP_HOST') ?? Deno.env.get('SMTP_HOST') ?? 'smtp.hostinger.com'
const SMTP_PORT     = parseInt(Deno.env.get('TRANSACTIONAL_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER     = Deno.env.get('TRANSACTIONAL_SMTP_USER') ?? Deno.env.get('SMTP_USER') ?? ''
const SMTP_PASS     = Deno.env.get('TRANSACTIONAL_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_NAME     = Deno.env.get('TRANSACTIONAL_SMTP_FROM_NAME') ?? 'DizPara'
const FROM_EMAIL    = Deno.env.get('TRANSACTIONAL_SMTP_FROM_EMAIL') ?? Deno.env.get('SMTP_FROM_EMAIL') ?? 'noreply@dizpara.com'
const PUBLIC_API_URL = (Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com').replace(/\/$/, '')

interface MonitorRow {
  id: string
  query: string
  location: string
}
interface MonitorDigest {
  query: string
  location: string
  found: number
  accepted: number
}

// Intervalo mínimo entre execuções (55 min) — evita duplo disparo do cron.
const DEBOUNCE_MINUTES = 55

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  const expectedToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  if (!expectedToken || internalToken !== expectedToken) {
    console.warn('[send-radar-digest] token rejeitado')
    return jsonResponse({ error: 'Forbidden — server-to-server only' }, 403)
  }

  if (!SMTP_USER || !SMTP_PASS) {
    console.error('[send-radar-digest] SMTP secrets nao configurados')
    return jsonResponse({ error: 'SMTP nao configurado' }, 500)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Fase 20.3: try/catch global — mesmo padrão de weekly-report, evita que
  // uma exceção fora do loop por-org derrube o handler sem resposta JSON.
  try {

  const debounceThreshold = new Date(Date.now() - DEBOUNCE_MINUTES * 60 * 1000).toISOString()
  const { data: recentRun } = await supabase
    .from('cron_runs')
    .select('ran_at')
    .eq('job_name', 'send-radar-digest')
    .gte('ran_at', debounceThreshold)
    .maybeSingle()

  if (recentRun) {
    console.warn('[send-radar-digest] execução ignorada — debounce ativo (ran_at:', recentRun.ran_at, ')')
    return jsonResponse({ skipped: true, reason: 'debounce' }, 200)
  }

  await supabase.from('cron_runs').insert({ job_name: 'send-radar-digest', ran_at: new Date().toISOString() })

  // Só orgs com pelo menos 1 monitor ativo — bem mais restrito que "todas as orgs".
  const { data: activeMonitors, error: monitorsErr } = await supabase
    .from('radar_monitors')
    .select('org_id')
    .eq('active', true)

  if (monitorsErr) {
    console.error('[send-radar-digest] erro ao buscar monitores ativos:', monitorsErr)
    return jsonResponse({ error: 'Falha ao buscar monitores' }, 500)
  }

  const orgIds = [...new Set((activeMonitors ?? []).map(m => m.org_id as string))]
  if (orgIds.length === 0) {
    return jsonResponse({ sent: 0, message: 'Nenhuma org com monitor ativo' }, 200)
  }

  const { data: orgs } = await supabase.from('organizations').select('id, name').in('id', orgIds)

  const weekAgoIso = new Date(Date.now() - 7 * 86_400_000).toISOString()

  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })

  let sent = 0
  const errors: string[] = []

  async function processOrg(org: { id: string; name: string | null }): Promise<void> {
    // Fase 14 da auditoria (achado 14.9): sem essa checagem, uma org com
    // assinatura suspensa/cancelada continuava recebendo o resumo semanal do
    // Radar — nem faz sentido (o Radar dela já não varre nada, ver freio 1
    // de run-radar-scans) e é o tipo de email que incomoda um cliente que já
    // saiu.
    const { data: subStatus } = await supabase.rpc('check_subscription_active', { p_org_id: org.id })
    if (subStatus !== 'ok') return

    const { data: owner } = await supabase
      .from('profiles')
      .select('id, name, radar_digest_opt_out')
      .eq('org_id', org.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    if (!owner) return
    // Achado 21.2: respeita o opt-out (LGPD) — link no rodapé do e-mail
    if (owner.radar_digest_opt_out) return

    const { data: { user: ownerUser } } = await supabase.auth.admin.getUserById(owner.id)
    if (!ownerUser?.email) return

    const [monitorsResp, weekLeadsResp] = await Promise.all([
      supabase.from('radar_monitors').select('id, query, location').eq('org_id', org.id),
      supabase.from('leads').select('radar_monitor_id, radar_status')
        .eq('org_id', org.id)
        .not('radar_monitor_id', 'is', null)
        .gte('created_at', weekAgoIso),
    ])

    const monitors = (monitorsResp.data ?? []) as MonitorRow[]
    const weekLeads = weekLeadsResp.data ?? []

    const totalFound = weekLeads.length
    if (totalFound === 0) return // sem atividade na semana — não manda email vazio

    const totalAccepted = weekLeads.filter(l => l.radar_status === 'aceito').length

    const byMonitor = new Map<string, { found: number; accepted: number }>()
    for (const l of weekLeads) {
      const key = l.radar_monitor_id as string
      const entry = byMonitor.get(key) ?? { found: 0, accepted: 0 }
      entry.found++
      if (l.radar_status === 'aceito') entry.accepted++
      byMonitor.set(key, entry)
    }

    const monitorDigests: MonitorDigest[] = monitors
      .map(m => {
        const stats = byMonitor.get(m.id)
        return stats ? { query: m.query, location: m.location, found: stats.found, accepted: stats.accepted } : null
      })
      .filter((d): d is MonitorDigest => d !== null)
      .sort((a, b) => b.found - a.found)

    const userName = (owner.name ?? '').split(' ')[0] || ownerUser.email.split('@')[0]
    const unsubscribeUrl = `${PUBLIC_API_URL}/functions/v1/unsubscribe-report?id=${owner.id}&report=radar`
    const { subject, html } = radarDigestTemplate({ userName, orgName: org.name ?? '', totalFound, totalAccepted, monitorDigests, unsubscribeUrl })

    await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: ownerUser.email,
      subject,
      html,
    })

    sent++
    console.log(`[send-radar-digest] enviado para org=${org.id} email=${ownerUser.email}`)
  }

  const CHUNK_SIZE = 5
  const orgList = (orgs ?? []) as { id: string; name: string | null }[]
  for (let i = 0; i < orgList.length; i += CHUNK_SIZE) {
    const chunk = orgList.slice(i, i + CHUNK_SIZE)
    await Promise.all(chunk.map(async (org) => {
      try {
        await processOrg(org)
      } catch (e) {
        const msg = `org=${org.id}: ${e}`
        errors.push(msg)
        await logError(supabase, { functionName: 'send-radar-digest', error: e, orgId: org.id })
        console.error(`[send-radar-digest] erro ${msg}`)
      }
    }))
  }

  return jsonResponse({ sent, errors: errors.length ? errors : undefined }, 200)
  } catch (err) {
    await logError(supabase, { functionName: 'send-radar-digest', error: err })
    console.error('[send-radar-digest] erro inesperado:', err instanceof Error ? err.message : String(err))
    return jsonResponse({ error: 'Erro ao gerar resumo do Radar' }, 500)
  }
})

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
