// Edge Function: send-platform-campaign
// Frente 3 de 3 (templates + envio de campanha pelo superadmin) — ver spec em
// docs/superpowers/specs/2026-08-05-platform-campaign-templates-design.md.
//
// POST { template_id }            → só superadmin (requireAdmin). Monta a
//                                    audiência (platform_campaign_audience(),
//                                    via service_role), envia por SMTP
//                                    Hostinger (mesma credencial de
//                                    subscribe-blog/capture-landing-lead),
//                                    registra o resultado em
//                                    platform_campaign_sends.
// GET  ?count=true                → só superadmin. Só a contagem, sem enviar.
// GET  ?unsubscribe_profile_id=<uuid> → público (sem auth), 1-clique, seta
//                                    profiles.email_marketing_opt_in=false.
//                                    (origem landing_lead reusa o endpoint já
//                                    existente em capture-landing-lead.)
//
// Fora de escopo (ver spec): agendamento, fila/retry persistente entre
// invocações — reenviar após uma falha parcial reenvia pra quem já recebeu.
// Aceitável dado o volume atual pequeno e a natureza manual/pontual do
// disparo (mesma linha da spec: "sem fila/cron de processamento em segundo
// plano" até o volume justificar).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { requireAdmin, AdminAuthError, jsonResponse, corsHeaders, isValidUuid } from '../_shared/admin-auth.ts'
import { logError } from '../_shared/log-error.ts'
import { isPublicHttpUrlResolved } from '../_shared/evolution.ts'

