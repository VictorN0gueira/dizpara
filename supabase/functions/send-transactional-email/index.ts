// Edge Function pra enviar emails transacionais (compra, renovacao,
// cancelamento, alerta de inadimplencia). Chamada apenas server-to-server:
// - stripe-webhook chama com SERVICE_ROLE token
// - pg_cron (via pg_net) chama com SERVICE_ROLE token tambem
//
// NAO eh chamada pelo cliente — auth checa que o caller eh service_role.
//
// SMTP: Hostinger smtp.hostinger.com:465.
// Credenciais vem de Secrets da Edge Function (TRANSACTIONAL_SMTP_*).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { logError } from '../_shared/log-error.ts'
import { logTransactionalSend } from '../_shared/log-transactional-send.ts'
import { maskEmail } from '../_shared/mask-email.ts'
import {
  purchaseTemplate,
  renewalTemplate,
  cancellationTemplate,
  gracePeriodWarningTemplate,
  topupPurchaseTemplate,
  cleanupWarningTemplate,
  planChangeTemplate,
  accountDeletionTemplate,
  aiTopupPurchaseTemplate,
  whatsappCampaignTopupPurchaseTemplate,
  platformAdminChangeTemplate,
  aiQuotaExhaustedTemplate,
  whatsappCampaignQuotaExhaustedTemplate,
  leadStorageExhaustedTemplate,
  accountSuspendedTemplate,
  accountReactivatedTemplate,
  dataSubjectConfirmationTemplate,
  passwordResetByAdminTemplate,
  renewalReminderTemplate,
  paymentFailedTemplate,
  paymentBlockedTemplate,
  paymentActionRequiredTemplate,
  cancellationScheduledTemplate,
  refundProcessedTemplate,
  htmlToPlainText,
  termsUpdateNoticeTemplate,
} from '../_shared/transactional-templates.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Credenciais SMTP — Hostinger pra envio dos transacionais.
// Fallback pra prefixo SMTP_* compativel com auth (caso o operador
// reaproveite os mesmos secrets sem duplicar).
const SMTP_HOST = Deno.env.get('TRANSACTIONAL_SMTP_HOST') ?? Deno.env.get('SMTP_HOST') ?? 'smtp.hostinger.com'
const SMTP_PORT = parseInt(Deno.env.get('TRANSACTIONAL_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER = Deno.env.get('TRANSACTIONAL_SMTP_USER') ?? Deno.env.get('SMTP_USER') ?? ''
const SMTP_PASS = Deno.env.get('TRANSACTIONAL_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_NAME = Deno.env.get('TRANSACTIONAL_SMTP_FROM_NAME') ?? 'DizPara'
const FROM_EMAIL = Deno.env.get('TRANSACTIONAL_SMTP_FROM_EMAIL') ?? Deno.env.get('SMTP_FROM_EMAIL') ?? 'noreply@dizpara.com'

// Fonte única dos tipos aceitos: o union e a validação de body derivam daqui
// (antes eram duas listas escritas à mão, que podiam divergir em silêncio).
const EMAIL_TYPES = [
  'purchase', 'renewal', 'cancellation', 'grace_warning', 'topup_purchase', 'ai_topup_purchase',
  'whatsapp_campaign_topup_purchase', 'ai_quota_exhausted', 'whatsapp_campaign_quota_exhausted',
  'lead_storage_exhausted', 'cleanup_warning', 'plan_change', 'account_deletion', 'account_suspended',
  'account_reactivated', 'data_subject_confirmation', 'password_reset_by_admin', 'platform_admin_change',
  // Ciclo de cobrança (migration 588 + stripe-webhook)
  'renewal_reminder', 'payment_failed', 'payment_action_required', 'cancellation_scheduled', 'refund_processed',
  // Inadimplência (migration 591): conta bloqueada ao fim da carência
  'payment_blocked',
  // Aviso de mudança dos Termos/Política (seção 10 da Política; função send-terms-notice)
  'terms_update_notice',
] as const
type EmailType = typeof EMAIL_TYPES[number]

interface Payload {
  type: EmailType
  org_id: string
  // Dados especificos (opcionais — alguns sao buscados do banco)
  plan?: string
  current_period_end?: string
  grace_end_date?: string
  amount_paid_brl?: string
  // renewal_reminder specific: dias de calendário (fuso de Brasília) até a cobrança
  days_until?: number
  // payment_action_required specific: hosted_invoice_url do Stripe (3D Secure)
  action_url?: string
  // refund_processed specific (valor em reais, reaproveita refund_amount_brl abaixo)
  partial?: boolean
  // payment_failed specific: e-mail por tentativa (stripe-webhook, invoice.payment_failed)
  attempt_number?: number
  next_attempt_date?: string | null
  is_last_attempt?: boolean
  // Lead top-up specific
  leads_added?: number
  cycle_end_date?: string
  // AI top-up specific
  qualifications_added?: number
  extra_total?: number
  weekly_limit?: number
  // WhatsApp campaign top-up specific
  campaigns_added?: number
  // platform_admin_change specific
  admin_change_action?: 'granted' | 'revoked'
  target_email?: string
  actor_email?: string
  notes?: string | null
  // WhatsApp campaign quota specific
  monthly_limit?: number
  // Lead storage (base) quota specific
  leads_stored?: number
  storage_cap?: number
  // Cleanup warning specific
  cleanup_date?: string
  // Cancellation specific
  refund_amount_brl?: number
  refund_reason?: string | null
  // Plan change specific
  from_plan?: string
  to_plan?: string
  direction?: 'upgrade' | 'downgrade'
  // Override de destinatario (usado em account_deletion, onde o perfil pode ja
  // estar sendo removido) — se vier, pula o lookup org -> profile -> auth user.
  to_email?: string
  user_name?: string
  // account_suspended specific
  reason?: string
  // terms_update_notice specific (sem org_id; usa to_email)
  effective_at?: string
  changes?: string[]
  is_test?: boolean
  /** terms_update_notice: versão dos termos que o aviso anuncia (vai para o log, para provar de qual aviso foi o envio). */
  notice_version?: string
  // data_subject_confirmation specific
  confirm_url?: string
  request_type?: string
}

// Preço REAL da assinatura (subscriptions.price_*) já formatado em reais, com
// o intervalo do Stripe ("/mês" ou "/ano"). Sem valor gravado, em outra moeda
// ou inválido → undefined, e o template omite o preço em vez de chutar um.
function formatSubscriptionPrice(
  sub: { price_amount_cents: number | null; price_currency: string | null; price_interval: string | null } | null,
): string | undefined {
  if (!sub || !sub.price_amount_cents || sub.price_amount_cents <= 0) return undefined
  if (sub.price_currency && sub.price_currency.toLowerCase() !== 'brl') return undefined
  const amount = `R$ ${(sub.price_amount_cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
  if (sub.price_interval === 'year') return `${amount}/ano`
  if (sub.price_interval === 'month') return `${amount}/mês`
  return amount
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  // Auth: APENAS server-to-server pode chamar (stripe-webhook + pg_cron).
  // Usamos um token interno custom no header X-Internal-Token. O Authorization
  // bearer fica reservado pro Gateway do Supabase (que transforma o JWT entre
  // cliente e funcao). Pattern ja usado em run-scheduled-searches.
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  const expectedToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  if (!expectedToken || internalToken !== expectedToken) {
    console.warn(`[send-transactional-email] token rejected (got len=${internalToken.length})`)
    return jsonResponse({ error: 'Forbidden — server-to-server only' }, 403)
  }

  let body: Payload
  try {
    body = await req.json()
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400)
  }

  const { type, org_id } = body
  // data_subject_confirmation não tem org_id — quem solicita a exclusão
  // (LGPD Art. 18, IV) é um lead, não necessariamente cliente de nenhuma org.
  // platform_admin_change também não — é um alerta admin-pra-admin, não
  // vinculado a nenhuma organização de cliente.
  if (!type || (!org_id && type !== 'data_subject_confirmation' && type !== 'platform_admin_change' && type !== 'terms_update_notice')) {
    return jsonResponse({ error: 'Campos obrigatórios: type, org_id' }, 400)
  }
  if (!(EMAIL_TYPES as readonly string[]).includes(type)) {
    return jsonResponse({ error: `type invalido: ${type}` }, 400)
  }
  if ((type === 'data_subject_confirmation' || type === 'platform_admin_change' || type === 'terms_update_notice') && !body.to_email) {
    return jsonResponse({ error: `${type} requer to_email` }, 400)
  }
  if (!SMTP_USER || !SMTP_PASS) {
    console.error('[send-transactional-email] SMTP secrets nao configurados')
    return jsonResponse({ error: 'SMTP nao configurado no servidor' }, 500)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Destinatario: override direto (account_deletion, onde o perfil ja pode estar
  // sendo removido) ou lookup do owner da org -> email + nome.
  let recipientEmail: string
  let userName: string
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (body.to_email && !emailRegex.test(body.to_email)) {
    return jsonResponse({ error: 'Endereço de email inválido' }, 400)
  }

  if (body.to_email) {
    recipientEmail = body.to_email
    userName = (body.user_name ?? '').split(' ')[0] || body.to_email.split('@')[0]
  } else {
    const { data: owner } = await supabase
      .from('profiles')
      .select('id, name, role')
      .eq('org_id', org_id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    // Sem destinatário não há envio, mas a falha PRECISA aparecer no painel
    // /admin/sistema (card "E-mail"): quem chama via pg_cron (lembrete de renovação)
    // dispara por pg_net, assíncrono, e o cron mostra "Sucesso" mesmo quando a
    // entrega falha depois — sem esta linha o lembrete se perderia sem rastro.
    if (!owner) {
      await logTransactionalSend(supabase, {
        channel: 'email', sendType: type, orgId: org_id ?? null, recipient: null,
        status: 'failed', errorMessage: 'Owner da org nao encontrado',
      })
      return jsonResponse({ error: 'Owner da org nao encontrado' }, 404)
    }

    const { data: { user: ownerUser }, error: userErr } = await supabase.auth.admin.getUserById(owner.id)
    if (userErr || !ownerUser?.email) {
      await logTransactionalSend(supabase, {
        channel: 'email', sendType: type, orgId: org_id ?? null, recipient: null,
        status: 'failed', errorMessage: 'Email do owner nao encontrado',
      })
      return jsonResponse({ error: 'Email do owner nao encontrado' }, 404)
    }
    recipientEmail = ownerUser.email
    userName = (owner.name ?? '').split(' ')[0] || ownerUser.email.split('@')[0]
  }

  // Resolve dados do plano se nao vieram no payload (so pra tipos que usam plano).
  // data_subject_confirmation nao tem org_id (nem faz sentido buscar plano —
  // o destinatario pode nem ser cliente de nenhuma org).
  let plan = body.plan
  let currentPeriodEnd = body.current_period_end
  if ((!plan || !currentPeriodEnd) && type !== 'account_deletion' && type !== 'data_subject_confirmation' && type !== 'platform_admin_change' && type !== 'terms_update_notice') {
    const { data: sub } = await supabase
      .from('subscriptions')
      .select('plan, current_period_end')
      .eq('org_id', org_id)
      .maybeSingle()
    plan = plan ?? sub?.plan ?? 'inicial'
    currentPeriodEnd = currentPeriodEnd ?? sub?.current_period_end ?? new Date().toISOString()
  }

  // Renderiza template apropriado
  let rendered: { subject: string; html: string }
  switch (type) {
    case 'purchase':
      rendered = purchaseTemplate({
        userName, plan, currentPeriodEnd,
        amountPaidBrl: body.amount_paid_brl,
      })
      break
    case 'renewal':
      rendered = renewalTemplate({
        userName, plan, currentPeriodEnd,
        amountPaidBrl: body.amount_paid_brl,
      })
      break
    case 'cancellation':
      rendered = cancellationTemplate({
        userName, plan,
        refundAmountBrl: body.refund_amount_brl,
        refundReason: (body.refund_reason as 'reincident' | 'minimum_window' | 'no_refund_due' | 'refund_failed' | null) ?? null,
      })
      break
    case 'grace_warning':
      rendered = gracePeriodWarningTemplate({
        userName, plan,
        graceEndDate: body.grace_end_date ?? currentPeriodEnd,
      })
      break
    case 'topup_purchase':
      if (!body.leads_added || !body.amount_paid_brl) {
        return jsonResponse({ error: 'topup_purchase requer leads_added e amount_paid_brl' }, 400)
      }
      rendered = topupPurchaseTemplate({
        userName,
        leadsAdded: body.leads_added,
        amountPaidBrl: body.amount_paid_brl,
        cycleEndDate: body.cycle_end_date ?? currentPeriodEnd,
      })
      break
    case 'cleanup_warning':
      rendered = cleanupWarningTemplate({
        userName,
        cleanupDate: body.cleanup_date ?? new Date(Date.now() + 3 * 86400000).toISOString(),
      })
      break
    case 'plan_change':
      rendered = planChangeTemplate({
        userName,
        fromPlan: body.from_plan ?? 'inicial',
        toPlan: body.to_plan ?? plan ?? 'inicial',
        direction: body.direction ?? 'upgrade',
        currentPeriodEnd: currentPeriodEnd ?? new Date().toISOString(),
      })
      break
    case 'ai_topup_purchase':
      if (!body.qualifications_added || !body.amount_paid_brl) {
        return jsonResponse({ error: 'ai_topup_purchase requer qualifications_added e amount_paid_brl' }, 400)
      }
      rendered = aiTopupPurchaseTemplate({
        userName,
        qualificationsAdded: body.qualifications_added,
        amountPaidBrl: body.amount_paid_brl,
        extraTotal: body.extra_total ?? 0,
      })
      break
    case 'whatsapp_campaign_topup_purchase':
      if (!body.campaigns_added || !body.amount_paid_brl) {
        return jsonResponse({ error: 'whatsapp_campaign_topup_purchase requer campaigns_added e amount_paid_brl' }, 400)
      }
      rendered = whatsappCampaignTopupPurchaseTemplate({
        userName,
        campaignsAdded: body.campaigns_added,
        amountPaidBrl: body.amount_paid_brl,
        extraTotal: body.extra_total ?? 0,
      })
      break
    case 'ai_quota_exhausted':
      rendered = aiQuotaExhaustedTemplate({
        userName,
        weeklyLimit: body.weekly_limit ?? 100,
        plan: plan ?? 'inicial',
      })
      break
    case 'whatsapp_campaign_quota_exhausted':
      rendered = whatsappCampaignQuotaExhaustedTemplate({
        userName,
        monthlyLimit: body.monthly_limit ?? 0,
        plan: plan ?? 'inicial',
      })
      break
    case 'lead_storage_exhausted':
      if (body.leads_stored == null || body.storage_cap == null) {
        return jsonResponse({ error: 'lead_storage_exhausted requer leads_stored e storage_cap' }, 400)
      }
      rendered = leadStorageExhaustedTemplate({
        userName,
        leadsStored: body.leads_stored,
        storageCap: body.storage_cap,
        plan: plan ?? 'inicial',
      })
      break
    case 'account_deletion':
      rendered = accountDeletionTemplate({ userName })
      break
    case 'account_suspended':
      rendered = accountSuspendedTemplate({
        userName,
        reason: body.reason ?? 'Suspensa por administrador',
      })
      break
    case 'account_reactivated':
      rendered = accountReactivatedTemplate({ userName })
      break
    case 'password_reset_by_admin':
      rendered = passwordResetByAdminTemplate({
        userName,
        reason: body.reason ?? 'Redefinida por um administrador da plataforma',
      })
      break
    case 'platform_admin_change':
      if (!body.admin_change_action || !body.target_email || !body.actor_email) {
        return jsonResponse({ error: 'platform_admin_change requer admin_change_action, target_email e actor_email' }, 400)
      }
      rendered = platformAdminChangeTemplate({
        userName,
        action: body.admin_change_action,
        targetEmail: body.target_email,
        actorEmail: body.actor_email,
        notes: body.notes ?? null,
      })
      break
    case 'terms_update_notice':
      if (!body.effective_at || !Array.isArray(body.changes) || body.changes.length === 0) {
        return jsonResponse({ error: 'terms_update_notice requer effective_at e changes' }, 400)
      }
      rendered = termsUpdateNoticeTemplate({
        userName,
        effectiveAt: body.effective_at,
        changes: body.changes.map(String),
        isTest: body.is_test === true,
      })
      break
    case 'data_subject_confirmation':
      if (!body.confirm_url) {
        return jsonResponse({ error: 'data_subject_confirmation requer confirm_url' }, 400)
      }
      rendered = dataSubjectConfirmationTemplate({ confirmUrl: body.confirm_url, requestType: body.request_type })
      break
    // ── Ciclo de cobrança (migration 588 + stripe-webhook) ──────────────────
    case 'renewal_reminder': {
      // O preço vem do que a assinatura REALMENTE paga (price_* gravado pelo
      // webhook). Sem valor gravado o template omite o preço — nunca usa o mapa
      // de venda, que erraria pra quem assinou num price legado.
      const { data: priceRow } = await supabase
        .from('subscriptions')
        .select('price_amount_cents, price_currency, price_interval')
        .eq('org_id', org_id)
        .maybeSingle()
      const periodEnd = currentPeriodEnd ?? new Date().toISOString()
      const daysUntil = typeof body.days_until === 'number' && Number.isFinite(body.days_until)
        ? body.days_until
        : Math.max(0, Math.round((new Date(periodEnd).getTime() - Date.now()) / 86_400_000))
      rendered = renewalReminderTemplate({
        userName,
        plan: plan ?? 'inicial',
        currentPeriodEnd: periodEnd,
        daysUntil,
        priceLabel: formatSubscriptionPrice(priceRow),
      })
      break
    }
    case 'payment_failed':
      rendered = paymentFailedTemplate({
        userName,
        plan: plan ?? 'inicial',
        graceEndDate: body.grace_end_date ?? currentPeriodEnd ?? new Date().toISOString(),
        attemptNumber: typeof body.attempt_number === 'number' ? body.attempt_number : undefined,
        nextAttemptDate: typeof body.next_attempt_date === 'string' ? body.next_attempt_date : null,
        isLastAttempt: body.is_last_attempt === true,
      })
      break
    case 'payment_blocked':
      rendered = paymentBlockedTemplate({ userName, plan: plan ?? 'inicial' })
      break
    case 'payment_action_required':
      rendered = paymentActionRequiredTemplate({
        userName,
        plan: plan ?? 'inicial',
        actionUrl: body.action_url,
      })
      break
    case 'cancellation_scheduled':
      rendered = cancellationScheduledTemplate({
        userName,
        plan: plan ?? 'inicial',
        accessUntil: currentPeriodEnd ?? new Date().toISOString(),
      })
      break
    case 'refund_processed':
      if (typeof body.refund_amount_brl !== 'number' || !(body.refund_amount_brl > 0)) {
        return jsonResponse({ error: 'refund_processed requer refund_amount_brl > 0' }, 400)
      }
      rendered = refundProcessedTemplate({
        userName,
        amountBrl: body.refund_amount_brl,
        partial: body.partial === true,
      })
      break
  }

  // Envia via SMTP
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    tls: { rejectUnauthorized: true },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  })

  // terms_update_notice: marca [TESTE] e a versao no log, para a rotina de reservas vencidas (send-terms-notice) so tratar como entrega o
  // envio REAL desta versao. Explicito `false` (nunca ausente): o filtro por metadata->>is_test = 'false' nao enxerga chave ausente.
  const noticeLogMetadata = type === 'terms_update_notice'
    ? { is_test: body.is_test === true, notice_version: typeof body.notice_version === 'string' ? body.notice_version : null }
    : undefined

  try {
    const info = await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: recipientEmail,
      subject: rendered.subject,
      html: rendered.html,
      // Fase 27.13: fallback text/plain — clientes que bloqueiam HTML (ou o
      // notification legal data_subject_confirmation, cujo único CTA fica
      // ilegível sem HTML) continuam com o conteúdo e o link acionável.
      text: htmlToPlainText(rendered.html),
    })
    // Destinatario MASCARADO: o log do container e persistente e e-mail de cliente e dado pessoal (o endereco completo fica so em transactional_send_log).
    console.log(`[send-transactional-email] type=${type} org=${org_id} to=${maskEmail(recipientEmail)} messageId=${info.messageId}`)
    await logTransactionalSend(supabase, {
      channel: 'email',
      sendType: type,
      orgId: org_id ?? null,
      recipient: recipientEmail,
      status: 'sent',
      metadata: noticeLogMetadata,
    })
    return jsonResponse({ ok: true, type, to: recipientEmail, message_id: info.messageId })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // A recusa de RCPT do SMTP costuma trazer o endereco na mensagem; platform_error_log nao tem retencao. O endereco completo fica so em
    // transactional_send_log (recipient).
    const maskedMsg = recipientEmail ? msg.split(recipientEmail).join(maskEmail(recipientEmail)) : msg
    await logError(supabase, { functionName: 'send-transactional-email', error: new Error(maskedMsg), orgId: org_id })
    await logTransactionalSend(supabase, {
      channel: 'email',
      sendType: type,
      orgId: org_id ?? null,
      recipient: recipientEmail,
      status: 'failed',
      errorMessage: msg,
      metadata: noticeLogMetadata,
    })
    console.error(`[send-transactional-email] SMTP error type=${type} org=${org_id}: ${maskedMsg}`)
    return jsonResponse({ ok: false, error: 'Falha ao enviar email', detail: msg }, 500)
  }
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
