import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logError } from '../_shared/log-error.ts'
import { PLAN_LIMITS, WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows, disableExcessOfficialAutomations, disableExcessWhatsappInstances } from '../_shared/plan-limits.ts'
import { isActivatableSubscriptionStatus, isCheckoutSessionPaid } from '../_shared/stripe-payment-gates.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { subscriptionPriceFields } from '../_shared/subscription-price.ts'
import { invoiceAttemptInfo, invoiceSubscriptionId } from '../_shared/stripe-invoice.ts'
import { planReplacement, planRetirement } from '../_shared/subscription-replace.ts'
import { cancellationEmailDedupKey } from '../_shared/billing-email-keys.ts'

// Tipo concreto do client criado abaixo (createClient(url, key), sem schema
// genérico). `ReturnType<typeof createClient>` parece equivalente mas NÃO é:
// createClient tem overloads genéricas e o TS resolve ReturnType usando a
// última assinatura (a mais genérica), que degrada .from()/.rpc() pra
// "never" quando o client passa por um parâmetro de função — cada chamada
// dentro da função vira erro de tipo (confirmado via deno check). Usar o
// tipo concreto evita a degradação.
type DbClient = SupabaseClient<any, 'public', 'public', any, any>

// Pacotes extras de leads (one-time payments). Cada Price ID mapeia
// para a quantidade de leads que o cliente recebe quando o pagamento
// for confirmado. Valores precisam coincidir com src/features/billing/Billing.tsx.
const TOPUP_PRICE_TO_LEADS: Record<string, number> = {
  // Top-ups v4 (R$65/145/290 — reprecificados em 2026-09-06). Manter em sync
  // com leadTopups em src/features/billing/Billing.tsx.
  'price_1UCkVFDEIM6JilOt3KaDK3yJ': 150,    // R$65 / 150 leads
  'price_1UCkVGDEIM6JilOtOLhhSl2M': 350,    // R$145 / 350 leads
  'price_1UCkVHDEIM6JilOtfu4Qp93n': 700,    // R$290 / 700 leads
  // Top-ups v3 (R$55/125/240) — retrocompat, retirados de venda em
  // create-checkout-session (TOPUP_PRICES), mantidos aqui pra resolver
  // webhooks de compras já concluídas ou em trânsito no momento do deploy.
  'price_1TfMqtDEIM6JilOtOvCzhNP6': 150,    // R$55 / 150 leads (era 200)
  'price_1TfMqtDEIM6JilOtMRSOWeDc': 350,    // R$125 / 350 leads (era 500)
  'price_1TfMquDEIM6JilOtk0w9KTD5': 700,    // R$240 / 700 leads (era 1.000)
  // Top-ups v2 (R$69 / R$249 / R$429) — retrocompat, retirados de venda em
  // create-checkout-session (TOPUP_PRICES), mas mantidos aqui pra resolver
  // webhooks de compras já concluídas no passado sob esse preço.
  'price_1TZDunDEIM6JilOtTDPzB72O': 1000,   // R$ 69
  'price_1TZDusDEIM6JilOtGe3duk9K': 5000,   // R$ 249
  'price_1TZDuuDEIM6JilOtOkcUWUL0': 10000,  // R$ 429
  // Top-ups v1 — retrocompat com compras em andamento
  'price_1TYxmBDEIM6JilOtroX2QcM9': 1000,   // R$ 29
  'price_1TYxmDDEIM6JilOtCX6FIZep': 5000,   // R$ 119
  'price_1TYxmEDEIM6JilOtnf0rKuyO': 10000,  // R$ 199
}

// Pacotes extras de qualificações por IA (one-time). Cada Price ID mapeia
// para a quantidade de qualificações creditadas quando o pagamento for confirmado.
// Valores precisam coincidir com src/features/billing/Billing.tsx (aiTopups).
const AI_TOPUP_PRICE_TO_QUALIFICATIONS: Record<string, number> = {
  'price_1UCkVIDEIM6JilOtPlmbiAfd': 100,    // R$35 / 100 qualificações
  'price_1UCkVIDEIM6JilOtgx8WPYKh': 500,    // R$119 / 500 qualificações
  'price_1UCkVJDEIM6JilOtPF1RtX0F': 2000,   // R$329 / 2.000 qualificações
  // Preço anterior (R$29/99/279) — retrocompat, retirados de venda em
  // create-checkout-session (AI_TOPUP_PRICES), mantidos aqui pra resolver
  // webhooks de compras já concluídas ou em trânsito no momento do deploy.
  'price_1TgFLqDEIM6JilOtaxTDQUPl': 100,    // R$29 / 100 qualificações
  'price_1TgFNsDEIM6JilOtPHB3he2c': 500,    // R$99 / 500 qualificações
  'price_1TgFOnDEIM6JilOtz6PglWod': 2000,   // R$279 / 2.000 qualificações
}

// Pacotes extras de disparo de campanha WhatsApp (one-time). Cada Price ID
// mapeia para a quantidade de disparos creditados quando o pagamento for
// confirmado. Valores precisam coincidir com src/features/billing/Billing.tsx
// (whatsappCampaignTopups) e create-checkout-session/index.ts (WHATSAPP_CAMPAIGN_TOPUP_PRICES).
const WHATSAPP_CAMPAIGN_TOPUP_PRICE_TO_COUNT: Record<string, number> = {
  'price_1UCLPxDEIM6JilOtgqFELRYY': 10,  // R$18 / 10 disparos
  'price_1UCLPyDEIM6JilOtGsotVLuT': 25,  // R$40 / 25 disparos
  'price_1UCLPyDEIM6JilOtZdW5PXSu': 60,  // R$90 / 60 disparos
}

const GRACE_PERIOD_DAYS = 3

// Ranking de planos pra detectar upgrade vs downgrade na troca de plano.
const PLAN_RANK: Record<string, number> = {
  basico: 1, inicial: 2, pro: 3, business: 4,
}

function planFromPriceId(priceId: string): string | null {
  return PRICE_TO_PLAN[priceId] ?? null
}

function leadsFromTopupPriceId(priceId: string): number | null {
  return TOPUP_PRICE_TO_LEADS[priceId] ?? null
}

function gracePeriodEnd(): string {
  const d = new Date()
  d.setDate(d.getDate() + GRACE_PERIOD_DAYS)
  return d.toISOString()
}

// disableExcessFlows: movida pra _shared/plan-limits.ts (Fase 28.4) — admin-actions
// (updateOrgPlan) reusa a mesma lógica em vez de duplicar.

// Teto do envio de e-mail: o runtime mata a requisição do webhook aos 60 s, e um
// send-transactional-email lento (SMTP travado) não pode segurar o processamento
// de um evento de cobrança — principalmente o de reembolso, que revoga acesso.
const EMAIL_FETCH_TIMEOUT_MS = 15_000

