// Edge Function que envia o relatório semanal de KPIs para cada org.
// Chamada apenas via pg_cron (X-Internal-Token obrigatório).
// Toda segunda-feira às 12:00 UTC = 09:00 BRT.
//
// Vault secrets necessários:
//   'weekly_report_url'      = https://<ref>.supabase.co/functions/v1/weekly-report
//   'internal_function_token' = mesmo token usado pelos outros crons

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'

// Função CRON pura: sem CORS — não deve ser acessada por browsers.
// OPTIONS retorna 405 para sinalizar que o endpoint não é para uso direto.

const SUPABASE_URL   = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SMTP_HOST      = Deno.env.get('TRANSACTIONAL_SMTP_HOST') ?? Deno.env.get('SMTP_HOST') ?? 'smtp.hostinger.com'
const SMTP_PORT      = parseInt(Deno.env.get('TRANSACTIONAL_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER      = Deno.env.get('TRANSACTIONAL_SMTP_USER') ?? Deno.env.get('SMTP_USER') ?? ''
const SMTP_PASS      = Deno.env.get('TRANSACTIONAL_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_NAME      = Deno.env.get('TRANSACTIONAL_SMTP_FROM_NAME') ?? 'DizPara'
const FROM_EMAIL     = Deno.env.get('TRANSACTIONAL_SMTP_FROM_EMAIL') ?? Deno.env.get('SMTP_FROM_EMAIL') ?? 'noreply@dizpara.com'

interface HotLead {
  id: string
  name: string
  lead_score: number
  category: string | null
  city: string | null
}

// Intervalo mínimo entre execuções (55 min) — evita duplo disparo do cron.
const DEBOUNCE_MINUTES = 55

Deno.serve(async (req) => {
  // Função CRON pura: OPTIONS não é suportado.
  if (req.method === 'OPTIONS') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  // Apenas server-to-server via X-Internal-Token (mesmo padrão dos outros crons)
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  const expectedToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  if (!expectedToken || internalToken !== expectedToken) {
    console.warn('[weekly-report] token rejeitado')
    return jsonResponse({ error: 'Forbidden — server-to-server only' }, 403)
  }

  if (!SMTP_USER || !SMTP_PASS) {
    console.error('[weekly-report] SMTP secrets nao configurados')
    return jsonResponse({ error: 'SMTP nao configurado' }, 500)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Fase 20.3: try/catch global — antes, uma exceção fora do loop por-org
  // (ex.: nodemailer.createTransport, insert em cron_runs) derrubava o
  // handler inteiro sem resposta JSON controlada nem log estruturado.
  try {

  // Debounce: impede duplo disparo verificando execução recente na tabela cron_runs.
  const debounceThreshold = new Date(Date.now() - DEBOUNCE_MINUTES * 60 * 1000).toISOString()
  const { data: recentRun } = await supabase
    .from('cron_runs')
    .select('ran_at')
    .eq('job_name', 'weekly-report')
    .gte('ran_at', debounceThreshold)
    .maybeSingle()

  if (recentRun) {
    console.warn('[weekly-report] execução ignorada — debounce ativo (ran_at:', recentRun.ran_at, ')')
    return jsonResponse({ skipped: true, reason: 'debounce' }, 200)
  }

  // Registra esta execução antes de processar
  await supabase
    .from('cron_runs')
    .insert({ job_name: 'weekly-report', ran_at: new Date().toISOString() })

  // Busca todas as orgs (filtramos por atividade abaixo)
  const { data: orgs, error: orgsErr } = await supabase
    .from('organizations')
    .select('id, name')
    .order('created_at', { ascending: true })

  if (orgsErr) {
    console.error('[weekly-report] erro ao buscar orgs:', orgsErr)
    return jsonResponse({ error: 'Falha ao buscar orgs' }, 500)
  }

  if (!orgs?.length) {
    return jsonResponse({ sent: 0, message: 'Nenhuma org encontrada' }, 200)
  }

  const weekAgo = new Date()
  weekAgo.setDate(weekAgo.getDate() - 7)
  const weekAgoIso = weekAgo.toISOString()

  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })

  let sent = 0
  const errors: string[] = []

  // Processa orgs em chunks de 5 para evitar timeout da Edge Function (60s).
  const CHUNK_SIZE = 5

  async function processOrg(org: { id: string; name: string | null }): Promise<void> {
    // Destinatário: primeiro membro (owner) da org
    const { data: owner } = await supabase
      .from('profiles')
      .select('id, name')
      .eq('org_id', org.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!owner) return

    const { data: { user: ownerUser } } = await supabase.auth.admin.getUserById(owner.id)
    if (!ownerUser?.email) return

    // KPIs da semana em paralelo
    const [leadsResp, hotResp, topResp] = await Promise.all([
      supabase
        .from('leads')
        .select('*', { count: 'exact', head: true })
        .eq('org_id', org.id)
        .gte('created_at', weekAgoIso),
      supabase
        .from('leads')
        .select('*', { count: 'exact', head: true })
        .eq('org_id', org.id)
        .gte('created_at', weekAgoIso)
        .gte('lead_score', 71),
      // Fase 30.2: faltava o mesmo filtro de semana que hotResp já tem —
      // sem isso, "Top leads quentes" mostrava sempre os 3 leads mais
      // quentes de TODA a história da org, sem relação com a semana do
      // relatório (os mesmos 3 leads antigos toda semana).
      supabase
        .from('leads')
        .select('id, name, lead_score, category, city')
        .eq('org_id', org.id)
        .gte('created_at', weekAgoIso)
        .gte('lead_score', 71)
        .order('lead_score', { ascending: false, nullsFirst: false })
        .limit(3),
    ])

    const newLeads = leadsResp.count ?? 0
    const hotLeads = hotResp.count ?? 0
    const topLeads = (topResp.data ?? []) as HotLead[]

    // Não envia relatório para orgs sem atividade na semana
    if (newLeads === 0 && hotLeads === 0) return

    const userName = (owner.name ?? '').split(' ')[0] || ownerUser.email.split('@')[0]
    const html = buildWeeklyReportHtml({ userName, orgName: org.name ?? '', newLeads, hotLeads, topLeads })

    await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: ownerUser.email,
      subject: `📊 Resumo semanal — ${newLeads} lead${newLeads !== 1 ? 's' : ''} capturado${newLeads !== 1 ? 's' : ''}`,
      html,
    })

    sent++
    console.log(`[weekly-report] enviado para org=${org.id} email=${ownerUser.email}`)
  }

  for (let i = 0; i < orgs.length; i += CHUNK_SIZE) {
    const chunk = orgs.slice(i, i + CHUNK_SIZE)
    await Promise.all(
      chunk.map(async (org) => {
        try {
          await processOrg(org)
        } catch (e) {
          const msg = `org=${org.id}: ${e}`
          errors.push(msg)
          console.error(`[weekly-report] erro ${msg}`)
        }
      }),
    )
  }

  return jsonResponse({ sent, errors: errors.length ? errors : undefined }, 200)
  } catch (err) {
    console.error('[weekly-report] erro inesperado:', err instanceof Error ? err.message : String(err))
    return jsonResponse({ error: 'Erro ao gerar relatórios semanais' }, 500)
  }
})

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!),
  )
}