const SMTP_HOST  = Deno.env.get('LANDING_SMTP_HOST')     ?? Deno.env.get('SMTP_HOST')     ?? 'smtp.hostinger.com'
const SMTP_PORT  = parseInt(Deno.env.get('LANDING_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER  = Deno.env.get('LANDING_SMTP_USER')     ?? Deno.env.get('SMTP_USER')     ?? ''
const SMTP_PASS  = Deno.env.get('LANDING_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_EMAIL = Deno.env.get('LANDING_FROM_EMAIL')    ?? 'noreply@vnone.com.br'
const FROM_NAME  = 'DizPara'
const PUBLIC_API_URL = Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'

// Falhas reais consecutivas que abortam o envio — mesmo threshold/filosofia
// de send-email.ts (credencial revogada, bloqueio do provedor SMTP).
const CIRCUIT_BREAKER_THRESHOLD = 5

// Duplicada de propósito de src/shared/lib/campaignTemplateRender.ts (mesmo padrão
// já usado por appendUnsubscribeFooter neste arquivo) — Deno (Edge Functions)
// não importa arquivos do frontend Vite. Qualquer mudança aqui precisa ser
// espelhada lá.
interface CampaignTemplateContent {
  title: string
  badgeText: string | null
  bodyText: string
  ctaLabel: string | null
  ctaUrl: string | null
}

function escapeHtmlContent(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function applyBoldContent(escaped: string): string {
  return escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

function renderBodyBlockContent(block: string): string {
  const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  const isList = lines.length > 0 && lines.every(l => l.startsWith('- '))
  if (isList) {
    const items = lines.map(l => `<li>${applyBoldContent(escapeHtmlContent(l.slice(2)))}</li>`).join('')
    return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;color:#444;line-height:1.9;">${items}</ul>`
  }
  const html = lines.map(l => applyBoldContent(escapeHtmlContent(l))).join('<br>')
  return `<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">${html}</p>`
}

function renderBodyTextContent(bodyText: string): string {
  const blocks = bodyText.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length > 0)
  return blocks.map(renderBodyBlockContent).join('')
}

function renderCampaignEmailHtml(content: CampaignTemplateContent): string {
  const badgeHtml = content.badgeText
    ? `<span style="display:inline-block;background:#BCE34F;color:#0A0A93;font-weight:800;font-size:12px;padding:4px 12px;border-radius:999px;margin-bottom:16px;">${escapeHtmlContent(content.badgeText)}</span>`
    : ''
  const ctaHtml = (content.ctaLabel && content.ctaUrl)
    ? `<a href="${escapeHtmlContent(content.ctaUrl)}" style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">${escapeHtmlContent(content.ctaLabel)}</a>`
    : ''

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>
      ${badgeHtml}
      <h2 style="margin:8px 0 12px;font-size:18px;font-weight:700;color:#111;">${escapeHtmlContent(content.title)}</h2>
      ${renderBodyTextContent(content.bodyText)}
      ${ctaHtml}
    </div>
  </div>
</body>
</html>`
}

interface AudienceRow { email: string; origin: 'profile' | 'landing_lead'; ref_id: string }

function unsubscribeConfirmationHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Descadastro confirmado — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>Descadastro confirmado</h1>
<p>Você não receberá mais e-mails de novidades/promoções do DizPara neste endereço.</p>
</div></body></html>`
}

// LGPD Art. 7º I: todo e-mail de campanha inclui link de descadastro.
function appendUnsubscribeFooter(html: string, unsubscribeUrl: string): string {
  const footer = `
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

async function sendSmtp(
  to: string, subject: string, html: string, unsubscribeUrl: string,
  attachment: { buffer: Uint8Array; filename: string; contentType: string } | null,
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    requireTLS: SMTP_PORT !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })
  const mailOptions: Record<string, unknown> = {
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to,
    subject,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
  if (attachment) {
    mailOptions.attachments = [{
      filename: attachment.filename,
      content: attachment.buffer,
      contentType: attachment.contentType,
    }]
  }
  await transporter.sendMail(mailOptions)
}

Deno.serve(async (req) => {
  const url = new URL(req.url)

  // ── Descadastro de 1 clique (origem profile) — público, sem auth ─────────
  const unsubProfileId = url.searchParams.get('unsubscribe_profile_id')
  if (req.method === 'GET' && unsubProfileId) {
    if (!isValidUuid(unsubProfileId)) {
      return new Response(JSON.stringify({ error: 'id inválido' }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      })
    }
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { error } = await supabase.from('profiles').update({ email_marketing_opt_in: false }).eq('id', unsubProfileId)
    if (error) {
      await logError(supabase, { functionName: 'send-platform-campaign', error, context: { stage: 'unsubscribe_profile' } })
      return new Response(JSON.stringify({ error: 'Erro ao processar descadastro' }), {
        status: 500, headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(unsubscribeConfirmationHtml(), {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  }

  const CORS = corsHeaders(req)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' } })
  }

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  // ── GET ?count=true — só a contagem da audiência, sem enviar ─────────────
  if (req.method === 'GET') {
    // org_ids ausente da query string → null (sem restrição, "modo todos").
    // Presente (mesmo string vazia, de um array [] no cliente) → filtra,
    // inclusive pra zero perfis se nenhum UUID válido sobrar depois do filter.
    const orgIdsRaw = url.searchParams.get('org_ids')
    const orgIds = orgIdsRaw === null ? null : orgIdsRaw.split(',').filter(s => isValidUuid(s))
    const includeLandingLeadsRaw = url.searchParams.get('include_landing_leads')
    const includeLandingLeads = includeLandingLeadsRaw === null ? true : includeLandingLeadsRaw !== 'false'

    const { data: audience, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience', {
      p_org_ids: orgIds,
      p_include_landing_leads: includeLandingLeads,
    })
    if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
    return jsonResponse({ count: ((audience ?? []) as AudienceRow[]).length }, 200, req)
  }

  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, req)

  let templateId: string | undefined
  let orgIds: string[] | null = null
  let includeLandingLeads = true
  try {
    const body = await req.json()
    templateId = body?.template_id
    // Array.isArray true mesmo pra [] — é exatamente o que diferencia
    // "modo orgs específicas com zero selecionadas" de "chave ausente"
    // (undefined no cliente, corpo sem essa chave, Array.isArray false).
    if (Array.isArray(body?.org_ids)) {
      orgIds = (body.org_ids as unknown[]).filter((v): v is string => isValidUuid(v))
    }
    if (typeof body?.include_landing_leads === 'boolean') {
      includeLandingLeads = body.include_landing_leads
    }
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400, req)
  }
  if (!isValidUuid(templateId)) return jsonResponse({ error: 'template_id inválido' }, 400, req)

  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, title, badge_text, body_text, cta_label, cta_url, media_url, media_type')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)

  // Trava de envio: sem isso, um timeout de rede seguido de novo clique (o
  // envio percorre a audiência inteira via SMTP sequencial, pode levar
  // minutos) ou duas abas abertas disparam duas execuções concorrentes pro
  // mesmo template_id, cada uma recalculando a audiência e reenviando do
  // zero pra quem já recebeu. Lease de 30min: se uma execução travar/morrer
  // sem liberar, uma nova tentativa depois desse prazo ainda é permitida.
  const LEASE_MINUTES = 30
  const leaseExpiredBefore = new Date(Date.now() - LEASE_MINUTES * 60_000).toISOString()
  const { data: claimed, error: claimErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .update({ sending_started_at: new Date().toISOString() })
    .eq('id', templateId)
    .or(`sending_started_at.is.null,sending_started_at.lt.${leaseExpiredBefore}`)
    .select('id')
  if (claimErr) return jsonResponse({ error: 'Erro ao travar envio: ' + claimErr.message }, 500, req)
  if (!claimed || claimed.length === 0) {
    return jsonResponse({ error: 'Já existe um envio em andamento para este template.' }, 409, req)
  }

  try {
  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience', {
    p_org_ids: orgIds,
    p_include_landing_leads: includeLandingLeads,
  })
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]

  // Anexo (opcional) — buscado UMA VEZ antes do loop de destinatários, não
  // por destinatário (seria refazer o mesmo fetch de rede N vezes à toa).
  // Mesma tolerância de send-email.ts: se a busca falhar por qualquer
  // motivo, o envio segue sem anexo em vez de travar a campanha inteira.
  let attachmentBuffer: Uint8Array | null = null
  let attachmentFilename = 'anexo'
  let attachmentMime = 'application/octet-stream'

  const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024 // mesmo teto do bucket platform-campaign-media (migration 446)

  if (template.media_url) {
    try {
      if (!(await isPublicHttpUrlResolved(template.media_url))) {
        console.warn('[send-platform-campaign] media_url bloqueado (SSRF ou protocolo inválido):', template.media_url)
      } else {
        const res = await fetch(template.media_url, {
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        const declaredLength = Number(res.headers.get('content-length') ?? '0')
        if (declaredLength > MAX_ATTACHMENT_BYTES) {
          console.error('[send-platform-campaign] media_url excede o limite de 50MB (Content-Length) — ignorando anexo:', template.media_url)
        } else if (res.status >= 300 && res.status < 400) {
          console.error('[send-platform-campaign] media_url retornou redirect — ignorando anexo:', template.media_url)
        } else if (res.ok && res.body) {
          // Lê em stream contando bytes reais — Content-Length pode estar
          // ausente ou mentir; sem isso um servidor controlado pelo mesmo
          // admin (ou sessão comprometida) poderia servir um arquivo
          // multi-GB e esgotar memória do runtime da function.
          const reader = res.body.getReader()
          const chunks: Uint8Array[] = []
          let total = 0
          let tooLarge = false
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            total += value.byteLength
            if (total > MAX_ATTACHMENT_BYTES) { tooLarge = true; await reader.cancel(); break }
            chunks.push(value)
          }
          if (tooLarge) {
            console.error('[send-platform-campaign] media_url excede o limite de 50MB (stream) — ignorando anexo:', template.media_url)
          } else {
            const merged = new Uint8Array(total)
            let offset = 0
            for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
            attachmentBuffer = merged
            attachmentMime = template.media_type ?? res.headers.get('content-type') ?? 'application/octet-stream'
            const urlParts = template.media_url.split('/')
            attachmentFilename = urlParts[urlParts.length - 1].split('?')[0] || 'anexo'
          }
        }
      }
    } catch {
      // Non-fatal: envia sem anexo
    }
  }

  let success = 0
  let failure = 0
  let consecFailures = 0

  for (const [recipientIdx, recipient] of audience.entries()) {
    const unsubscribeUrl = recipient.origin === 'profile'
      ? `${PUBLIC_API_URL}/functions/v1/send-platform-campaign?unsubscribe_profile_id=${recipient.ref_id}`
      : `${PUBLIC_API_URL}/functions/v1/capture-landing-lead?unsubscribe=${encodeURIComponent(recipient.email)}`
    const renderedHtml = renderCampaignEmailHtml({
      title: template.title,
      badgeText: template.badge_text,
      bodyText: template.body_text,
      ctaLabel: template.cta_label,
      ctaUrl: template.cta_url,
    })
    const html = appendUnsubscribeFooter(renderedHtml, unsubscribeUrl)
    try {
      await sendSmtp(recipient.email, template.subject, html, unsubscribeUrl, attachmentBuffer
        ? { buffer: attachmentBuffer, filename: attachmentFilename, contentType: attachmentMime }
        : null)
      success++
      consecFailures = 0
    } catch (err) {
      failure++
      consecFailures++
      await logError(ctx.adminClient, {
        functionName: 'send-platform-campaign',
        error: err,
        context: { template_id: templateId, recipient_email: recipient.email },
      })
      if (consecFailures >= CIRCUIT_BREAKER_THRESHOLD) {
        console.error(`[send-platform-campaign] circuit breaker: ${consecFailures} falhas seguidas — abortando envio`)
        break
      }
    }
    await new Promise(r => setTimeout(r, 200))

    // Achado (Fase 10 da mega-auditoria): delay fixo de 200ms + circuit
    // breaker de 5 falhas seguidas não é batching de verdade — uma base de
    // clientes maior dispara em rajada contínua contra a MESMA credencial
    // SMTP compartilhada (Hostinger) usada por e-mails transacionais reais
    // (confirmação de cadastro, redefinição de senha) em outras functions.
    // Pausa maior a cada lote de 50 dá um respiro real pro provedor.
    const BATCH_SIZE = 50
    if ((recipientIdx + 1) % BATCH_SIZE === 0 && recipientIdx + 1 < audience.length) {
      await new Promise(r => setTimeout(r, 5_000))
    }
  }

  const { error: sendLogErr } = await ctx.adminClient.from('platform_campaign_sends').insert({
    template_id: templateId,
    sent_by: ctx.adminId,
    recipient_count: audience.length,
    success_count: success,
    failure_count: failure,
  })
  if (sendLogErr) console.error('[send-platform-campaign] falha ao registrar platform_campaign_sends:', sendLogErr.message)

  return jsonResponse({
    ok: true, recipient_count: audience.length, success_count: success, failure_count: failure,
  }, 200, req)
  } finally {
    await ctx.adminClient.from('platform_campaign_templates').update({ sending_started_at: null }).eq('id', templateId)
  }
})
