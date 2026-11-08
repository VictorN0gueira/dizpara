import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import nodemailer from 'npm:nodemailer'
import { classifyEmailError } from '../_shared/send-errors.ts'
import { isRetryEligible, calcRetryAfter, MAX_RETRIES } from '../_shared/retry-policy.ts'
import { logCampaignEvent, logBatchSent } from '../_shared/campaign-events.ts'
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
import { isPublicHttpUrlResolved } from '../_shared/evolution.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logError } from '../_shared/log-error.ts'
import { isUnsafeSmtpHost } from '../_shared/smtp-ssrf-guard.ts'

// CORS: reflect origin only for known-good origins. Wildcard ('*') would allow
// any site to call this function with the user's credentials via CSRF.
function corsHeaders(origin: string | null) {
  const allowed = origin && (
    /^https?:\/\/localhost(:\d+)?$/.test(origin) ||
    /^https:\/\/([\w-]+\.)?dizpara\.com$/.test(origin)
  )
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
  if (allowed) headers['Access-Control-Allow-Origin'] = origin!
  return headers
}

const CORS_OPTIONS = (origin: string | null) => ({
  ...corsHeaders(origin),
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
})

const BATCH_SIZE = 50

// Circuit-breaker de saúde da conta SMTP: falhas REAIS de envio consecutivas
// (não desconexão de rede pontual, que já é reportada como erro individual) que
// pausam a campanha. Sinal de credencial revogada, IP bloqueado pelo provedor,
// ou uma sequência de contatos com endereço inválido — continuar só piora a
// reputação da conta. Reseta a cada envio bem-sucedido. Mesmo threshold e
// filosofia do WhatsApp (ver send-whatsapp/index.ts).
const CIRCUIT_BREAKER_THRESHOLD = 5

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
// Domínio branded pros links de rastreamento/descadastro enviados a leads —
// evita expor o domínio de infraestrutura self-hosted (supabase.vnone.com.br).
const PUBLIC_API_URL = Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'

interface TrackingLink { id: string; original: string }

// LGPD Art. 7º I: todo e-mail comercial deve incluir link de descadastro,
// independente de rastreamento (pixel/cliques) estar ligado ou não —
// desligar tracking_enabled desativa métricas, nunca o opt-out.
function appendUnsubscribeFooter(html: string, recipientId: string, baseUrl: string, pixel = ''): string {
  const trackBase = `${baseUrl}/functions/v1/track`
  const unsubscribeUrl = `${trackBase}/u/${recipientId}`
  const footer = `${pixel}
<div style="margin-top:40px;padding-top:20px;border-top:1px solid #e2e8f0;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <p style="font-size:13px;color:#64748b;margin:0 0 14px 0;line-height:1.6;">
    Não quer mais receber nossos e-mails?
  </p>
  <a href="${unsubscribeUrl}"
     style="display:inline-block;background-color:#f1f5f9;color:#475569;text-decoration:none;padding:10px 28px;border-radius:8px;font-size:13px;font-weight:500;border:1px solid #cbd5e1;line-height:1.4;">
    Descadastrar-me desta lista
  </a>
</div>`

  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${footer}</body>`)
  return html + footer
}

// Injeta pixel 1×1 e reescreve links HTTP(S) para rastreamento de cliques,
// além do footer de descadastro (sempre presente, ver appendUnsubscribeFooter).
// Retorna o HTML modificado e a lista de links a serem persistidos.
function buildTrackedHtml(
  html: string,
  recipientId: string,
  baseUrl: string,
  _campaignType: string,
): { html: string; links: TrackingLink[] } {
  const links: TrackingLink[] = []
  const trackBase = `${baseUrl}/functions/v1/track`

  // Reescreve href="https://..." e href='https://...'
  const result = html.replace(/href=(["'])(https?:\/\/[^"'>\s]+)\1/gi, (_match, q, url) => {
    const id = crypto.randomUUID()
    links.push({ id, original: url })
    return `href=${q}${trackBase}/c/${id}${q}`
  })

  const pixel = `<img src="${trackBase}/p/${recipientId}" width="1" height="1" border="0" alt="" style="display:none;mso-hide:all">`

  return { html: appendUnsubscribeFooter(result, recipientId, baseUrl, pixel), links }
}

// Verifica horário de funcionamento (UTC-3, Brasília).
// Mesmo padrão de send-whatsapp/index.ts: null/null = filtro desativado pelo
// usuário (envia a qualquer hora); um único lado nulo usa o padrão 08:00-18:00
// pro lado que falta, em vez de desativar o filtro inteiro (bug antigo aqui —
// campanha com só work_hours_start virava 24h/dia por e-mail).
const DEFAULT_WORK_START = '08:00'
const DEFAULT_WORK_END = '18:00'

function isWithinWorkHours(start: string | null, end: string | null): boolean {
  if (start === null && end === null) return true
  const s = start || DEFAULT_WORK_START
  const e = end || DEFAULT_WORK_END
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const [sh, sm] = s.split(':').map(Number)
  const [eh, em] = e.split(':').map(Number)
  return currentMinutes >= sh * 60 + (sm || 0) && currentMinutes < eh * 60 + (em || 0)
}

// Calcula o próximo início de horário comercial em UTC para agendamento via next_batch_at.
function calcNextWorkStart(start: string): Date {
  const [sh, sm] = start.split(':').map(Number)
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const startMinutes = sh * 60 + (sm || 0)
  const dayOffset = currentMinutes < startMinutes ? 0 : 1
  return new Date(Date.UTC(
    brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset,
    sh + 3, sm || 0, 0, 0,
  ))
}

// Retorna a data atual no fuso BRT (UTC-3) como string 'YYYY-MM-DD'
function todayBRT(): string {
  const brt = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return brt.toISOString().slice(0, 10)
}

// Distribui variantes A/B por destinatário.
// Os primeiros samplePct% recebem variantes round-robin (fase de teste).
// Os demais recebem o winnerVariant se já eleito, ou continuam round-robin.
function getVariantForRecipient(
  recipientIndex: number,
  totalRecipients: number,
  variants: unknown[] | null,
  samplePct: number,
  winnerVariant: number | null,
): number {
  if (!variants || variants.length < 2) return 0
  const sampleSize = Math.ceil(totalRecipients * (samplePct / 100))
  if (winnerVariant !== null && recipientIndex >= sampleSize) {
    return winnerVariant
  }
  if (recipientIndex < sampleSize) {
    return recipientIndex % variants.length
  }
  return 0
}

// MUST be awaited before returning — Supabase tears down the isolate immediately
// after the response is sent, so fire-and-forget fetch() calls are not guaranteed.
async function scheduleNextBatch(campaign_id: string, step_id?: string): Promise<void> {
  try {
    const batchBody = step_id ? { campaign_id, step_id } : { campaign_id }
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SERVICE_KEY}`,
      },
      body: JSON.stringify(batchBody),
      signal: AbortSignal.timeout(10_000),
    })
    res.body?.cancel().catch(() => {})
  } catch { /* Non-fatal: pg_cron / auto-resume will retry */ }
}

