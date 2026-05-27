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
import {
  purchaseTemplate,
  renewalTemplate,
  cancellationTemplate,
  gracePeriodWarningTemplate,
  topupPurchaseTemplate,
  cleanupWarningTemplate,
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

type EmailType = 'purchase' | 'renewal' | 'cancellation' | 'grace_warning' | 'topup_purchase' | 'cleanup_warning'

interface Payload {
  type: EmailType
  org_id: string
  // Dados especificos (opcionais — alguns sao buscados do banco)
  plan?: string
  current_period_end?: string
  grace_end_date?: string
  amount_paid_brl?: string
  // Top-up specific
  leads_added?: number
  cycle_end_date?: string
  // Cleanup warning specific
  cleanup_date?: string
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
  if (!type || !org_id) {
    return jsonResponse({ error: 'Campos obrigatórios: type, org_id' }, 400)
  }
  if (!['purchase', 'renewal', 'cancellation', 'grace_warning', 'topup_purchase', 'cleanup_warning'].includes(type)) {
    return jsonResponse({ error: `type invalido: ${type}` }, 400)
  }
  if (!SMTP_USER || !SMTP_PASS) {
    console.error('[send-transactional-email] SMTP secrets nao configurados')
    return jsonResponse({ error: 'SMTP nao configurado no servidor' }, 500)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Resolve owner da org → email + nome
  const { data: owner } = await supabase
    .from('profiles')
    .select('id, name, role')
    .eq('org_id', org_id)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (!owner) {
    return jsonResponse({ error: 'Owner da org nao encontrado' }, 404)
  }

  const { data: { user: ownerUser }, error: userErr } = await supabase.auth.admin.getUserById(owner.id)
  if (userErr || !ownerUser?.email) {
    return jsonResponse({ error: 'Email do owner nao encontrado' }, 404)
  }

  // Resolve dados do plano se nao vieram no payload
  let plan = body.plan
  let currentPeriodEnd = body.current_period_end
  if (!plan || !currentPeriodEnd) {
    const { data: sub } = await supabase
      .from('subscriptions')
      .select('plan, current_period_end')
      .eq('org_id', org_id)
      .maybeSingle()
    plan = plan ?? sub?.plan ?? 'inicial'
    currentPeriodEnd = currentPeriodEnd ?? sub?.current_period_end ?? new Date().toISOString()
  }

  const userName = (owner.name ?? '').split(' ')[0] || ownerUser.email.split('@')[0]

  // Renderiza template apropriado
  let rendered: { subject: string; html: string }
  switch (type) {
    case 'purchase':
      rendered = purchaseTemplate({ userName, plan, currentPeriodEnd })
      break
    case 'renewal':
      rendered = renewalTemplate({
        userName, plan, currentPeriodEnd,
        amountPaidBrl: body.amount_paid_brl,
      })
      break
    case 'cancellation':
      rendered = cancellationTemplate({ userName, plan })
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
  }

  // Envia via SMTP
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    tls: { rejectUnauthorized: false },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  })

  try {
    const info = await transporter.sendMail({
      from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
      to: ownerUser.email,
      subject: rendered.subject,
      html: rendered.html,
    })
    console.log(`[send-transactional-email] type=${type} org=${org_id} to=${ownerUser.email} messageId=${info.messageId}`)
    return jsonResponse({ ok: true, type, to: ownerUser.email, message_id: info.messageId })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error(`[send-transactional-email] SMTP error type=${type} org=${org_id}: ${msg}`)
    return jsonResponse({ ok: false, error: 'Falha ao enviar email', detail: msg }, 500)
  }
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