function buildWeeklyReportHtml(opts: {
  userName: string
  orgName: string
  newLeads: number
  hotLeads: number
  topLeads: HotLead[]
}): string {
  const { userName, orgName, newLeads, hotLeads, topLeads } = opts

  const topLeadsRows = topLeads.map((l) => {
    const details = [l.category, l.city].filter(Boolean).join(' · ')
    return `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f0f0f0;font-size:14px;color:#333;">
          ${escapeHtml(l.name)}
          ${details ? `<br><span style="color:#888;font-size:12px;">${escapeHtml(details)}</span>` : ''}
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #f0f0f0;text-align:right;font-weight:700;color:#008BFE;font-size:15px;">
          ${l.lead_score} pts
        </td>
      </tr>`
  }).join('')

  const topLeadsSection = topLeads.length > 0 ? `
    <h3 style="font-size:14px;color:#333;margin:24px 0 12px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;">
      🏆 Top leads quentes
    </h3>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
      ${topLeadsRows}
    </table>` : ''

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Resumo semanal DizPara</title>
</head>
<body style="margin:0;padding:0;background:#f2f4f8;font-family:Arial,Helvetica,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f2f4f8;padding:40px 16px;">
    <tr><td align="center">
      <table width="580" cellpadding="0" cellspacing="0"
             style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08);max-width:100%;">

        <!-- Header -->
        <tr>
          <td style="background:linear-gradient(135deg,#0A0A93 0%,#008BFE 100%);padding:36px 40px;text-align:center;">
            <p style="color:#BCE34F;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;margin:0 0 8px;">
              Relatório Semanal
            </p>
            <h1 style="color:#fff;font-size:26px;font-weight:800;margin:0;">DizPara</h1>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="padding:36px 40px;">

            <p style="color:#444;font-size:16px;line-height:1.5;margin:0 0 28px;">
              Olá, <strong>${escapeHtml(userName)}</strong>! Aqui está o resumo desta semana
              para <strong>${escapeHtml(orgName)}</strong>:
            </p>

            <!-- KPI Cards -->
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
              <tr>
                <td width="50%" style="padding:0 8px 0 0;vertical-align:top;">
                  <div style="background:#f0f7ff;border-radius:10px;padding:22px;text-align:center;">
                    <p style="font-size:40px;font-weight:800;color:#008BFE;margin:0;line-height:1;">${newLeads}</p>
                    <p style="font-size:13px;color:#555;margin:8px 0 0;">Leads capturados</p>
                  </div>
                </td>
                <td width="50%" style="padding:0 0 0 8px;vertical-align:top;">
                  <div style="background:#fffbeb;border-radius:10px;padding:22px;text-align:center;">
                    <p style="font-size:40px;font-weight:800;color:#f59e0b;margin:0;line-height:1;">${hotLeads}</p>
                    <p style="font-size:13px;color:#555;margin:8px 0 0;">Leads quentes 🔥</p>
                  </div>
                </td>
              </tr>
            </table>

            ${topLeadsSection}

            <!-- CTA -->
            <div style="text-align:center;margin-top:28px;">
              <a href="https://dizpara.com/leads?sortBy=score&minScore=71"
                 style="display:inline-block;background:#008BFE;color:#fff;text-decoration:none;
                        padding:14px 32px;border-radius:8px;font-size:15px;font-weight:700;">
                Ver todos os leads →
              </a>
            </div>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#f9f9fb;padding:20px 40px;text-align:center;border-top:1px solid #eee;">
            <p style="color:#aaa;font-size:12px;margin:0;line-height:1.5;">
              Você recebe este email como administrador de
              <strong style="color:#888;">${escapeHtml(orgName)}</strong> no DizPara.<br>
              Próximo relatório na segunda-feira.
            </p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`
}