Deno.serve(async (req) => {
  // Compute per-request CORS — shadows any outer CORS reference so all
  // { ...CORS, ... } usages below get origin-scoped Allow-Origin headers.
  const CORS = corsHeaders(req.headers.get('origin'))
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...CORS_OPTIONS(req.headers.get('origin')) } })

  // ─── Autenticação: aceita SERVICE_KEY (interno) ou JWT de usuário ─────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const token = authHeader.replace('Bearer ', '')
  let callerOrgId: string | null = null
  let callerUserId: string | null = null

  if (token !== SERVICE_KEY) {
    const anonClient = createClient(SUPABASE_URL, ANON_KEY)
    const { data: { user }, error: authErr } = await anonClient.auth.getUser(token)
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    const { data: callerProfile } = await supabase
      .from('profiles').select('org_id, role').eq('id', user.id).single()
    if (!callerProfile) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    callerOrgId = callerProfile.org_id
    callerUserId = user.id
  }

  let campaign_id: string | undefined
  let step_id: string | undefined
  try {
    const body = await req.json()
    campaign_id = body?.campaign_id
    step_id = body?.step_id    // Presente em campanhas de sequência (advance-sequence)
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!campaign_id) {
    return new Response(JSON.stringify({ error: 'campaign_id required' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('*, email_configs(*)')
    .eq('id', campaign_id)
    .single()

  if (!campaign || (campaign.campaign_type !== 'sequence' && campaign.channel !== 'email')) {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (callerOrgId !== null && campaign.org_id !== callerOrgId) {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const batchStartedAt = Date.now()

  // Ultimate Code Review 5.2: mesma correção de send-whatsapp — este gate só
  // rodava "para chamadas de usuário", deixando o caminho dos crons
  // (auto-resume-campaigns/advance-sequence, service_role) continuar
  // despachando e-mail de uma org suspensa/inadimplente. A checagem é só
  // por org_id, sem dependência do caller.
  const subGuard = await requireActiveSubscription(supabase, campaign.org_id)
  if (subGuard) return subGuard

  // Busca nome de quem disparou (started_by) ou criou (created_by) para atribuição em notificações.
  // Executado uma vez aqui para reusar em todas as notificações de conclusão abaixo.
  const campaignRec = campaign as Record<string, unknown>
  const dispatcherId = (campaignRec.started_by ?? campaignRec.created_by) as string | null
  let dispatcherName = ''
  if (dispatcherId) {
    const { data: dp } = await supabase.from('profiles').select('name').eq('id', dispatcherId).single()
    if (dp?.name) dispatcherName = dp.name
  }

  // Para sequências disparadas pelo frontend (sem step_id), apenas mudar status para 'enviando'
  // e deixar o advance-sequence cron processar os steps via get_ready_sequence_steps().
  if ((campaign as Record<string, unknown>).campaign_type === 'sequence' && !step_id) {
    const wasNotSending = campaign.status !== 'enviando'
    await supabase.from('campaigns').update({
      status: 'enviando',
      ...(callerUserId ? { started_by: callerUserId } : {}),
    }).eq('id', campaign_id)
    if (wasNotSending) {
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
      })
    }
    return new Response(JSON.stringify({ ok: true, message: 'Sequência iniciada' }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Para campanhas de sequência: buscar dados do step (body_text, subject, email_config)
  type EmailConfigRow = typeof campaign.email_configs
  let sequenceStep: {
    body_text: string | null
    body_html: string | null
    subject: string | null
    email_config_id: string | null
    email_configs: EmailConfigRow
  } | null = null

  if (step_id) {
    const { data: stepRow, error: stepErr } = await supabase
      .from('campaign_steps')
      .select('body_text, body_html, subject, email_config_id, email_configs(*)')
      .eq('id', step_id)
      .eq('campaign_id', campaign_id)
      .single()
    if (stepErr || !stepRow) {
      return new Response(JSON.stringify({ error: 'Step não encontrado' }), {
        status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    sequenceStep = stepRow as typeof sequenceStep
  }

  // Resolve config de email: step tem precedência sobre campanha (para sequências)
  const config = (step_id && sequenceStep?.email_configs)
    ? sequenceStep.email_configs
    : campaign.email_configs
  if (!config) {
    return new Response(JSON.stringify({ error: 'No email config linked to campaign/step' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Validação de org_id: garante que a email_config pertence à mesma org da campanha
  // Previne uso cross-tenant de configurações SMTP de outra organização
  if (config.org_id && config.org_id !== campaign.org_id) {
    console.error('[send-email] email_config pertence a org diferente da campanha — abortando')
    return new Response(JSON.stringify({ error: 'email config org mismatch' }), {
      status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Busca smtp_password do Vault (encriptado em repouso — não está mais na coluna da tabela)
  const { data: smtpPasswordVault } = await supabase.rpc('get_smtp_password', { p_config_id: config.id })
  const smtpPassword = smtpPasswordVault as string | null

  // ─── Pausa cooperativa ────────────────────────────────────────────────────
  const currentStatus = campaign.status as string
  if (currentStatus === 'pausada') {
    return new Response(JSON.stringify({ sent: 0, paused: true, message: 'Campanha pausada' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (currentStatus === 'concluida' || currentStatus === 'erro') {
    return new Response(JSON.stringify({ sent: 0, message: `Campanha ${currentStatus}` }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ─── Encerramento automático por data/hora ─────────────────────────────────
  const endAt: string | null = (campaign as Record<string, unknown>).end_at as string | null ?? null
  if (endAt && new Date() > new Date(endAt)) {
    await supabase.from('campaigns').update({
      status: 'concluida',
      completed_at: new Date().toISOString(),
    }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
    })
    return new Response(JSON.stringify({ sent: 0, message: 'Campaign expired (end_at reached)' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ─── Horário de funcionamento ──────────────────────────────────────────────
  const workStart: string | null = (campaign as Record<string, unknown>).work_hours_start as string | null ?? null
  const workEnd: string | null = (campaign as Record<string, unknown>).work_hours_end as string | null ?? null
  if (!isWithinWorkHours(workStart, workEnd)) {
    // Agenda next_batch_at para o início do próximo período comercial.
    // Sem isso, campanha disparada fora do horário ficaria presa em 'rascunho':
    // o cron next_batch só retoma status='enviando' com next_batch_at definido.
    const nextWorkAt = calcNextWorkStart(workStart ?? '08:00')
    if (currentStatus !== 'enviando') {
      await supabase.from('campaigns').update({
        status: 'enviando',
        started_at: (campaign as { started_at?: string | null }).started_at ?? new Date().toISOString(),
        next_batch_at: nextWorkAt.toISOString(),
        ...(callerUserId ? { started_by: callerUserId } : {}),
      }).eq('id', campaign_id)
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
      })
    } else {
      await supabase.from('campaigns').update({
        next_batch_at: nextWorkAt.toISOString(),
      }).eq('id', campaign_id)
    }
    return new Response(JSON.stringify({ sent: 0, message: 'Outside working hours', next_batch_at: nextWorkAt.toISOString() }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ─── Limite diário: detecta nova data e reseta contador automaticamente ───
  const dailyLimit: number | null = (campaign as Record<string, unknown>).daily_limit as number | null ?? null
  const rawSentToday: number = (campaign as Record<string, unknown>).sent_today as number ?? 0
  const rawSentTodayDate: string | null = (campaign as Record<string, unknown>).sent_today_date as string | null ?? null
  const today = todayBRT()

  let sentToday = rawSentToday
  // Se a data do contador é anterior a hoje, é um novo dia → zera o contador
  if (rawSentTodayDate !== today) {
    sentToday = 0
    await supabase.from('campaigns').update({
      sent_today: 0,
      sent_today_date: today,
    }).eq('id', campaign_id)
  }

  // Verificar limite diário ANTES de processar (já esgotou hoje?)
  if (dailyLimit !== null && sentToday >= dailyLimit) {
    await supabase.from('campaigns').update({
      status: 'pausada',
      pause_reason: 'daily_limit',
      // Fase 11.2 (ALTO): faltava aqui (outros 2 dos 4 pontos de pausa desta
      // função já setam isso) — sem o step_id, o passo de sequência em
      // andamento ficava preso em 'running' pra sempre e a campanha nunca
      // concluía, gerando notificação de watchdog em loop (achado 11.1).
      next_batch_step_id: step_id ?? null,
    }).eq('id', campaign_id)
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" pausada — limite diário atingido`,
      body: `O limite diário de ${dailyLimit} e-mails foi atingido. A campanha retoma automaticamente à meia-noite ou use "Retomar" manualmente.`,
      type: 'info',
      link: `/campaigns/${campaign_id}`,
    })
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
    })
    return new Response(JSON.stringify({ sent: 0, message: 'Daily send limit reached' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Tamanho do lote: respeita saldo diário restante
  const remainingToday = dailyLimit !== null ? dailyLimit - sentToday : Infinity
  const batchSize = Math.min(
    BATCH_SIZE,
    remainingToday === Infinity ? BATCH_SIZE : remainingToday,
  )

  // Media fields — step tem precedência sobre campanha em sequências
  const mediaUrl = step_id
    ? ((sequenceStep as Record<string, unknown>)?.media_url as string | null ?? null)
    : ((campaign as Record<string, unknown>).media_url as string | null ?? null)
  const mediaType = step_id
    ? ((sequenceStep as Record<string, unknown>)?.media_type as string | null ?? null)
    : ((campaign as Record<string, unknown>).media_type as string | null ?? null)

  // Pre-fetch media for attachment (avoids re-fetching per recipient)
  let attachmentBuffer: Uint8Array | null = null
  let attachmentFilename = 'anexo'
  let attachmentMime = 'application/octet-stream'

  if (mediaUrl) {
    try {
      // Valida URL para prevenir SSRF — aceita apenas http/https externos. ESTE processo é quem faz o fetch E
      // anexa o corpo ao e-mail (SSRF com leitura), então usa a versão que RESOLVE o DNS e exige IP público: a
      // síncrona não enxerga um domínio que aponta para a rede interna (ex.: 127.0.0.1.nip.io). Roda uma vez por
      // execução, não por destinatário. DNS sem resposta = sem anexo (o e-mail sai igual).
      if (!(await isPublicHttpUrlResolved(mediaUrl))) {
        console.warn('[send-email] mediaUrl bloqueado (SSRF ou protocolo inválido):', mediaUrl)
      } else {
        const res = await fetch(mediaUrl, {
          redirect: 'manual',  // nunca seguir redirects automaticamente (SSRF)
          signal: AbortSignal.timeout(15_000),
        })
        if (res.status >= 300 && res.status < 400) {
          console.error('[send-email] mediaUrl retornou redirect — ignorando attachment:', mediaUrl)
          // Non-fatal: proceed without attachment
        } else if (res.ok) {
          const arr = await res.arrayBuffer()
          attachmentBuffer = new Uint8Array(arr)
          attachmentMime = res.headers.get('content-type') ?? 'application/octet-stream'
          const urlParts = mediaUrl.split('/')
          attachmentFilename = urlParts[urlParts.length - 1].split('?')[0] || 'anexo'
        }
      }
    } catch {
      // Non-fatal: send email without attachment if fetch fails
    }
  }

  // Marca como 'enviando' apenas se ainda não estava
  if (currentStatus !== 'enviando') {
    await supabase.from('campaigns').update({
      status: 'enviando',
      started_at: campaign.started_at ?? new Date().toISOString(),
      ...(callerUserId ? { started_by: callerUserId } : {}),
    }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
    })
  }

  // ── Claim atômico (FOR UPDATE SKIP LOCKED) — previne envios duplicados ──────
  const { data: claimedRows, error: claimErr } = await supabase
    .rpc('claim_campaign_recipients', {
      p_campaign_id: campaign_id,
      p_batch_size: batchSize,
      p_step_id: step_id ?? null,
    })

  if (claimErr) {
    console.error('claim_campaign_recipients failed:', claimErr)
  }

  const claimedIds = (claimedRows ?? []).map((r: { id: string }) => r.id)
  const { data: recipients } = claimedIds.length > 0
    ? await supabase
        .from('campaign_recipients')
        .select('id, lead_id, retry_count, sent_at, attempted_at, leads(name, email, phone, city, category, unsubscribed_email, status)')
        .in('id', claimedIds)
    : { data: [] }

  if (!recipients || recipients.length === 0) {
    // Para steps de sequência, a finalização da campanha é responsabilidade do advance-sequence
    if (!step_id) {
      // Inclui 'processando' para não marcar concluída enquanto outra invocação está rodando
      const { count: stillPending } = await supabase
        .from('campaign_recipients')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .in('status', ['pendente', 'processando'])

      if (!stillPending || stillPending === 0) {
        const { data: finalCampaign } = await supabase
          .from('campaigns')
          .select('sent_count, failed_count, total_recipients, status')
          .eq('id', campaign_id)
          .single()

        if (finalCampaign?.status !== 'concluida') {
          await supabase.from('campaigns').update({
            status: 'concluida',
            completed_at: new Date().toISOString(),
          }).eq('id', campaign_id)

          const totalSent = finalCampaign?.sent_count ?? 0
          const totalFailed = finalCampaign?.failed_count ?? 0
          const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed

          await supabase.from('notifications').insert({
            org_id: campaign.org_id,
            title: `Campanha "${campaign.name}" finalizada`,
            body: buildCompletionMessageBody({
              sent: totalSent, total: totalRecipients, failed: totalFailed,
              startedAt: campaign.started_at, dispatcherName, unit: 'e-mails enviados',
            }),
            type: totalFailed > 0 ? 'warning' : 'success',
            link: `/campaigns/${campaign.id}`,
          })
          await logCampaignEvent(supabase, {
            campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
          })
        }
      }
    }

    return new Response(JSON.stringify({ sent: 0, message: 'No pending recipients' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── A/B variants setup ────────────────────────────────────────────────────
  const bodyVariants = (campaign as Record<string, unknown>).body_variants as { body: string }[] | null
  const winnerVariantIdx = (campaign as Record<string, unknown>).ab_winner_variant as number | null
  const variantCount = bodyVariants && bodyVariants.length > 1 ? bodyVariants.length : 1
  // Fase 11.5 (MÉDIO): base de posição pro sorteio de variante A/B só somava
  // sent_count — recipients que falharam em invocações ANTERIORES nunca
  // entravam na conta, então a posição calculada nesta invocação reusava
  // índices já atribuídos antes, enviesando a distribuição das variantes.
  const baseSentCount = ((campaign.sent_count as number) ?? 0) + ((campaign.failed_count as number) ?? 0)
  const abTestSamplePct = (campaign as Record<string, unknown>).ab_test_sample_pct as number ?? 20
  const totalCampaignRecipients = (campaign.total_recipients as number) ?? 0

  // Falhas reais consecutivas (persistido na campanha — sobrevive entre invocações).
  // Circuit-breaker de saúde da conta SMTP.
  let consecFailures = ((campaign as Record<string, unknown>).consecutive_failures as number) ?? 0

  let sent = 0
  let failed = 0
  let rateLimited = false

  for (const recipient of recipients) {
    // Fase 11.3 (ALTO): a "pausa cooperativa" só checava campaigns.status UMA
    // VEZ antes deste loop — clicar "Pausar" enquanto um lote de até
    // BATCH_SIZE (50) e-mails estava em voo não tinha efeito nenhum até a
    // PRÓXIMA invocação; os 50 saíam de qualquer forma. Reconsulta a cada
    // iteração (1 SELECT de uma coluna, custo desprezível perto do envio SMTP
    // real) e para assim que a campanha for pausada por fora.
    const { data: liveStatus } = await supabase.from('campaigns').select('status').eq('id', campaign_id).single()
    if (liveStatus?.status === 'pausada') {
      console.log(`[send-email] pausa cooperativa detectada no meio do lote — interrompendo em ${sent + failed}/${recipients.length}`)
      break
    }

    const lead = recipient.leads as {
      name: string; email: string | null; phone?: string; city?: string; category?: string
      unsubscribed_email?: boolean; status?: string
    } | null

    // Bloco duro: leads descartados pelo operador/automação não recebem envios
    if (lead?.status === 'descartado') {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: 'Lead descartado — não receberá envios.',
        error_kind: 'lead_discarded',
      }).eq('id', recipient.id)
      failed++
      continue
    }

    // pode_contatar() é a fonte única pra opt-out (Fase 7.2) — nunca reimplementar
    // a regra aqui, senão volta a divergir como o filtro de export que já mordeu
    // este projeto uma vez. (Pausa por pedido detectado no WhatsApp não se aplica
    // ao canal 'email' — pode_contatar() já reflete isso.)
    const { data: podeContatarEmail } = await supabase.rpc('pode_contatar', { p_lead_id: recipient.lead_id, p_canal: 'email' })
    if (podeContatarEmail === false) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: 'Lead descadastrado — não receberá mais e-mails desta organização.',
        error_kind: 'recipient_blocked',
      }).eq('id', recipient.id)
      failed++
      continue
    }

    if (!lead?.email) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: 'Lead não tem e-mail cadastrado.',
        error_kind: 'missing_email',
      }).eq('id', recipient.id)
      failed++
      continue
    }

    // Idempotência: se sent_at já está preenchido, o e-mail foi entregue mas o
    // update de status falhou na invocação anterior (recipient voltou pra
    // 'pendente' pelo reset de órfãos). Marca como enviado sem reenviar —
    // mesmo padrão de send-whatsapp.
    if ((recipient as Record<string, unknown>).sent_at) {
      await supabase.from('campaign_recipients').update({ status: 'enviado' }).eq('id', recipient.id)
      sent++
      continue
    }

    // Gravar attempted_at antes de chamar o SMTP — reduz a janela de duplicação
    // em crash/timeout (mesmo padrão de send-whatsapp).
    await supabase.from('campaign_recipients').update({
      attempted_at: new Date().toISOString(),
    }).eq('id', recipient.id)

    try {
      const now = new Date()
      // Para texto puro: apenas escapa $ (evita substituição de grupo em regex)
      const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
      // Para HTML: escapa entidades antes de interpolar, prevenindo XSS via dados do lead
      const escHtml = (s: string | null | undefined): string =>
        (s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
          .replace(/\$/g, '$$$$')

      const applyVars = (s: string) => s
        .replace(/\{nome\}/g, esc(lead.name))
        .replace(/\{email\}/g, esc(lead.email))
        .replace(/\{telefone\}/g, esc(lead.phone))
        .replace(/\{cidade\}/g, esc(lead.city))
        .replace(/\{empresa\}/g, esc(lead.category))
        .replace(/\{data\}/g, now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }))
        .replace(/\{hora\}/g, now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }))

      // Versão HTML-safe: usa escHtml para interpolar dados do lead em templates HTML
      const applyVarsHtml = (s: string) => s
        .replace(/\{nome\}/g, escHtml(lead.name))
        .replace(/\{email\}/g, escHtml(lead.email))
        .replace(/\{telefone\}/g, escHtml(lead.phone))
        .replace(/\{cidade\}/g, escHtml(lead.city))
        .replace(/\{empresa\}/g, escHtml(lead.category))
        .replace(/\{data\}/g, now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }))
        .replace(/\{hora\}/g, now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }))

      // ── Select variant: sample-pct distribution with winner fallback ──────
      let variantIdx: number | null = null
      // Para sequências: body_text vem do step; para campanhas normais: da campanha (ou variante A/B)
      let rawBodyText = step_id ? (sequenceStep?.body_text ?? '') : (campaign.body_text ?? '')
      if (!step_id && bodyVariants && bodyVariants.length > 1) {
        const recipientIndex = baseSentCount + sent + failed
        variantIdx = getVariantForRecipient(
          recipientIndex,
          totalCampaignRecipients,
          bodyVariants,
          abTestSamplePct,
          winnerVariantIdx,
        )
        rawBodyText = bodyVariants[variantIdx].body
      }
      const body = applyVars(rawBodyText)

      // ── Corpo HTML + tracking ──────────────────────────────────────────────
      // Para sequências: body_html vem do step; para campanhas normais: da campanha
      const rawHtml = step_id
        ? ((sequenceStep as Record<string, unknown>)?.body_html as string | null ?? null)
        : ((campaign as Record<string, unknown>).body_html as string | null ?? null)
      let htmlBody: string | null = null

      if (rawHtml) {
        // Usa applyVarsHtml para HTML: dados do lead são HTML-escaped antes de interpolar
        htmlBody = applyVarsHtml(rawHtml)
      } else if (rawBodyText) {
        // Envolve texto em HTML mínimo para permitir pixel de rastreamento
        const safe = rawBodyText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        htmlBody = `<!DOCTYPE html><html><body><pre style="font-family:sans-serif;white-space:pre-wrap;font-size:14px">${applyVars(safe)}</pre></body></html>`
      }

      let trackingLinks: TrackingLink[] = []
      if (htmlBody) {
        // Rastrear (pixel + reescrita de links) apenas se não desabilitado na campanha —
        // o footer de descadastro (LGPD Art. 7º I) sai sempre, nos dois caminhos.
        if ((campaign as { tracking_enabled?: boolean }).tracking_enabled !== false) {
          const { html: tracked, links } = buildTrackedHtml(htmlBody, recipient.id, PUBLIC_API_URL, campaign.campaign_type as string ?? 'marketing')
          htmlBody = tracked
          trackingLinks = links
        } else {
          htmlBody = appendUnsubscribeFooter(htmlBody, recipient.id, PUBLIC_API_URL)
        }
      }

      // Persiste links de tracking com upsert — idempotente em retries da edge function
      if (trackingLinks.length > 0) {
        supabase.from('email_tracking_links').upsert(
          trackingLinks.map(l => ({
            id: l.id,
            recipient_id: recipient.id,
            campaign_id: campaign_id,
            org_id: campaign.org_id,
            original_url: l.original,
          })),
          { onConflict: 'id', ignoreDuplicates: true }
        ).then(({ error }) => { if (error) console.warn('[send-email] tracking links upsert falhou (métricas de A/B podem estar incompletas):', error.message) })
      }

      await sendSmtp({
        host: config.smtp_host,
        port: config.smtp_port ?? 587,
        user: config.smtp_user,
        password: smtpPassword ?? '',
        from: `${config.from_name} <${config.from_email}>`,
        to: lead.email,
        subject: (step_id ? sequenceStep?.subject : campaign.subject) ?? '(sem assunto)',
        text: body,
        html: htmlBody ?? undefined,
        attachment: attachmentBuffer
          ? { buffer: attachmentBuffer, filename: attachmentFilename, contentType: attachmentMime }
          : null,
        unsubscribeUrl: `${PUBLIC_API_URL}/functions/v1/track/u/${recipient.id}`,
      })

      await supabase.from('campaign_recipients').update({
        status: 'enviado',
        sent_at: new Date().toISOString(),
        variant_index: variantIdx,
      }).eq('id', recipient.id)
      // Move para Em Contato apenas se ainda estiver em Novo
      supabase.from('leads').update({ status: 'em_contato' })
        .eq('id', recipient.lead_id).eq('status', 'novo').then().catch(() => {})
      sent++

      // Circuit-breaker: envio OK zera a contagem de falhas consecutivas
      if (consecFailures !== 0) {
        consecFailures = 0
        const { error: cbResetErr } = await supabase.from('campaigns').update({ consecutive_failures: 0 }).eq('id', campaign_id)
        if (cbResetErr) console.warn('[send-email] falha ao resetar consecutive_failures:', cbResetErr.message)
      }
    } catch (err) {
      await logError(supabase, { functionName: 'send-email', error: err, orgId: campaign.org_id, context: { campaign_id, recipient_id: recipient.id } })
      const rawMsg = err instanceof Error ? err.message : String(err)
      const classified = classifyEmailError(rawMsg)
      const currentRetryCount = (recipient as Record<string, unknown>).retry_count as number ?? 0
      // Fase 8.1 da auditoria: send-email não reportava exceções ao Sentry —
      // a classificação (classifyEmailError) decidia retry, mas o erro
      // original nunca saía do container, sem stacktrace, sem visibilidade.
      await reportToSentry(err, { functionName: 'send-email', orgId: campaign.org_id, extra: { campaign_id, recipient_id: recipient.id, error_kind: classified.kind } })

      // Rate limit/quota do provedor SMTP: aborta o batch (próximas tentativas na
      // mesma sessão falhariam igual), mas devolve o recipient pra fila em vez de
      // marcar 'falhou' permanentemente — ele só teve a má sorte de ser o do
      // rate-limit, não um problema real de entrega.
      if (classified.kind === 'rate_limited' || classified.kind === 'quota_exceeded') {
        rateLimited = true
        await supabase.from('campaign_recipients').update({
          status: 'pendente',
          retry_count: currentRetryCount + 1,
          retry_after: calcRetryAfter(currentRetryCount),
          error_msg: classified.message,
          error_kind: classified.kind,
        }).eq('id', recipient.id)
        break
      }

      if (isRetryEligible(classified.kind, currentRetryCount)) {
        // Erro transitório com tentativas restantes: volta pra fila com backoff
        // exponencial (mesmo padrão de send-whatsapp) — não conta como falhou.
        await supabase.from('campaign_recipients').update({
          status: 'pendente',
          retry_count: currentRetryCount + 1,
          retry_after: calcRetryAfter(currentRetryCount),
          error_msg: `Tentativa ${currentRetryCount + 1}/${MAX_RETRIES}: ${classified.message}`,
          error_kind: classified.kind,
        }).eq('id', recipient.id)
      } else {
        // Erro permanente ou esgotou tentativas: marca definitivamente como falhou
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: classified.message,
          error_kind: classified.kind,
          retry_count: currentRetryCount + 1,
        }).eq('id', recipient.id)
        failed++

        // Hard bounce → auto-blacklist so future campaigns skip this lead
        if (classified.kind === 'recipient_inexistent' || classified.kind === 'recipient_blocked') {
          const { error: hbErr } = await supabase.from('leads').update({
            unsubscribed_email: true,
            unsubscribed_at: new Date().toISOString(),
            unsubscribed_reason: 'hard_bounce',
          }).eq('id', recipient.lead_id)
          if (hbErr) console.error('[send-email] falha ao registrar hard bounce — lead pode receber emails futuros:', hbErr.message)
          await logCampaignEvent(supabase, {
            campaignId: campaign_id, orgId: campaign.org_id, eventType: 'hard_bounce_detected', severity: 'info',
            metadata: { lead_id: recipient.lead_id },
          })
        }
      }

      // ── Circuit-breaker de saúde da conta SMTP ─────────────────────────
      // Falha REAL de envio que não é rate-limit (tratado acima, que já sai do
      // loop com break). Várias seguidas indicam credencial revogada, IP
      // bloqueado pelo provedor, ou config quebrada — não adianta continuar.
      // Pausa antes de piorar a reputação da conta; reseta a cada envio OK.
      consecFailures++
      if (consecFailures >= CIRCUIT_BREAKER_THRESHOLD) {
        await supabase.from('campaigns')
          // Fase 11.2 (ALTO): mesmo motivo do comentário no pré-check de
          // limite diário acima — sem next_batch_step_id, o passo de
          // sequência fica preso em 'running' pra sempre.
          .update({ status: 'pausada', pause_reason: 'error', consecutive_failures: consecFailures, next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'circuit_breaker_tripped', severity: 'error',
          metadata: { consecutive_failures: consecFailures },
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Campanha "${campaign.name}" pausada — ${consecFailures} falhas seguidas`,
          body: `Detectamos ${consecFailures} envios falhos consecutivos. Isso costuma indicar problema na configuração da conta de e-mail (credencial revogada, bloqueio do provedor) ou uma sequência de contatos inválidos. Pausamos a campanha por segurança. Verifique a conta em "Conexões"; se estiver tudo certo, use "Retomar". Última falha: ${classified.message}`,
          type: 'warning',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed, aborted: true, reason: 'circuit_breaker', consecutive_failures: consecFailures,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      // Persiste a contagem incremental pra próxima invocação enxergar
      await supabase.from('campaigns').update({ consecutive_failures: consecFailures }).eq('id', campaign_id)
    }

    await new Promise(r => setTimeout(r, 200))
  }

  // Note: A/B winner is now selected automatically by pg_cron (evaluate-ab-winners)
  // after ab_test_eval_hours have elapsed since the campaign started.
  // The getVariantForRecipient helper above already directs post-sample recipients
  // to the winner once ab_winner_variant is set.

  // Atualiza contador diário via RPC atômica — previne race condition onde duas
  // invocações paralelas lêem o mesmo sentToday e ambas somam seu delta,
  // resultando num contador subcontado e o limite diário sendo excedido.
  let newSentToday = sentToday + sent
  if (sent > 0) {
    // Fase 11.5 (MÉDIO): p_track_rest:false — sends_since_rest é o contador
    // de descanso ANTI-BAN específico do WhatsApp (migration 261); e-mail
    // não deve empurrá-lo, senão contamina o freio de descanso do WhatsApp
    // em sequências que misturam os dois canais.
    const { data: rpcResult } = await supabase.rpc('atomic_increment_sent_today', {
      p_campaign_id: campaign_id,
      p_delta: sent,
      p_date: today,
      p_track_rest: false,
    })
    if (typeof rpcResult === 'number') newSentToday = rpcResult
  }

  // Limite de envio do provedor atingido → pausa com reason + agenda retomada em 30 min.
  // next_batch_at é lido pelo auto-resume-campaigns (branch next_batch, cron 1/min)
  // para retomar automaticamente sem precisar de intervenção do usuário.
  if (rateLimited) {
    const resumeAt = new Date(Date.now() + 30 * 60_000).toISOString()
    await supabase.from('campaigns').update({
      status: 'pausada',
      pause_reason: 'rate_limit',
      next_batch_step_id: step_id ?? null,
      next_batch_at: resumeAt,
    }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_rate_limit', severity: 'warning',
    })
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" pausada — limite de e-mail atingido`,
      body: 'O provedor de e-mail recusou novos envios. A campanha retoma automaticamente em ~30 minutos. Caso o problema persista, conecte outra conta de e-mail em Conexões.',
      type: 'warning',
      link: `/campaigns/${campaign_id}`,
    })
    return new Response(JSON.stringify({ sent, failed, rateLimited: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Alerta de alta taxa de falhas: ≥50% do lote falhou com mínimo de 5 falhas.
  // Evita spam: só dispara se não houve alerta igual na última hora para esta campanha.
  const batchTotalEmail = sent + failed
  if (failed >= 5 && batchTotalEmail > 0 && failed / batchTotalEmail >= 0.5) {
    const oneHourAgo = new Date(Date.now() - 60 * 60_000).toISOString()
    const { count: recentEmailAlert } = await supabase
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', campaign.org_id)
      .eq('link', `/campaigns/${campaign_id}`)
      .like('title', '%alta taxa%')
      .gte('created_at', oneHourAgo)
    if (!recentEmailAlert) {
      const failPct = Math.round((failed / batchTotalEmail) * 100)
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Alta taxa de falhas — campanha "${campaign.name}"`,
        body: `${failPct}% dos e-mails neste lote falharam (${failed} de ${batchTotalEmail}). Verifique as configurações da conta SMTP em Conexões.`,
        type: 'warning',
        link: `/campaigns/${campaign_id}`,
      })
    }
  }

  // Verificar se atingiu limite diário neste lote
  const hitDailyLimit = dailyLimit !== null && newSentToday >= dailyLimit

  // pendingCount: usado para decidir se há mais pra enviar (agendar próximo lote)
  // Para sequências, filtra apenas pelo step atual para não confundir com outros steps
  const pendingQ = supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .eq('status', 'pendente')
  const { count: pendingCount } = step_id
    ? await pendingQ.eq('step_id', step_id)
    : await pendingQ

  // count: inclui 'processando' para não marcar concluída cedo demais
  const remainQ = supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .in('status', ['pendente', 'processando'])
  const { count } = step_id
    ? await remainQ.eq('step_id', step_id)
    : await remainQ

  if (pendingCount && pendingCount > 0) {
    if (hitDailyLimit) {
      // Pausa por limite diário — retoma automaticamente à meia-noite
      await supabase.from('campaigns').update({
        status: 'pausada',
        pause_reason: 'daily_limit',
        next_batch_step_id: step_id ?? null,
      }).eq('id', campaign_id)
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Campanha "${campaign.name}" pausada — limite diário do dia`,
        body: `Limite diário de ${dailyLimit} e-mails atingido. ${count} destinatário(s) ficam para amanhã — a campanha retoma automaticamente à meia-noite, ou use "Retomar".`,
        type: 'info',
        link: `/campaigns/${campaign_id}`,
      })
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
      })
    } else {
      // Mais destinatários pendentes → encadear próxima invocação
      await scheduleNextBatch(campaign_id, step_id)
    }
  } else if (count && count > 0) {
    // Nenhum 'pendente' mas há 'processando' — outra invocação ainda está rodando.
    // A outra invocação vai finalizar quando terminar.
  } else if (!step_id) {
    // Campanha simples (não sequência): marca como concluída aqui
    const { data: finalCampaign } = await supabase
      .from('campaigns')
      .select('sent_count, failed_count, total_recipients')
      .eq('id', campaign_id)
      .single()

    // Fase 11.5 (MÉDIO): sem claim atômico aqui, duas invocações concorrentes
    // chegando neste ponto ao mesmo tempo (retry sobrepondo a original, por
    // exemplo) marcavam a campanha 'concluida' e inseriam a notificação de
    // finalização DUAS vezes. Mesmo padrão de claim já usado em send-whatsapp:
    // só a invocação que efetivamente mudar o status insere a notificação.
    const { data: conclusionClaimed } = await supabase
      .from('campaigns')
      .update({
        status: 'concluida',
        completed_at: new Date().toISOString(),
      })
      .eq('id', campaign_id)
      .neq('status', 'concluida')
      .select('id')
      .maybeSingle()

    if (conclusionClaimed) {
    const totalSent = finalCampaign?.sent_count ?? sent
    const totalFailed = finalCampaign?.failed_count ?? failed
    const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" finalizada`,
      body: buildCompletionMessageBody({
        sent: totalSent, total: totalRecipients, failed: totalFailed,
        startedAt: campaign.started_at, dispatcherName, unit: 'e-mails enviados',
      }),
      type: totalFailed > 0 ? 'warning' : 'success',
      link: `/campaigns/${campaign.id}`,
    })
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
    })
    }
  } else if (step_id) {
    // Step de sequência com múltiplos lotes: último lote termina aqui.
    // Marcar step como 'completed' e verificar se toda a sequência acabou.
    // (.eq('status', 'running') evita duplo-update se advance-sequence já marcou)
    const { count: realSent } = await supabase
      .from('campaign_recipients')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .eq('step_id', step_id)
      .eq('status', 'enviado')

    await supabase.from('campaign_steps')
      .update({ status: 'completed', completed_at: new Date().toISOString(), total_sent: realSent ?? 0 })
      .eq('id', step_id)
      .eq('status', 'running')

    const { count: pendingOrRunning } = await supabase
      .from('campaign_steps')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .not('status', 'in', '("completed","skipped")')

    if (pendingOrRunning === 0) {
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients, started_at')
        .eq('id', campaign_id)
        .single()
      await supabase.from('campaigns').update({
        status: 'concluida',
        completed_at: new Date().toISOString(),
      }).eq('id', campaign_id).eq('status', 'enviando')
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
      })
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: buildCompletionMessageBody({
            sent: totalSent, total: totalRecipients, failed: totalFailed,
            startedAt: finalCampaign.started_at, dispatcherName, unit: 'envios',
            prefix: 'Sequência concluída',
          }),
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${campaign_id}`,
        })
      }
    }
  }

  await logBatchSent(supabase, {
    campaignId: campaign_id, orgId: campaign.org_id, sent, failed, durationMs: Date.now() - batchStartedAt,
  })

  return new Response(JSON.stringify({ sent, failed, remaining: count ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})

async function sendSmtp(opts: {
  host: string
  port: number
  user: string
  password: string
  from: string
  to: string
  subject: string
  text: string
  html?: string
  attachment: { buffer: Uint8Array; filename: string; contentType: string } | null
  unsubscribeUrl?: string
}) {
  // Fase 5 da mega-auditoria (CRÍTICO): o guard de SSRF só existia dentro de
  // test-smtp (botão "Testar", opcional) — o envio real nunca validava o
  // host. Salvar smtp_host apontando pra rede interna e disparar uma
  // campanha de verdade bypassava a proteção por completo.
  if (await isUnsafeSmtpHost(opts.host)) {
    throw new Error('Host SMTP inválido (rede privada/local não permitida)')
  }

  const transporter = nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.port === 465,
    requireTLS: opts.port !== 465, // Porta 587 (STARTTLS) exige TLS — sem fallback plaintext
    auth: { user: opts.user, pass: opts.password },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })

  const mailOptions: Record<string, unknown> = {
    from: opts.from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    ...(opts.html ? { html: opts.html } : {}),
    // RFC 2369/8058 — exigido pelas regras de remetente em massa do
    // Gmail/Yahoo (Fase 6.16). O endpoint /u/{id} já responde GET com
    // confirmação e só executa o descadastro em POST, então é seguro
    // anunciar suporte a one-click aqui.
    ...(opts.unsubscribeUrl ? {
      headers: {
        'List-Unsubscribe': `<${opts.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    } : {}),
  }

  if (opts.attachment) {
    mailOptions.attachments = [{
      filename: opts.attachment.filename,
      content: opts.attachment.buffer,
      contentType: opts.attachment.contentType,
    }]
  }

  await transporter.sendMail(mailOptions)
}