// Dispara email transacional. Roda em background — webhook responde
// 200 pro Stripe mesmo se o email falhar (Stripe nao deve retry por
// falha de email). Devolve se o envio foi aceito pela função (2xx), pra quem
// deduplica poder liberar a chave e tentar de novo num próximo evento.
async function sendTransactionalEmail(
  type: 'purchase' | 'renewal' | 'cancellation' | 'topup_purchase' | 'ai_topup_purchase' | 'whatsapp_campaign_topup_purchase' | 'ai_quota_exhausted' | 'plan_change'
    | 'payment_failed' | 'payment_action_required' | 'cancellation_scheduled' | 'refund_processed',
  payload: Record<string, unknown>,
): Promise<boolean> {
  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  try {
    const res = await fetch(`${url}/functions/v1/send-transactional-email`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${serviceKey}`,
        'X-Internal-Token': internalToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type, ...payload }),
      signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      console.error(`[stripe-webhook] email ${type} falhou: HTTP ${res.status} ${txt}`)
      return false
    }
    return true
  } catch (e) {
    console.error(`[stripe-webhook] email ${type} erro:`, e)
    return false
  }
}

// E-mail de cobrança no máximo UMA vez por chave (ex.: tipo + fatura, ou o id do
// reembolso), na tabela stripe_processed_events — mesmo padrão INSERT +
// unique_violation do 'refund_topup:<charge.id>' mais abaixo. Antes o aviso de
// pagamento recusado dependia de grace_period_end estar vazio: um grace já
// preenchido (ou o outro evento da mesma falha, 3D Secure) calava o cliente.
// Se o envio falha, a chave é liberada pra uma próxima retentativa do Stripe
// (que reemite o evento da mesma fatura) poder avisar de novo.
async function sendBillingEmailOnce(
  supabase: DbClient,
  dedupKey: string,
  type: Parameters<typeof sendTransactionalEmail>[0],
  payload: Record<string, unknown>,
): Promise<void> {
  const { error: claimErr } = await supabase
    .from('stripe_processed_events')
    .insert({ event_key: dedupKey, metadata: { kind: 'billing_email', type, org_id: payload.org_id ?? null } })
  if (claimErr) {
    if (claimErr.code === '23505') {
      console.log(`[stripe-webhook] e-mail ${type} já enviado (${dedupKey}) — ignorando`)
      return
    }
    // Falha inesperada do banco: avisar (e arriscar uma duplicata) é melhor que calar o cliente.
    console.error(`[stripe-webhook] dedup do e-mail ${type} falhou (${dedupKey}):`, claimErr)
  }
  const sent = await sendTransactionalEmail(type, payload)
  if (!sent && !claimErr) {
    const { error: releaseErr } = await supabase.from('stripe_processed_events').delete().eq('event_key', dedupKey)
    if (releaseErr) console.error(`[stripe-webhook] liberar chave ${dedupKey} falhou:`, releaseErr)
  }
}

// O PaymentIntent da fatura está esperando o cliente autenticar no banco (3D
// Secure)? Nesse caso o e-mail certo é o de "confirme com seu banco"
// (invoice.payment_action_required), não o de "pagamento não aprovado" — o Stripe
// costuma emitir os dois eventos pra mesma falha. Falha da consulta = false: na
// dúvida, avisa.
async function invoiceAwaitsAuthentication(stripe: Stripe, rawInvoice: Stripe.Invoice): Promise<boolean> {
  try {
    // O payload de webhook na API clover não traz invoice.payment_intent (undefined, não
    // null): sem reler, a função devolvia false pra qualquer fatura e o cliente com 3DS
    // pendente recebia o e-mail errado ("pagamento não aprovado"). O client fixado em
    // acacia devolve o campo.
    const invoice = rawInvoice.payment_intent === undefined && rawInvoice.id
      ? await stripe.invoices.retrieve(rawInvoice.id, { expand: ['payment_intent'] })
      : rawInvoice
    const pi = invoice.payment_intent
    const piId = typeof pi === 'string' ? pi : pi?.id
    if (!piId) return false
    const intent = typeof pi === 'object' && pi ? pi : await stripe.paymentIntents.retrieve(piId)
    return intent.status === 'requires_action' || intent.last_payment_error?.code === 'authentication_required'
  } catch (e) {
    console.error('[stripe-webhook] invoiceAwaitsAuthentication falhou (ignorado):', e)
    return false
  }
}

// Mesmo valor de REFUND_SOURCE_TAG em cancel-subscription/index.ts: reembolso
// criado pelo próprio app. Esse não gera o e-mail "reembolso processado" — o de
// cancelamento já informa o valor, e duplicar confundiria o cliente.
const APP_REFUND_SOURCE_TAG = 'cancel_subscription_anti_abuse'

// Quantos reembolsos recentes da mesma cobrança este evento avisa, no máximo.
// Limita o tempo do webhook (cada envio pode levar até EMAIL_FETCH_TIMEOUT_MS) —
// reembolsos de uma única fatura são, na prática, 1 ou 2.
const MAX_REFUND_EMAILS_PER_EVENT = 2

// Avisa o cliente de reembolso de FATURA DE ASSINATURA feito fora do app (painel
// do Stripe). Cada reembolso é avisado UMA vez, pelo id dele: um evento
// charge.refunded pode ser processado depois de outro reembolso da mesma cobrança
// (ex.: R$100 e depois R$47), e pegar só "o mais recente" perderia um e repetiria
// o outro. Best-effort: qualquer falha só loga, nunca derruba o webhook nem altera
// a lógica de downgrade do handler de charge.refunded.
async function notifyRefundProcessed(
  supabase: DbClient,
  stripe: Stripe,
  charge: Stripe.Charge,
): Promise<void> {
  try {
    if (!charge.invoice) return // top-ups têm fluxo próprio
    const invoice = await stripe.invoices.retrieve(charge.invoice as string)
    if (!invoice.subscription) return

    const { data: existing } = await supabase
      .from('subscriptions')
      .select('org_id')
      .eq('stripe_subscription_id', invoice.subscription as string)
      .maybeSingle()
    if (!existing) return

    const refunds = await stripe.refunds.list({ charge: charge.id, limit: 10 })
    const candidates = (refunds.data as Stripe.Refund[])
      .filter((r: Stripe.Refund) => r.amount > 0 && r.status !== 'failed' && r.status !== 'canceled')
      .filter((r: Stripe.Refund) => r.metadata?.source !== APP_REFUND_SOURCE_TAG)
      .sort((a: Stripe.Refund, b: Stripe.Refund) => a.created - b.created)
      .slice(-MAX_REFUND_EMAILS_PER_EVENT)

    for (const refund of candidates) {
      await sendBillingEmailOnce(supabase, `billing_email:refund_processed:${refund.id}`, 'refund_processed', {
        org_id: existing.org_id,
        refund_amount_brl: refund.amount / 100,
        // "parcial" = este reembolso é menor que a cobrança original
        partial: refund.amount < charge.amount,
      })
    }
  } catch (e) {
    console.error('[stripe-webhook] notifyRefundProcessed falhou (ignorado):', e)
  }
}

// ── Crédito de top-up de qualificações IA ("ai_topup") ──────────────────────
// Extraído pra ser reutilizável tanto por checkout.session.completed (fluxo
// síncrono, cartão) quanto por checkout.session.async_payment_succeeded
// (Pix/boleto confirmados depois). Retorna Response em erro de banco (o
// caller deve repassá-la pro Stripe pra disparar retry); retorna null em
// sucesso ou rejeição válida (já logada internamente).
async function creditAiTopup(
  supabase: DbClient,
  orgId: string,
  session: Stripe.Checkout.Session,
): Promise<Response | null> {
  const { data: subAtWebhook } = await supabase
    .from('subscriptions')
    .select('status')
    .eq('org_id', orgId)
    .single()
  const statusAtWebhook = subAtWebhook?.status ?? ''
  if (!statusAtWebhook || !['active', 'past_due'].includes(statusAtWebhook)) {
    console.warn(`[stripe-webhook] ai_topup rejeitado: status=${statusAtWebhook} org=${orgId}`)
    return null
  }

  const priceId = session.metadata?.price_id ?? ''
  const qualificationsToAdd = AI_TOPUP_PRICE_TO_QUALIFICATIONS[priceId] ?? null
  if (!qualificationsToAdd) {
    console.error(`[stripe-webhook] ai_topup priceId desconhecido: ${priceId}`)
    return null
  }

  // Rejeita cobranças com valor zero — previne uso de códigos promocionais 100% off
  if ((session.amount_total ?? 0) <= 0) {
    console.warn(`[stripe-webhook] ai_topup rejeitado: amount_total=${session.amount_total} org=${orgId}`)
    return null
  }

  const { data: rpcResult, error: rpcErr } = await supabase.rpc('add_extra_ai_qualifications', {
    p_org_id: orgId,
    p_amount: qualificationsToAdd,
    p_stripe_session_id: session.id,
  })
  if (rpcErr) {
    // Achado HIGH H4 (auditoria 2026-10-02): devolver null aqui fazia o
    // evento ser marcado como processado mesmo com a RPC tendo falhado --
    // cliente pagou e nunca recebeu o crédito, sem o Stripe reentregar
    // (nunca houve erro HTTP) e sem alerta real (reportToSentry é no-op,
    // SENTRY_DSN vazio em produção). Devolver 500 faz o Stripe reentregar o
    // evento (seguro: add_extra_ai_qualifications dedupe por
    // stripe_session_id dentro da própria transação), e logError grava em
    // platform_error_log (visível em /admin/sistema) de verdade.
    console.error('[stripe-webhook] add_extra_ai_qualifications falhou:', rpcErr)
    await logError(supabase, { functionName: 'stripe-webhook', error: rpcErr, orgId, context: { price_id: priceId, qualifications: qualificationsToAdd } })
    return new Response('Database error', { status: 500 })
  }
  const newTotal = (rpcResult as { extra_ai_qualifications?: number })?.extra_ai_qualifications ?? 0
  console.log(`[stripe-webhook] ai_topup ${qualificationsToAdd} qualificações creditadas em ${orgId} (total extra: ${newTotal})`)

  const { error: logAiErr } = await supabase.rpc('log_org_event', {
    p_org_id:      orgId,
    p_actor_id:    null,
    p_event_type:  'extra_ai_purchased',
    p_entity_name: `${qualificationsToAdd} qualificações IA`,
    p_metadata:    { count: qualificationsToAdd, amount_cents: session.amount_total ?? 0 },
  })
  if (logAiErr) console.warn('[stripe-webhook] log extra_ai falhou:', logAiErr.message)

  const amountTotal = (session.amount_total ?? 0) / 100
  const amountPaidBrl = `R$ ${amountTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`

  await sendTransactionalEmail('ai_topup_purchase', {
    org_id: orgId,
    qualifications_added: qualificationsToAdd,
    amount_paid_brl: amountPaidBrl,
    extra_total: newTotal,
  })
  return null
}

// ── Crédito de top-up de disparos de campanha WhatsApp ("whatsapp_campaign_topup") ──
// Mesmo motivo de extração/estrutura que creditAiTopup, acima.
async function creditWhatsappCampaignTopup(
  supabase: DbClient,
  orgId: string,
  session: Stripe.Checkout.Session,
): Promise<Response | null> {
  const { data: subAtWebhook } = await supabase
    .from('subscriptions')
    .select('status')
    .eq('org_id', orgId)
    .single()
  const statusAtWebhook = subAtWebhook?.status ?? ''
  if (!statusAtWebhook || !['active', 'past_due'].includes(statusAtWebhook)) {
    console.warn(`[stripe-webhook] whatsapp_campaign_topup rejeitado: status=${statusAtWebhook} org=${orgId}`)
    return null
  }

  const priceId = session.metadata?.price_id ?? ''
  const campaignsToAdd = WHATSAPP_CAMPAIGN_TOPUP_PRICE_TO_COUNT[priceId] ?? null
  if (!campaignsToAdd) {
    console.error(`[stripe-webhook] whatsapp_campaign_topup priceId desconhecido: ${priceId}`)
    return null
  }

  // Rejeita cobranças com valor zero — previne uso de códigos promocionais 100% off
  if ((session.amount_total ?? 0) <= 0) {
    console.warn(`[stripe-webhook] whatsapp_campaign_topup rejeitado: amount_total=${session.amount_total} org=${orgId}`)
    return null
  }

  const { data: newTotal, error: rpcErr } = await supabase.rpc('add_extra_whatsapp_campaigns', {
    p_org_id: orgId,
    p_amount: campaignsToAdd,
    p_stripe_session_id: session.id,
  })
  if (rpcErr) {
    // Achado HIGH H4 (auditoria 2026-10-02): mesmo raciocínio de
    // creditAiTopup acima -- 500 faz o Stripe reentregar (dedupe seguro por
    // stripe_session_id), logError grava alerta real.
    console.error('[stripe-webhook] add_extra_whatsapp_campaigns falhou:', rpcErr)
    await logError(supabase, { functionName: 'stripe-webhook', error: rpcErr, orgId, context: { price_id: priceId, campaigns: campaignsToAdd } })
    return new Response('Database error', { status: 500 })
  }
  console.log(`[stripe-webhook] whatsapp_campaign_topup ${campaignsToAdd} disparos creditados em ${orgId} (total extra: ${newTotal})`)

  const { error: logWaErr } = await supabase.rpc('log_org_event', {
    p_org_id:      orgId,
    p_actor_id:    null,
    p_event_type:  'extra_whatsapp_campaigns_purchased',
    p_entity_name: `${campaignsToAdd} disparos extras`,
    p_metadata:    { count: campaignsToAdd, amount_cents: session.amount_total ?? 0 },
  })
  if (logWaErr) console.warn('[stripe-webhook] log extra_whatsapp_campaigns falhou:', logWaErr.message)

  const amountTotal = (session.amount_total ?? 0) / 100
  const amountPaidBrl = `R$ ${amountTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`

  await sendTransactionalEmail('whatsapp_campaign_topup_purchase', {
    org_id: orgId,
    campaigns_added: campaignsToAdd,
    amount_paid_brl: amountPaidBrl,
    extra_total: newTotal,
  })
  return null
}

// ── Crédito de top-up de leads ("lead_topup") ────────────────────────────────
// Mesmo motivo de extração que creditAiTopup, acima.
async function creditLeadTopup(
  supabase: DbClient,
  orgId: string,
  session: Stripe.Checkout.Session,
): Promise<Response | null> {
  // Re-valida status da assinatura no momento do webhook.
  // O status pode ter mudado entre o create-checkout-session (onde o check
  // foi feito) e agora (o usuario pode ter cancelado no intervalo).
  const { data: subAtWebhook } = await supabase
    .from('subscriptions')
    .select('status')
    .eq('org_id', orgId)
    .single()
  const statusAtWebhook = subAtWebhook?.status ?? ''
  if (!statusAtWebhook || !['active', 'past_due'].includes(statusAtWebhook)) {
    console.warn(`[stripe-webhook] topup rejeitado: status da org ${orgId} = '${statusAtWebhook}' no momento do webhook`)
    return null
  }

  // Recupera priceId do line_item (vem nos metadados que setamos no create-checkout)
  const priceId = session.metadata?.price_id ?? ''
  const leadsToAdd = leadsFromTopupPriceId(priceId)
  if (!leadsToAdd) {
    console.error(`[stripe-webhook] topup priceId desconhecido: ${priceId}`)
    return null
  }

  // Rejeita cobranças com valor zero — previne uso de códigos promocionais 100% off
  if ((session.amount_total ?? 0) <= 0) {
    console.warn(`[stripe-webhook] lead_topup rejeitado: amount_total=${session.amount_total} org=${orgId}`)
    return null
  }

  // Audit trail incluso na RPC
  const { data: newTotal, error: rpcErr } = await supabase.rpc('add_extra_leads', {
    p_org_id: orgId,
    p_amount: leadsToAdd,
    p_stripe_session_id: session.id,
  })
  if (rpcErr) {
    // Achado HIGH H4 (auditoria 2026-10-02): mesmo raciocínio de
    // creditAiTopup acima -- 500 faz o Stripe reentregar (dedupe seguro por
    // stripe_session_id), logError grava alerta real.
    console.error('[stripe-webhook] add_extra_leads falhou:', rpcErr)
    await logError(supabase, { functionName: 'stripe-webhook', error: rpcErr, orgId, context: { price_id: priceId, leads: leadsToAdd } })
    return new Response('Database error', { status: 500 })
  }
  console.log(`[stripe-webhook] topup ${leadsToAdd} leads creditados em ${orgId} (total extra: ${newTotal})`)

  const { error: logLeadsErr } = await supabase.rpc('log_org_event', {
    p_org_id:      orgId,
    p_actor_id:    null,
    p_event_type:  'extra_leads_purchased',
    p_entity_name: `${leadsToAdd} leads extras`,
    p_metadata:    { count: leadsToAdd, amount_cents: session.amount_total ?? 0 },
  })
  if (logLeadsErr) console.warn('[stripe-webhook] log extra_leads falhou:', logLeadsErr.message)

  // Email de confirmacao
  const amountTotal = (session.amount_total ?? 0) / 100
  const amountPaidBrl = `R$ ${amountTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`

  // Pega o fim do ciclo atual da org pra incluir no email
  const { data: org } = await supabase
    .from('organizations')
    .select('leads_cycle_start')
    .eq('id', orgId)
    .single()
  const cycleEnd = org?.leads_cycle_start
    ? new Date(new Date(org.leads_cycle_start).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()

  await sendTransactionalEmail('topup_purchase', {
    org_id: orgId,
    leads_added: leadsToAdd,
    amount_paid_brl: amountPaidBrl,
    cycle_end_date: cycleEnd,
  })
  return null
}

// ── Ativação de assinatura a partir de um Checkout Session já pago ──────────
// Chamada por checkout.session.completed (payment_status já 'paid' no
// momento síncrono) e por checkout.session.async_payment_succeeded (Pix/
// boleto confirmados depois — o mesmo Checkout Session é reentregue quando
// o pagamento efetivamente cai). Retorna Response em erro de banco (repassar
// pro Stripe); null em sucesso ou quando a subscription no Stripe ainda não
// está num status utilizável.
async function activateSubscriptionFromCheckoutSession(
  supabase: DbClient,
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  orgId: string,
): Promise<Response | null> {
  const customerId = session.customer as string
  const subscriptionId = session.subscription as string

  const sub = await stripe.subscriptions.retrieve(subscriptionId)
  const priceId = sub.items.data[0]?.price.id
  const plan = planFromPriceId(priceId)
  if (!plan) {
    console.error(`[stripe-webhook] activateSubscriptionFromCheckoutSession: priceId desconhecido '${priceId}' — subscription nao ativada`)
    return null
  }

  // Só concede acesso pago quando a assinatura no Stripe está de fato usável.
  // payment_status='paid' não implica sub.status='active' — pode já ter sido
  // cancelada/incompleta por outro motivo entre a criação e a confirmação.
  if (!isActivatableSubscriptionStatus(sub.status)) {
    console.warn(`[stripe-webhook] activateSubscriptionFromCheckoutSession: sub.status='${sub.status}' — subscription nao ativada para org ${orgId}`)
    return null
  }

  // Pagamento identificado por um Checkout (inclusive o de quem estava em atraso e comprou outro
  // plano com cartão novo): se a org estava com o ciclo de cota congelado, zera AGORA e ANTES do
  // upsert, lendo a linha anterior (depois do upsert ela já é a nova e 'active'). Fazer antes
  // também torna a reentrega do evento segura: se algo falhar daqui pra frente, a linha ainda é a
  // antiga, o reset roda de novo e é idempotente.
  const { data: prevSub } = await supabase.from('subscriptions').select('status, plan').eq('org_id', orgId).maybeSingle()
  if (planReplacement(prevSub).resetCycle) {
    const { error: cycleErr } = await supabase.rpc('reset_org_cycle_after_payment', { p_org_id: orgId })
    if (cycleErr) {
      console.error('[stripe-webhook] activateSubscriptionFromCheckoutSession: erro ao zerar o ciclo de cota:', cycleErr)
      return new Response('Database error', { status: 500 })
    }
  }

  const { error: subErr } = await supabase.from('subscriptions').upsert({
    org_id: orgId,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId,
    status: sub.status,
    plan,
    current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
    grace_period_end: null,
    cancel_at_period_end: sub.cancel_at_period_end,
    ...subscriptionPriceFields(sub),
  }, { onConflict: 'org_id' })
  if (subErr) {
    console.error('[stripe-webhook] Falha ao upsert subscription:', subErr)
    return new Response('Database error', { status: 500 })
  }

  const { error: logPlanErr } = await supabase.rpc('log_org_event', {
    p_org_id:      orgId,
    p_actor_id:    null,
    p_event_type:  'plan_purchased',
    p_entity_name: `Plano ${plan}`,
    p_metadata:    { plan, amount_cents: session.amount_total ?? 0 },
  })
  if (logPlanErr) console.warn('[stripe-webhook] log plan_purchased falhou:', logPlanErr.message)

  const { error: orgErr } = await supabase.from('organizations').update({
    plan,
    leads_limit: PLAN_LIMITS[plan],
  }).eq('id', orgId)
  if (orgErr) {
    console.error('[stripe-webhook] Falha ao atualizar organization:', orgErr)
    return new Response('Database error', { status: 500 })
  }

  // Downgrade por troca de plano (ex.: org Pro em atraso compra o Básico): o customer.subscription
  // .updated já desativa o excedente quando o plano cai, mas este caminho (Checkout que substitui a
  // linha) nunca passava por lá, e a org ficaria com fluxos/automações/conexões do plano antigo
  // rodando no plano barato. Desativa (não deleta): reativa no upgrade.
  if (prevSub?.plan && (PLAN_RANK[plan] ?? 0) < (PLAN_RANK[prevSub.plan] ?? 0)) {
    await disableExcessFlows(supabase, orgId, plan)
    await disableExcessOfficialAutomations(supabase, orgId, plan)
    await disableExcessWhatsappInstances(supabase, orgId, plan)
  }

  // Outras assinaturas do MESMO customer (duplicatas da que acabou de ser paga), decididas pelo que
  // existe no Stripe, não pelo banco: idempotente na reentrega (a linha já aponta para a nova).
  //   - em atraso/nunca paga: cancela AGORA, sem cobrar e sem proração (voltaria a cobrar em dobro);
  //   - já PAGA (cliente em atraso abriu o Checkout, pagou a antiga e concluiu o Checkout): encerra
  //     ao fim do período já pago e avisa o painel, sem reembolso e sem nova cobrança.
  // A linha já aponta para a nova, então o customer.subscription.deleted da antiga não acha linha e
  // não rebaixa a org. Falha ao CANCELAR = 500 (o Stripe reentrega e tenta de novo; o e-mail de
  // compra só sai no fim). Falha ao ANULAR fatura é só melhor esforço: não pode travar o resto.
  // GUARDA CRÍTICA: sem um customer válido, subscriptions.list devolveria as assinaturas de TODOS
  // os clientes da conta e isto cancelaria as de outras pessoas. Só roda com um id cus_ explícito.
  const retireCustomerId = typeof customerId === 'string' && customerId.startsWith('cus_') ? customerId : null
  try {
    const customerSubs = retireCustomerId
      ? await stripe.subscriptions.list({ customer: retireCustomerId, status: 'all', limit: 50 })
      : { data: [] }
    const retirement = planRetirement(customerSubs.data, subscriptionId)

    for (const oldId of retirement.cancelNow) {
      const openInvoices = await stripe.invoices.list({ subscription: oldId, status: 'open', limit: 10 })
      for (const inv of openInvoices.data) {
        if (!inv.id) continue
        try {
          await stripe.invoices.voidInvoice(inv.id)
        } catch (voidErr) {
          // Paga entre o list e o void, ou em processamento: não trava. Se ainda estiver aberta,
          // ao menos desliga a cobrança automática dela (senão o Stripe seguiria tentando).
          console.warn(`[stripe-webhook] não consegui anular a fatura ${inv.id} da assinatura ${oldId}:`, voidErr)
          try { await stripe.invoices.update(inv.id, { auto_advance: false }) } catch (e) {
            console.error(`[stripe-webhook] também não consegui desligar a cobrança automática de ${inv.id}:`, e)
          }
        }
      }
      try {
        await stripe.subscriptions.cancel(oldId, { invoice_now: false, prorate: false })
      } catch (cancelErr) {
        // Já cancelada (reentrega/corrida): objetivo cumprido.
        if ((cancelErr as { code?: string })?.code !== 'resource_missing') throw cancelErr
      }
      console.log(`[stripe-webhook] assinatura em atraso ${oldId} cancelada: org ${orgId} comprou ${subscriptionId}`)
    }

    for (const oldId of retirement.cancelAtPeriodEnd) {
      await stripe.subscriptions.update(oldId, { cancel_at_period_end: true })
      console.warn(`[stripe-webhook] assinatura PAGA duplicada ${oldId} agendada para encerrar no fim do período: org ${orgId} comprou ${subscriptionId}`)
      await logError(supabase, {
        functionName: 'stripe-webhook',
        error: `Assinatura duplicada paga ${oldId} (org ${orgId}) agendada para encerrar ao fim do período; nova assinatura ${subscriptionId}. Sem reembolso automático: avalie reembolsar o excedente.`,
        orgId,
        severity: 'warning',
        context: { old_subscription: oldId, new_subscription: subscriptionId },
      })
    }
  } catch (err) {
    console.error('[stripe-webhook] activateSubscriptionFromCheckoutSession: falha ao aposentar assinatura duplicada:', err)
    return new Response('Stripe error', { status: 500 })
  }

  // Fase 27.6 (Ultimate Code Review, ALTO): sem amount_paid_brl, o e-mail de
  // compra sempre mostrava o preço mensal cheio (PLAN_PRICES) rotulado
  // "/mês" — quem pagou anual ou um price ID legado via checkout recebia
  // preço e período errados. session.amount_total é o valor real cobrado.
  const purchaseAmountBrl = session.amount_total != null
    ? `R$ ${(session.amount_total / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
    : undefined

  await sendTransactionalEmail('purchase', {
    org_id: orgId,
    plan,
    current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
    amount_paid_brl: purchaseAmountBrl,
  })

  return null
}

Deno.serve(async (req) => {
  const signature = req.headers.get('stripe-signature')
  if (!signature) {
    return new Response('Missing stripe-signature header', { status: 400 })
  }

  const body = await req.text()
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')

  if (!webhookSecret || !stripeKey) {
    console.error('[stripe-webhook] STRIPE_WEBHOOK_SECRET ou STRIPE_SECRET_KEY não configurados')
    return new Response('Server misconfiguration', { status: 503 })
  }

  const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })

  let event: Stripe.Event
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret)
  } catch (err) {
    console.error('[stripe-webhook] Signature verification failed:', err)
    return new Response('Webhook signature verification failed', { status: 400 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Idempotencia: dedup por event.id ─────────────────────────────────────
  // Stripe pode reentregar o mesmo evento (delivery_attempts > 1) quando nosso
  // 200 demora ou perde rede. Verifica ANTES de processar; so MARCA como
  // processado DEPOIS que o switch completar sem erro (ver insert apos o
  // switch). Assim, uma falha de DB no meio do processamento (ex.: :410/:428)
  // retorna antes do insert e o Stripe pode reentregar o evento, em vez dele
  // ficar marcado 'duplicate' para sempre sem nunca ter sido aplicado.
  // Tabela criada na migration 034.
  const eventKey = `event:${event.id}`
  {
    const { data: alreadyProcessed } = await supabase
      .from('stripe_processed_events')
      .select('event_key')
      .eq('event_key', eventKey)
      .maybeSingle()
    if (alreadyProcessed) {
      console.log(`[stripe-webhook] event ${event.id} ja processado — skip`)
      return new Response(JSON.stringify({ received: true, duplicate: true }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
  }

  switch (event.type) {

    // ── COMPRA INICIAL ou TOP-UP DE LEADS ───────────────────────────────────────
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session
      const orgId = session.metadata?.org_id

      // Valida UUID — rejeita metadata adulterado
      if (!orgId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
        console.error(`[stripe-webhook] checkout.session.completed: org_id inválido '${orgId ?? 'null'}'`)
        break
      }
      // Cross-check: customer existente no banco deve pertencer à mesma org do metadata
      {
        const customerId = session.customer as string
        if (customerId) {
          const { data: existingSub } = await supabase
            .from('subscriptions')
            .select('org_id')
            .eq('stripe_customer_id', customerId)
            .maybeSingle()
          if (existingSub && existingSub.org_id !== orgId) {
            console.error(`[stripe-webhook] SECURITY org_id mismatch: metadata=${orgId} banco=${existingSub.org_id} customer=${customerId}`)
            break
          }
        }
      }

      // Pix/boleto ficam com payment_status='unpaid' até a confirmação chegar
      // de forma assíncrona (o boleto foi só GERADO, não pago ainda). Ativar
      // plano/creditar top-up aqui sem essa checagem liberava o produto antes
      // do pagamento cair — e nunca revogava se ele nunca caísse.
      // checkout.session.async_payment_succeeded (abaixo) processa quando (e
      // se) o pagamento efetivamente for confirmado; async_payment_failed
      // trata a expiração/recusa.
      if (!isCheckoutSessionPaid(session.payment_status)) {
        console.log(`[stripe-webhook] checkout.session.completed: payment_status='${session.payment_status}' (pagamento assíncrono pendente) — org ${orgId} aguardando confirmação`)
        break
      }

      // Bifurcacao: mode='payment' = topup avulso (leads ou IA), mode='subscription' = plano.
      if (session.mode === 'payment') {
        const purpose = session.metadata?.purpose
        if (purpose === 'ai_topup') {
          const activationError = await creditAiTopup(supabase, orgId, session)
          if (activationError) return activationError
        } else if (purpose === 'whatsapp_campaign_topup') {
          const activationError = await creditWhatsappCampaignTopup(supabase, orgId, session)
          if (activationError) return activationError
        } else if (purpose === 'lead_topup') {
          const activationError = await creditLeadTopup(supabase, orgId, session)
          if (activationError) return activationError
        }
        break
      }

      // CASO PADRAO: assinatura recorrente
      if (session.mode !== 'subscription') break

      {
        const activationError = await activateSubscriptionFromCheckoutSession(supabase, stripe, session, orgId)
        if (activationError) return activationError
      }

      break
    }

    // ── PAGAMENTO ASSÍNCRONO CONFIRMADO (Pix, boleto) ───────────────────────────
    // O Checkout Session chega aqui já com payment_status='paid'. Faz a mesma
    // validação de org_id de checkout.session.completed (não reaproveita o
    // break do case anterior — cada case do switch começa do zero).
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session
      const orgId = session.metadata?.org_id
      if (!orgId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
        console.error(`[stripe-webhook] checkout.session.async_payment_succeeded: org_id inválido '${orgId ?? 'null'}'`)
        break
      }
      // Cross-check: customer existente no banco deve pertencer à mesma org do metadata
      // (mesma defesa de checkout.session.completed — cada case do switch é isolado)
      {
        const customerId = session.customer as string
        if (customerId) {
          const { data: existingSub } = await supabase
            .from('subscriptions')
            .select('org_id')
            .eq('stripe_customer_id', customerId)
            .maybeSingle()
          if (existingSub && existingSub.org_id !== orgId) {
            console.error(`[stripe-webhook] SECURITY org_id mismatch: metadata=${orgId} banco=${existingSub.org_id} customer=${customerId}`)
            break
          }
        }
      }

      if (session.mode === 'payment') {
        const purpose = session.metadata?.purpose
        if (purpose === 'ai_topup') {
          const activationError = await creditAiTopup(supabase, orgId, session)
          if (activationError) return activationError
        } else if (purpose === 'whatsapp_campaign_topup') {
          const activationError = await creditWhatsappCampaignTopup(supabase, orgId, session)
          if (activationError) return activationError
        } else if (purpose === 'lead_topup') {
          const activationError = await creditLeadTopup(supabase, orgId, session)
          if (activationError) return activationError
        }
        break
      }

      if (session.mode !== 'subscription') break

      const activationError = await activateSubscriptionFromCheckoutSession(supabase, stripe, session, orgId)
      if (activationError) return activationError
      break
    }

    // ── PAGAMENTO ASSÍNCRONO FALHOU (Pix expirou, boleto não pago) ──────────────
    // Nada a revogar — checkout.session.completed nunca ativou/creditou nada
    // pra essa session (payment_status não era 'paid'). Só loga pra
    // auditoria; o cliente já vê o cancelamento pelo próprio Stripe Checkout.
    case 'checkout.session.async_payment_failed': {
      const session = event.data.object as Stripe.Checkout.Session
      const orgId = session.metadata?.org_id ?? 'desconhecido'
      console.warn(`[stripe-webhook] checkout.session.async_payment_failed: pagamento assíncrono falhou/expirou (org ${orgId}, session ${session.id})`)
      break
    }

    // ── RENOVAÇÃO BEM-SUCEDIDA ──────────────────────────────────────────────────
    // Dispara quando qualquer fatura da subscription é paga (renovação mensal, retry após falha, etc.)
    case 'invoice.payment_succeeded': {
      const invoice = event.data.object as Stripe.Invoice
      // Ignora a fatura inicial da checkout (já tratada em checkout.session.completed)
      if (invoice.billing_reason === 'subscription_create') break

      // Payload de webhook na API clover não tem invoice.subscription (ver _shared/stripe-invoice.ts).
      const subscriptionId = invoiceSubscriptionId(invoice)
      if (!subscriptionId) break

      const sub = await stripe.subscriptions.retrieve(subscriptionId)
      const priceId = sub.items.data[0]?.price.id
      const plan = planFromPriceId(priceId)
      if (!plan) {
        console.error(`[stripe-webhook] invoice.payment_succeeded: priceId desconhecido '${priceId}' — renovacao ignorada`)
        break
      }

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', subscriptionId)
        .single()
      if (!existing) break

      // Limpa inadimplência e atualiza período
      const { error: renewalUpdateErr } = await supabase.from('subscriptions').update({
        status: 'active',
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        grace_period_end: null,
        cancel_at_period_end: sub.cancel_at_period_end,
        ...subscriptionPriceFields(sub),
      }).eq('stripe_subscription_id', subscriptionId)
      // Antes o erro deste UPDATE era ignorado: a renovação paga seguia (e-mail
      // "renovação confirmada" incluso) com status/período/carência SEM gravar, e
      // quem estava em past_due continuava bloqueado mesmo tendo pago. 500 faz o
      // Stripe reentregar (como customer.subscription.updated já faz) em vez de
      // falhar calado.
      if (renewalUpdateErr) {
        console.error('[stripe-webhook] invoice.payment_succeeded: erro ao atualizar subscriptions:', renewalUpdateErr)
        return new Response('Database error', { status: 500 })
      }

      await supabase.from('organizations').update({
        plan,
        leads_limit: PLAN_LIMITS[plan],
      }).eq('id', existing.org_id)

      // Cota mensal de campanhas de WhatsApp (migration 279) renova no
      // aniversário da assinatura — reseta o contador do ciclo e as flags
      // de notificação (80%/100%), sem tocar em extra_whatsapp_campaigns.
      // Fase 7.6 da auditoria: só no ciclo real de renovação
      // ('subscription_cycle') — sem esse filtro, a invoice de proração de
      // uma troca de plano no meio do ciclo ('subscription_update') também
      // zerava o contador, dando uma franquia extra de graça.
      if (invoice.billing_reason === 'subscription_cycle') {
        await supabase.from('organizations').update({
          whatsapp_campaign_limit: WHATSAPP_CAMPAIGN_LIMITS[plan] ?? 0,
          whatsapp_campaigns_used: 0,
          whatsapp_campaign_cycle_start: new Date().toISOString(),
          wa_quota_notified_80: false,
          wa_quota_notified_100: false,
        }).eq('id', existing.org_id)

        // Migration 590: o ciclo de cota SO renova e zera depois do pagamento identificado
        // (enquanto a assinatura esta em atraso, os contadores ficam congelados). Zera tambem
        // os leads (antes so as campanhas de WhatsApp eram zeradas aqui). Falha = 500: o Stripe
        // reentrega e a operacao e idempotente; sem isso quem pagou ficaria sem a cota nova.
        const { error: cycleResetErr } = await supabase.rpc('reset_org_cycle_after_payment', { p_org_id: existing.org_id })
        if (cycleResetErr) {
          console.error('[stripe-webhook] invoice.payment_succeeded: erro ao zerar o ciclo de cota:', cycleResetErr)
          return new Response('Database error', { status: 500 })
        }
      }

      // Email de renovacao confirmada
      const amountPaidBrl = invoice.amount_paid
        ? `R$ ${(invoice.amount_paid / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
        : undefined
      await sendTransactionalEmail('renewal', {
        org_id: existing.org_id,
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        amount_paid_brl: amountPaidBrl,
      })

      break
    }

    // ── FALHA NO PAGAMENTO → INICIA GRACE PERIOD ──────────────────────────────
    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice
      const subscriptionId = invoiceSubscriptionId(invoice)
      if (!subscriptionId) break

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, grace_period_end')
        .eq('stripe_subscription_id', subscriptionId)
        .single()
      if (!existing) break

      // BUG M6: Verificar se grace period já expirou (log warning, não bloqueia)
      if (existing.grace_period_end && new Date(existing.grace_period_end) < new Date()) {
        console.warn(`[stripe-webhook] Grace period already expired for ${existing.org_id} — consider notifying customer`)
      }

      // Só inicia o grace period se ainda não estiver contando
      const alreadyInGrace = existing.grace_period_end != null
      const newGraceEnd = alreadyInGrace ? null : gracePeriodEnd()

      await supabase.from('subscriptions').update({
        status: 'past_due',
        // grace_period_end: preserva o original se já existir (não estende a cada retry)
        ...(newGraceEnd ? { grace_period_end: newGraceEnd } : {}),
      }).eq('stripe_subscription_id', subscriptionId)

      // Avisa o cliente NA HORA da falha (antes só havia o aviso de "suspensão
      // amanhã", 24h antes do fim da carência). Condições:
      //  - só fatura de RENOVAÇÃO ('subscription_cycle'): uma cobrança de upgrade
      //    recusada também dispara este evento, e o texto ("renovação... conta será
      //    suspensa") seria falso pra quem continua ativo no plano atual;
      //  - não quando o banco pede 3D Secure: o e-mail certo é o de
      //    payment_action_required (link da fatura), e o Stripe costuma emitir os dois;
      //  - UM e-mail por fatura (dedup por invoice.id), não por grace_period_end:
      //    o Stripe repete invoice.payment_failed a cada retentativa, e um grace
      //    já preenchido por outro caminho (admin, disputa) não pode calar o aviso;
      //  - só se a carência ainda está no futuro (o e-mail pede "atualize até <data>").
      const graceEndForEmail = newGraceEnd ?? existing.grace_period_end
      if (
        invoice.billing_reason === 'subscription_cycle'
        && graceEndForEmail
        && new Date(graceEndForEmail) > new Date()
        && !(await invoiceAwaitsAuthentication(stripe, invoice))
      ) {
        // Um e-mail por TENTATIVA (regra do dono, 2026-10-04): o Stripe repete
        // invoice.payment_failed a cada retentativa, com attempt_count crescente. A chave inclui
        // o nº da tentativa pra cada uma avisar uma vez (antes era uma por fatura e as
        // retentativas ficavam mudas).
        const attempt = invoiceAttemptInfo(invoice)
        await sendBillingEmailOnce(supabase, `billing_email:payment_failed:${invoice.id}:${attempt.attemptCount}`, 'payment_failed', {
          org_id: existing.org_id,
          grace_end_date: graceEndForEmail,
          attempt_number: attempt.attemptCount,
          next_attempt_date: attempt.nextAttemptAt,
          is_last_attempt: attempt.isLastAttempt,
        })
      }

      break
    }

    // ── 3D SECURE OU AUTENTICAÇÃO ADICIONAL NECESSÁRIA ──────────────────────
    // NOME CORRETO do evento Stripe é 'invoice.payment_action_required'.
    // Antes estava 'invoice.payment_action_requires_action' (inexistente) → case morto.
    case 'invoice.payment_action_required': {
      const invoice = event.data.object as Stripe.Invoice
      const subscriptionId = invoiceSubscriptionId(invoice)
      if (!subscriptionId) break

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, grace_period_end')
        .eq('stripe_subscription_id', subscriptionId)
        .single()
      if (!existing) break

      // 3D Secure ou autenticação adicional necessária.
      // Só define grace_period_end se ainda não estiver definido — evita que o atacante
      // estenda o período de carência indefinidamente acionando 3DS repetidamente.
      const alreadyInGrace = existing.grace_period_end != null
      await supabase.from('subscriptions').update({
        status: 'past_due',
        ...(alreadyInGrace ? {} : { grace_period_end: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString() }),
      }).eq('stripe_subscription_id', subscriptionId)

      // Avisa o cliente que o banco pede autenticação (3D Secure) pra concluir a
      // cobrança, com o link da fatura hospedada do Stripe. Mesmas regras do
      // payment_failed: só fatura de renovação (o texto fala em "renovação") e UM
      // e-mail por fatura — não dependente de grace_period_end, que o outro evento
      // da mesma falha (payment_failed) pode ter preenchido um instante antes.
      if (invoice.billing_reason === 'subscription_cycle') {
        await sendBillingEmailOnce(supabase, `billing_email:payment_action_required:${invoice.id}`, 'payment_action_required', {
          org_id: existing.org_id,
          action_url: invoice.hosted_invoice_url ?? undefined,
        })
      }

      console.log(`[stripe-webhook] 3DS required for subscription ${subscriptionId}`)
      break
    }

    // ── TROCA DE PLANO (upgrade / downgrade) ────────────────────────────────────
    // Dispara quando qualquer campo da subscription muda — filtramos por mudança de price_id
    case 'customer.subscription.updated': {
      // Achado 2026-09-04 (auditoria de Billing/Stripe): usar event.data.object
      // direto confia no snapshot de QUANDO o evento foi gerado -- o Stripe não
      // garante ordem de entrega. Duas trocas de plano rápidas (B, depois C) podem
      // entregar o evento de B DEPOIS do de C, e esse handler sobrescreveria
      // organizations.plan de volta pra B mesmo já cobrando por C. Re-buscar o
      // estado ATUAL via API (mesmo padrão já usado em invoice.payment_succeeded,
      // linha ~554) fecha essa janela -- se dois eventos chegarem fora de ordem,
      // os dois leem a MESMA subscription atual e gravam o MESMO plano correto.
      const eventSub = event.data.object as Stripe.Subscription
      const sub = await stripe.subscriptions.retrieve(eventSub.id)
      const prevAttr = event.data.previous_attributes as Record<string, unknown> | undefined

      const priceId = sub.items.data[0]?.price.id
      const plan = planFromPriceId(priceId)
      if (!plan) {
        console.error(`[stripe-webhook] customer.subscription.updated: priceId desconhecido '${priceId}' — update ignorado`)
        break
      }

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break

      const updatePayload: Record<string, unknown> = {
        status: sub.status === 'active' ? 'active' : sub.status,
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        cancel_at_period_end: sub.cancel_at_period_end,
        ...subscriptionPriceFields(sub),
      }

      // Limpa grace_period_end quando plano mudou OU quando assinatura voltou a 'active'
      const prevItems = prevAttr?.items as { data?: { price?: { id?: string } }[] } | undefined
      const prevPriceId = prevItems?.data?.[0]?.price?.id
      const prevPlan = prevPriceId ? planFromPriceId(prevPriceId) : null
      const planChanged = !!prevPlan && prevPlan !== plan
      if ((prevPriceId && prevPriceId !== priceId) || sub.status === 'active') {
        updatePayload.grace_period_end = null
      }

      const { error: subUpdateErr } = await supabase.from('subscriptions').update(updatePayload)
        .eq('stripe_subscription_id', sub.id)
      if (subUpdateErr) {
        console.error(`[stripe-webhook] customer.subscription.updated: erro ao atualizar subscriptions:`, subUpdateErr)
        return new Response('Database error', { status: 500 })
      }

      // Só concede o plano/limite pago quando a assinatura está de fato ativa
      // (ou em trial). Status como past_due/unpaid/incomplete não devem manter
      // acesso pago — esses casos são tratados por invoice.payment_failed
      // (grace period) e customer.subscription.deleted (downgrade completo).
      const hasAccess = sub.status === 'active' || sub.status === 'trialing'
      if (hasAccess) {
        // whatsapp_campaigns_used NÃO é zerado aqui — troca de plano no meio do
        // ciclo só ajusta o limite (igual leads_limit); o RPC try_count_...
        // já aplica GREATEST(0, limit-used), então downgrade nunca fica negativo.
        const { error: orgUpdateErr } = await supabase.from('organizations').update({
          plan,
          leads_limit: PLAN_LIMITS[plan],
          whatsapp_campaign_limit: WHATSAPP_CAMPAIGN_LIMITS[plan] ?? 0,
        }).eq('id', existing.org_id)
        if (orgUpdateErr) {
          console.error(`[stripe-webhook] customer.subscription.updated: erro ao atualizar organizations:`, orgUpdateErr)
          return new Response('Database error', { status: 500 })
        }
      }

      // Cancelamento AGENDADO (cancel_at_period_end false → true): cobre tanto o
      // agendamento feito pelo app (reincidente) quanto o do Portal do Stripe.
      // Compara com previous_attributes (e não com o valor lido do banco, que
      // acabou de ser regravado acima) pra disparar uma única vez, na transição.
      // O e-mail de cancelamento definitivo continua saindo no subscription.deleted.
      if (prevAttr?.cancel_at_period_end === false && sub.cancel_at_period_end === true && hasAccess) {
        await sendTransactionalEmail('cancellation_scheduled', {
          org_id: existing.org_id,
          plan,
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        })
      }

      // Email de troca de plano (upgrade/downgrade) — só quando o plano mudou de fato
      if (planChanged) {
        const direction = (PLAN_RANK[plan] ?? 0) > (PLAN_RANK[prevPlan!] ?? 0) ? 'upgrade' : 'downgrade'

        // Downgrade: desativar flows excedentes para respeitar o novo limite.
        // Desativa (não deleta) — dados preservados, flow pode ser reativado ao fazer upgrade.
        if (direction === 'downgrade') {
          await disableExcessFlows(supabase, existing.org_id, plan)
          await disableExcessOfficialAutomations(supabase, existing.org_id, plan)
          await disableExcessWhatsappInstances(supabase, existing.org_id, plan)
        }

        await sendTransactionalEmail('plan_change', {
          org_id: existing.org_id,
          from_plan: prevPlan,
          to_plan: plan,
          direction,
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        })
      }

      break
    }

    // ── CANCELAMENTO ────────────────────────────────────────────────────────────
    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, plan, last_cancel_refund_amount_cents, last_cancel_refund_reason')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break

      // Captura o plano ANTES de mudar pra inicial — email precisa do nome real
      const canceledPlan = existing.plan ?? 'desconhecido'

      // Desativar flows excedentes antes de rebaixar o plano para basico (limite=1)
      await disableExcessFlows(supabase, existing.org_id, 'basico')
      await disableExcessOfficialAutomations(supabase, existing.org_id, 'basico')
      await disableExcessWhatsappInstances(supabase, existing.org_id, 'basico')

      await supabase.from('subscriptions').update({
        status: 'canceled',
        grace_period_end: null,
        cancel_at_period_end: false,
      }).eq('stripe_subscription_id', sub.id)

      // Volta para o plano mínimo ao cancelar
      await supabase.from('organizations').update({
        plan: 'basico',
        leads_limit: PLAN_LIMITS['basico'],
      }).eq('id', existing.org_id)

      // Email de cancelamento confirmado — inclui o resultado do reembolso
      // decidido em cancel-subscription (imediato) ou no momento em que o
      // ciclo agendado (reincidente) finalmente chegou ao fim.
      //
      // Uma vez POR ASSINATURA (não por evento): o `deleted` sintético da reconciliação (webhook real perdido) e o
      // `deleted` real que chega depois têm ids de evento diferentes e mandavam o e-mail duas vezes. Também não dá
      // para checar o status `canceled` — o cancel-subscription já o grava antes de o webhook chegar.
      await sendBillingEmailOnce(supabase, cancellationEmailDedupKey(sub.id), 'cancellation', {
        org_id: existing.org_id,
        plan: canceledPlan,
        refund_amount_brl: (existing.last_cancel_refund_amount_cents ?? 0) / 100,
        refund_reason: existing.last_cancel_refund_reason ?? null,
      })

      break
    }

    // ── PAUSA DE ASSINATURA ──────────────────────────────────────────────────────
    // Stripe Pause Collection — cliente pausa temporariamente via portal
    case 'customer.subscription.paused': {
      const sub = event.data.object as Stripe.Subscription

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break

      // Desativar flows excedentes antes de rebaixar o plano para inicial (limite=5)
      await disableExcessFlows(supabase, existing.org_id, 'inicial')
      await disableExcessOfficialAutomations(supabase, existing.org_id, 'inicial')
      await disableExcessWhatsappInstances(supabase, existing.org_id, 'inicial')

      const { error: pausedSubErr } = await supabase.from('subscriptions').update({
        status: 'paused',
        grace_period_end: null,
      }).eq('stripe_subscription_id', sub.id)

      // Achado 0.3 (Ultimate Code Review): antes da migration 354 largar o
      // CHECK de subscriptions.status para incluir 'paused', este UPDATE
      // sempre falhava com 23514 e o erro era descartado — o downgrade de
      // organizations abaixo rodava de qualquer forma, deixando o estado
      // inconsistente (status desatualizado, ex. 'active', com o plano já
      // rebaixado). Um erro real aqui agora aborta antes do downgrade, e a
      // Stripe reentrega o evento (500) em vez de deixar a org num estado
      // que nenhum caminho de retry corrige sozinho.
      if (pausedSubErr) {
        console.error(`[stripe-webhook] customer.subscription.paused: erro ao atualizar subscriptions:`, pausedSubErr)
        return new Response('Database error', { status: 500 })
      }

      // Downgrade para Starter enquanto pausado — sem cobrança = sem features Pro
      const { error: pausedOrgErr } = await supabase.from('organizations').update({
        plan: 'inicial',
        leads_limit: PLAN_LIMITS['inicial'],
      }).eq('id', existing.org_id)
      if (pausedOrgErr) {
        console.error(`[stripe-webhook] customer.subscription.paused: erro ao atualizar organizations:`, pausedOrgErr)
        return new Response('Database error', { status: 500 })
      }

      console.log(`[stripe-webhook] assinatura ${sub.id} pausada — org ${existing.org_id} movida para inicial`)
      break
    }

    // ── RETOMADA DE ASSINATURA ───────────────────────────────────────────────────
    case 'customer.subscription.resumed': {
      // Mesmo achado/fix do 'customer.subscription.updated' acima -- re-busca
      // o estado atual em vez de confiar no snapshot do evento.
      const eventSub = event.data.object as Stripe.Subscription
      const sub = await stripe.subscriptions.retrieve(eventSub.id)

      const priceId = sub.items.data[0]?.price.id
      const plan = planFromPriceId(priceId)
      if (!plan) break

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break

      await supabase.from('subscriptions').update({
        status: 'active',
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        grace_period_end: null,
        cancel_at_period_end: sub.cancel_at_period_end,
        ...subscriptionPriceFields(sub),
      }).eq('stripe_subscription_id', sub.id)

      await supabase.from('organizations').update({
        plan,
        leads_limit: PLAN_LIMITS[plan],
      }).eq('id', existing.org_id)

      console.log(`[stripe-webhook] assinatura ${sub.id} retomada — org ${existing.org_id} restaurada para ${plan}`)
      break
    }

    // ── REEMBOLSO ───────────────────────────────────────────────────────────────
    // Reembolso manual via painel Stripe — remove acesso imediatamente se total
    case 'charge.refunded': {
      const charge = event.data.object as Stripe.Charge

      // Avisa o cliente do reembolso feito no painel do Stripe (total OU parcial),
      // ANTES da lógica abaixo, que ignora os parciais. Só informa — não muda a
      // regra de downgrade. Best-effort: nunca derruba o webhook.
      await notifyRefundProcessed(supabase, stripe, charge)

      // Ignora reembolsos parciais (admin pode reembolsar taxa de conveniência etc.)
      if (charge.amount_refunded < charge.amount) {
        console.log(`[stripe-webhook] charge.refunded parcial ignorado: ${charge.id} (${charge.amount_refunded}/${charge.amount})`)
        break
      }

      // ── Caso 1: Fatura de assinatura reembolsada ────────────────────────────
      if (charge.invoice) {
        const invoice = await stripe.invoices.retrieve(charge.invoice as string)
        if (!invoice.subscription) break

        const { data: existing } = await supabase
          .from('subscriptions')
          .select('org_id')
          .eq('stripe_subscription_id', invoice.subscription as string)
          .single()
        if (!existing) break

        // Reembolso total da fatura = pagamento desfeito → downgrade imediato
        await disableExcessFlows(supabase, existing.org_id, 'basico')
        await disableExcessOfficialAutomations(supabase, existing.org_id, 'basico')
        await disableExcessWhatsappInstances(supabase, existing.org_id, 'basico')

        await supabase.from('subscriptions').update({
          status: 'unpaid',
          grace_period_end: null,
        }).eq('stripe_subscription_id', invoice.subscription as string)

        await supabase.from('organizations').update({
          plan: 'basico',
          leads_limit: PLAN_LIMITS['basico'],
        }).eq('id', existing.org_id)

        console.log(`[stripe-webhook] charge.refunded (subscription): org ${existing.org_id} downgraded para basico`)
        break
      }

      // ── Caso 2: Topup (leads ou IA) reembolsado ───────────────────────────
      // Localiza a checkout session original via payment_intent
      if (!charge.payment_intent) break

      const sessions = await stripe.checkout.sessions.list({
        payment_intent: charge.payment_intent as string,
        limit: 1,
      })
      const refundSession = sessions.data[0]
      if (!refundSession) break

      const refundOrgId  = refundSession.metadata?.org_id
      const refundPrice  = refundSession.metadata?.price_id ?? ''
      const refundPurpose = refundSession.metadata?.purpose

      if (!refundOrgId) break

      // Achado 2026-09-04 (auditoria de Billing/Stripe): deduct_extra_leads/
      // deduct_extra_ai_qualifications não têm idempotência própria (ao
      // contrário das RPCs de crédito, que já dedupam por stripe_session_id
      // dentro da própria função). O dedup global do webhook (event.id, no
      // topo deste arquivo) só marca "processado" DEPOIS do switch inteiro
      // completar -- uma entrega verdadeiramente concorrente do MESMO evento
      // (ex.: reenvio manual pelo painel Stripe sobrepondo um retry
      // automático) passaria pelas duas checagens antes de qualquer uma
      // commitar, deduzindo o crédito do cliente em dobro pelo mesmo
      // reembolso. Reusa a mesma tabela/padrão (INSERT + unique_violation)
      // com uma chave mais granular (por charge, não por evento).
      const refundDedupKey = `refund_topup:${charge.id}`
      const { error: refundDedupErr } = await supabase
        .from('stripe_processed_events')
        .insert({ event_key: refundDedupKey, metadata: { org_id: refundOrgId, purpose: refundPurpose } })
      if (refundDedupErr) {
        if (refundDedupErr.code === '23505') {
          console.log(`[stripe-webhook] charge.refunded: já deduzido antes (charge ${charge.id}), ignorando duplicata`)
          break
        }
        console.error(`[stripe-webhook] charge.refunded: erro ao registrar dedup de reembolso:`, refundDedupErr)
      }

      if (refundPurpose === 'ai_topup') {
        // Reembolso de qualificações IA
        const qualificationsToRemove = AI_TOPUP_PRICE_TO_QUALIFICATIONS[refundPrice] ?? null
        if (!qualificationsToRemove) break

        const { error: deductErr } = await supabase.rpc('deduct_extra_ai_qualifications', {
          p_org_id: refundOrgId,
          p_amount: qualificationsToRemove,
        })
        if (deductErr) {
          console.error(`[stripe-webhook] charge.refunded (ai_topup): deduct_extra_ai_qualifications falhou para ${refundOrgId}:`, deductErr)
        } else {
          console.log(`[stripe-webhook] charge.refunded (ai_topup): ${qualificationsToRemove} qualificações deduzidas de ${refundOrgId}`)
        }
        break
      }

      if (refundPurpose === 'whatsapp_campaign_topup') {
        // Reembolso de disparos de campanha WhatsApp
        const campaignsToRemove = WHATSAPP_CAMPAIGN_TOPUP_PRICE_TO_COUNT[refundPrice] ?? null
        if (!campaignsToRemove) break

        const { error: deductErr } = await supabase.rpc('deduct_extra_whatsapp_campaigns', {
          p_org_id: refundOrgId,
          p_amount: campaignsToRemove,
        })
        if (deductErr) {
          console.error(`[stripe-webhook] charge.refunded (whatsapp_campaign_topup): deduct_extra_whatsapp_campaigns falhou para ${refundOrgId}:`, deductErr)
        } else {
          console.log(`[stripe-webhook] charge.refunded (whatsapp_campaign_topup): ${campaignsToRemove} disparos deduzidos de ${refundOrgId}`)
        }
        break
      }

      if (refundPurpose !== 'lead_topup') break

      const leadsToRemove = leadsFromTopupPriceId(refundPrice)
      if (!leadsToRemove) break

      const { error: deductErr } = await supabase.rpc('deduct_extra_leads', {
        p_org_id: refundOrgId,
        p_amount: leadsToRemove,
      })
      if (deductErr) {
        console.error(`[stripe-webhook] charge.refunded (lead_topup): deduct_extra_leads falhou para ${refundOrgId}:`, deductErr)
      } else {
        console.log(`[stripe-webhook] charge.refunded (lead_topup): ${leadsToRemove} leads deduzidos de ${refundOrgId}`)
      }

      break
    }

    // ── CHARGEBACK / DISPUTA ─────────────────────────────────────────────────
    // Um usuário pode contestar uma cobrança diretamente no banco (chargeback).
    // Quando a disputa é criada, retiramos o acesso imediatamente para evitar
    // que o usuário use o serviço sem pagar enquanto a disputa está em aberto.
    // O Stripe envia charge.dispute.created logo após o banco iniciar a contestação.
    case 'charge.dispute.created': {
      const dispute = event.data.object as Stripe.Dispute
      const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id
      if (!chargeId) break

      try {
        // Resolve o customer via charge → invoice → subscription
        const charge = await stripe.charges.retrieve(chargeId)
        const invoiceId = charge.invoice as string | null

        if (invoiceId) {
          const invoice = await stripe.invoices.retrieve(invoiceId)
          const subscriptionId = invoice.subscription as string | null
          if (!subscriptionId) break

          const { data: existing } = await supabase
            .from('subscriptions')
            .select('org_id, plan')
            .eq('stripe_subscription_id', subscriptionId)
            .single()
          if (!existing) break

          // Suspende acesso imediatamente — disputa indica possível fraude ou
          // insatisfação grave. Admin deve revisar antes de restaurar.
          await supabase.from('subscriptions').update({
            status: 'past_due',
            grace_period_end: new Date().toISOString(), // grace já expirado = bloqueio imediato
          }).eq('stripe_subscription_id', subscriptionId)

          await supabase.from('organizations').update({
            plan: 'basico',
            leads_limit: PLAN_LIMITS['basico'],
          }).eq('id', existing.org_id)

          console.warn(`[stripe-webhook] CHARGEBACK dispute=${dispute.id} org=${existing.org_id} valor=${dispute.amount/100} — acesso suspenso`)
        } else {
          // Fase 7.5 da auditoria: disputa sobre cobrança de pagamento único
          // (top-up de leads/IA) não tem invoice — ficava 100% ignorada, sem
          // log nem revogação. create-checkout-session grava org_id/purpose/
          // price_id em payment_intent_data.metadata, e o Stripe copia essa
          // metadata pro charge — não precisa de outra chamada à API.
          // Reversão automática de crédito fica pra decisão do usuário (pode
          // já ter sido consumido); aqui garantimos que não passa em silêncio.
          const meta = charge.metadata ?? {}
          const orgIdFromMeta = meta.org_id ?? null
          const warnMsg = `[stripe-webhook] CHARGEBACK dispute=${dispute.id} charge=${chargeId} valor=${dispute.amount / 100} SEM invoice (compra única) — org=${orgIdFromMeta ?? 'desconhecida'} purpose=${meta.purpose ?? 'desconhecido'} price_id=${meta.price_id ?? '?'}. Revisar manualmente se o crédito (leads/IA) deve ser revogado.`
          console.warn(warnMsg)
          await reportToSentry(new Error('Disputa em cobrança sem invoice (top-up) — revisão manual necessária'), {
            functionName: 'stripe-webhook',
            orgId: orgIdFromMeta ?? undefined,
            extra: { event_type: event.type, dispute_id: dispute.id, charge_id: chargeId, metadata: meta, amount: dispute.amount },
          })
        }
      } catch (e) {
        await logError(supabase, { functionName: 'stripe-webhook', error: e })
        console.error('[stripe-webhook] charge.dispute.created: erro ao processar:', e)
        await reportToSentry(e, { functionName: 'stripe-webhook', extra: { event_type: event.type, dispute_id: dispute.id, charge_id: chargeId } })
      }
      break
    }

    // ── TRIAL EXPIRANDO EM 3 DIAS ────────────────────────────────────────────
    case 'customer.subscription.trial_will_end': {
      const sub = event.data.object as Stripe.Subscription
      const custId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id
      if (!custId) break
      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id, status')
        .eq('stripe_subscription_id', sub.id)
        .maybeSingle()
      if (!existing) break
      // Notifica a org que o trial termina em ~3 dias
      const trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null
      await supabase.from('notifications').insert({
        org_id: existing.org_id,
        title: 'Seu período de teste termina em breve',
        body: `Seu trial encerra em 3 dias. Assine um plano para continuar usando o DizPara sem interrupções.`,
        type: 'warning',
        link: '/billing',
        metadata: { trial_end: trialEnd },
      })
      console.log(`[stripe-webhook] trial_will_end notificação enviada para org ${existing.org_id}`)
      break
    }
  }

  // Marca como processado somente apos o switch completar sem erro. Falhas de
  // DB dentro dos cases (ver :410/:428) retornam antes de chegar aqui, entao
  // o evento nunca e marcado 'duplicate' e o Stripe pode reentrega-lo.
  {
    const { error: dedupErr } = await supabase
      .from('stripe_processed_events')
      .insert({ event_key: eventKey, metadata: { type: event.type, livemode: event.livemode } })
    if (dedupErr && dedupErr.code !== '23505') {
      console.error(`[stripe-webhook] dedup insert error apos processamento:`, dedupErr)
    }
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
