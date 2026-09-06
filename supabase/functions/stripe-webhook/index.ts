import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logError } from '../_shared/log-error.ts'
import { PLAN_LIMITS, WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows } from '../_shared/plan-limits.ts'
import { isActivatableSubscriptionStatus, isCheckoutSessionPaid } from '../_shared/stripe-payment-gates.ts'

// Tipo concreto do client criado abaixo (createClient(url, key), sem schema
// genérico). `ReturnType<typeof createClient>` parece equivalente mas NÃO é:
// createClient tem overloads genéricas e o TS resolve ReturnType usando a
// última assinatura (a mais genérica), que degrada .from()/.rpc() pra
// "never" quando o client passa por um parâmetro de função — cada chamada
// dentro da função vira erro de tipo (confirmado via deno check). Usar o
// tipo concreto evita a degradação.
type DbClient = SupabaseClient<any, 'public', 'public', any, any>

const PRICE_TO_PLAN: Record<string, string> = {
  // Básico 2026 v6 (R$87 mensal / R$936 anual)
  'price_1UCkVBDEIM6JilOthtlaQWvW': 'basico',  // Básico mensal R$87
  'price_1UCkVCDEIM6JilOtXkEUJ60m': 'basico',  // Básico anual R$936
  // Starter 2026 v6 (R$187 mensal / R$2016 anual)
  'price_1UCkVDDEIM6JilOt2RaOn8EN': 'inicial', // Starter mensal R$187
  'price_1UCkVDDEIM6JilOtzPUtTmNr': 'inicial', // Starter anual R$2016
  // Pro 2026 v4 (R$547 mensal / R$5904 anual)
  'price_1UCkVEDEIM6JilOtBYJqWgcM': 'pro',     // Pro mensal R$547
  'price_1UCkVFDEIM6JilOtAq5VhKmL': 'pro',     // Pro anual R$5904
  // Básico 2026 v5 (R$67 mensal / R$724 anual) — retrocompat assinantes existentes
  'price_1Tl9ZqDEIM6JilOtIjoS0x3j': 'basico',  // Básico mensal R$67
  'price_1Tl9ZrDEIM6JilOtrlWNIOUr': 'basico',  // Básico anual R$724
  // Starter 2026 v5 (R$147 mensal / R$1588 anual) — retrocompat assinantes existentes
  'price_1Tl9ZrDEIM6JilOtK8jbYxBG': 'inicial', // Starter mensal R$147
  'price_1Tl9ZsDEIM6JilOtprB7mASo': 'inicial', // Starter anual R$1588
  // Básico 2026 v4 (R$55 mensal / R$594 anual) — retrocompat assinantes existentes
  'price_1TfMqGDEIM6JilOtU2yyXUSH': 'basico',  // Básico mensal R$55
  'price_1TfMqHDEIM6JilOtr4uXlrSm': 'basico',  // Básico anual R$594
  // Starter 2026 v4 (R$125 mensal / R$1350 anual) — retrocompat assinantes existentes
  'price_1TfMqIDEIM6JilOtCLlJY8z2': 'inicial', // Starter mensal R$125
  'price_1TfMqIDEIM6JilOtZ2paDik8': 'inicial', // Starter anual R$1350
  // Básico 2026 v3 (R$52 mensal / R$562 anual) — retrocompat assinantes existentes
  'price_1TcGEuDEIM6JilOtaha8WM2h': 'basico',  // Básico mensal R$52
  'price_1TcGEuDEIM6JilOtEPWeqHdf': 'basico',  // Básico anual R$562
  // Starter 2026 v3 (R$120 mensal / R$1296 anual) — retrocompat assinantes existentes
  'price_1TcFXuDEIM6JilOtl6mUUtJx': 'inicial', // Starter mensal R$120
  'price_1TcFbuDEIM6JilOt1wbpjZvm': 'inicial', // Starter anual R$1296
  // Pro 2026 v3 (R$347 mensal / R$3748 anual) — retrocompat assinantes existentes
  'price_1TcFaDDEIM6JilOtGkTue6md': 'pro',     // Pro mensal R$347
  'price_1TcFbvDEIM6JilOt9xDHS7mP': 'pro',     // Pro anual R$3748
  // Prices 2026 v2 (R$87 mensal / R$780 anual — retrocompat)
  'price_1TZDtsDEIM6JilOt59WiBkxB': 'inicial',
  'price_1TZDuODEIM6JilOtpGL4MZcE': 'inicial',
  'price_1TZDuEDEIM6JilOtpOyxhWPC': 'pro',
  'price_1TZDudDEIM6JilOt5yz2WmZ4': 'pro',
  // Prices 2026 v1 — retrocompat
  'price_1TYxlhDEIM6JilOt94SFUW8A': 'inicial',
  'price_1TYxlhDEIM6JilOt9nVgXq5H': 'pro',
  // Prices antigos arquivados — retrocompat
  'price_1TY6WlDEIM6JilOtABykzgoK': 'inicial',
  'price_1TY6XFDEIM6JilOtv1CQgbJy': 'pro',
  'price_1TY6XHDEIM6JilOtpAQy6e0S': 'business',
}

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

// Dispara email transacional. Roda em background — webhook responde
// 200 pro Stripe mesmo se o email falhar (Stripe nao deve retry por
// falha de email).
async function sendTransactionalEmail(
  type: 'purchase' | 'renewal' | 'cancellation' | 'topup_purchase' | 'ai_topup_purchase' | 'whatsapp_campaign_topup_purchase' | 'ai_quota_exhausted' | 'plan_change',
  payload: Record<string, unknown>,
): Promise<void> {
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
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      console.error(`[stripe-webhook] email ${type} falhou: HTTP ${res.status} ${txt}`)
    }
  } catch (e) {
    console.error(`[stripe-webhook] email ${type} erro:`, e)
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
    console.error('[stripe-webhook] add_extra_ai_qualifications falhou:', rpcErr)
    await reportToSentry(rpcErr, { functionName: 'stripe-webhook', orgId, extra: { price_id: priceId, qualifications: qualificationsToAdd } })
    return null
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
    console.error('[stripe-webhook] add_extra_whatsapp_campaigns falhou:', rpcErr)
    await reportToSentry(rpcErr, { functionName: 'stripe-webhook', orgId, extra: { price_id: priceId, campaigns: campaignsToAdd } })
    return null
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
    console.error('[stripe-webhook] add_extra_leads falhou:', rpcErr)
    await reportToSentry(rpcErr, { functionName: 'stripe-webhook', orgId, extra: { price_id: priceId, leads: leadsToAdd } })
    return null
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

  const { error: subErr } = await supabase.from('subscriptions').upsert({
    org_id: orgId,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId,
    status: sub.status,
    plan,
    current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
    grace_period_end: null,
    cancel_at_period_end: sub.cancel_at_period_end,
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

      const subscriptionId = invoice.subscription as string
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
      await supabase.from('subscriptions').update({
        status: 'active',
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        grace_period_end: null,
        cancel_at_period_end: sub.cancel_at_period_end,
      }).eq('stripe_subscription_id', subscriptionId)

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
      const subscriptionId = invoice.subscription as string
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

      await supabase.from('subscriptions').update({
        status: 'past_due',
        // grace_period_end: preserva o original se já existir (não estende a cada retry)
        ...(alreadyInGrace ? {} : { grace_period_end: gracePeriodEnd() }),
      }).eq('stripe_subscription_id', subscriptionId)

      break
    }

    // ── 3D SECURE OU AUTENTICAÇÃO ADICIONAL NECESSÁRIA ──────────────────────
    // NOME CORRETO do evento Stripe é 'invoice.payment_action_required'.
    // Antes estava 'invoice.payment_action_requires_action' (inexistente) → case morto.
    case 'invoice.payment_action_required': {
      const invoice = event.data.object as Stripe.Invoice
      const subscriptionId = invoice.subscription as string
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

      // Email de troca de plano (upgrade/downgrade) — só quando o plano mudou de fato
      if (planChanged) {
        const direction = (PLAN_RANK[plan] ?? 0) > (PLAN_RANK[prevPlan!] ?? 0) ? 'upgrade' : 'downgrade'

        // Downgrade: desativar flows excedentes para respeitar o novo limite.
        // Desativa (não deleta) — dados preservados, flow pode ser reativado ao fazer upgrade.
        if (direction === 'downgrade') {
          await disableExcessFlows(supabase, existing.org_id, plan)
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
      await sendTransactionalEmail('cancellation', {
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
