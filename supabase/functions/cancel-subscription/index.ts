import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'

// Deve permanecer em sync com migration 134 / plan_leads_limit() SQL.
const PLAN_LIMITS: Record<string, number> = {
  basico:   200,
  inicial:  450,
  pro:      1300,
  business: 15000,
}

// Janela mínima sem reembolso, contada do início do ciclo atual (migration
// 280). Cancela normalmente, só não reembolsa — cobre o golpe de "assinar,
// drenar tudo em 1 dia, cancelar" mesmo se a fórmula de uso tiver algum
// edge case (camada de segurança bruta, independente de leitura de cota).
const MIN_WINDOW_DAYS = 2

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Valida o JWT do usuário e busca o org_id
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem gerenciar a assinatura' }, 403)
  }

  // Ação: 'cancel' (padrão, corpo vazio como sempre foi) ou 'reactivate'
  // (desfaz um cancelamento agendado pro fim do ciclo).
  let requestedAction: 'cancel' | 'reactivate' = 'cancel'
  try {
    const body = await req.json()
    if (body?.action === 'reactivate') requestedAction = 'reactivate'
  } catch {
    // corpo vazio — mantém 'cancel', comportamento padrão de sempre
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, stripe_customer_id, status, current_period_end, cancel_at_period_end')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_subscription_id) {
    return json({ error: 'Nenhuma assinatura ativa encontrada' }, 400)
  }

  // ── Ação: reativar cancelamento agendado ─────────────────────────────────
  if (requestedAction === 'reactivate') {
    if (!subscription.cancel_at_period_end) {
      return json({ error: 'Não há cancelamento agendado pra desfazer' }, 400)
    }
    if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
        subscription.stripe_subscription_id.startsWith('admin_grant_')) {
      return json({ error: 'Assinaturas concedidas pelo suporte não têm cancelamento agendado' }, 400)
    }
    try {
      const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: false })
    } catch (err) {
      console.error('[cancel-subscription] erro ao reativar:', err)
      return json({ error: 'Erro ao reativar assinatura. Tente novamente.' }, 500)
    }
    await supabase.from('subscriptions')
      .update({ cancel_at_period_end: false })
      .eq('org_id', profile.org_id)
    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_reactivated',
      p_entity_name: 'Assinatura',
      p_metadata:    {},
    })
    return json({ reactivated: true })
  }

  // ── Ação: cancelar (padrão) ───────────────────────────────────────────────

  // Já agendado pra cancelar no fim do ciclo (reincidente que clicou de novo
  // em "cancelar") — responde com o estado atual sem chamar o Stripe outra vez.
  if (subscription.cancel_at_period_end) {
    return json({
      canceled: false,
      scheduled: true,
      cancel_at: subscription.current_period_end,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: subscription.current_period_end
        ? Math.max(0, Math.ceil((new Date(subscription.current_period_end).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : 0,
      reason: 'reincident',
    })
  }

  if (subscription.status === 'canceled' || subscription.status === 'canceling') {
    return json({ error: 'Assinatura já cancelada ou cancelamento em andamento' }, 400)
  }

  // Admin trials/grants usam sentinelas 'admin_trial_*'/'admin_grant_*' —
  // não existem no Stripe. Não há reembolso; apenas atualiza o banco.
  if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
      subscription.stripe_subscription_id.startsWith('admin_grant_')) {
    await supabase.from('subscriptions').update({
      status: 'canceled',
      grace_period_end: null,
      cancel_at_period_end: false,
    }).eq('org_id', profile.org_id)

    await supabase.from('organizations').update({
      plan: 'basico',
      leads_limit: PLAN_LIMITS['basico'],
    }).eq('id', profile.org_id)

    return json({
      canceled: true,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: 0,
      reason: null,
    })
  }

  // Salva o status original para restaurar em caso de erro (evita reverter para
  // 'active' quando o status original era 'past_due', 'unpaid', etc.)
  const originalStatus = subscription.status

  // Marcar como "canceling" atomicamente antes de chamar o Stripe.
  // Previne que duas requisições simultâneas emitam dois reembolsos E que a
  // checagem de reincidência (abaixo) corra 2x em paralelo pra mesma org antes
  // de qualquer uma escrever em subscription_refunds — o lock cobre as duas.
  // canceling_since permite roubar locks expirados (crash após adquirir o lock).
  const lockNow = new Date().toISOString()
  const { count: freshLockCount } = await supabase
    .from('subscriptions')
    .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
    .eq('org_id', profile.org_id)
    .not('status', 'in', '("canceled","canceling")')
    .select('*', { count: 'exact', head: true })

  if (!freshLockCount || freshLockCount === 0) {
    // Tenta roubar lock expirado (> 10 min — indica crash anterior que nunca liberou)
    const staleThreshold = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const { count: staleLockCount } = await supabase
      .from('subscriptions')
      .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
      .lt('canceling_since', staleThreshold)
      .select('*', { count: 'exact', head: true })

    if (!staleLockCount || staleLockCount === 0) {
      return json({ error: 'Cancelamento já está em andamento. Aguarde.' }, 409)
    }
  }

  // Busca a subscription no Stripe para obter o período, último pagamento e o
  // método de pagamento (pra fingerprint do cartão — regra de reincidência).
  // CRÍTICO: Qualquer falha aqui reverteria o lock 'canceling' sem este
  // try-catch, deixando a org permanentemente bloqueada.
  let stripeSub: Stripe.Subscription & {
    latest_invoice?: (Stripe.Invoice & {
      payment_intent: (Stripe.PaymentIntent & { payment_method: Stripe.PaymentMethod | null }) | null
    }) | null
  }
  let stripe: Stripe
  try {
    stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
    stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id, {
      expand: ['latest_invoice.payment_intent.payment_method'],
    }) as typeof stripeSub
  } catch (retrieveErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao buscar subscription no Stripe — lock revertido:', retrieveErr)
    return json({ error: 'Erro ao acessar dados de pagamento. Tente novamente.' }, 500)
  }

  const periodStart = stripeSub.current_period_start * 1000
  const periodEnd = stripeSub.current_period_end * 1000
  const now = Date.now()

  const totalMs = periodEnd - periodStart
  const remainingMs = Math.max(0, periodEnd - now)
  const timeFraction = totalMs > 0 ? remainingMs / totalMs : 0

  const latestInvoice = stripeSub.latest_invoice
  const amountPaid = latestInvoice?.amount_paid ?? 0
  const paymentIntentId = latestInvoice?.payment_intent?.id ?? null
  const paymentMethod = latestInvoice?.payment_intent?.payment_method ?? null
  const cardFingerprint = paymentMethod?.type === 'card' ? (paymentMethod.card?.fingerprint ?? null) : null

  // ── Regra 1: reincidência (vitalícia, por org OU por cartão) ─────────────
  const { count: orgRefundCount } = await supabase
    .from('subscription_refunds')
    .select('*', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)

  let cardRefundCount = 0
  if (cardFingerprint) {
    const { count } = await supabase
      .from('subscription_refunds')
      .select('*', { count: 'exact', head: true })
      .eq('card_fingerprint', cardFingerprint)
    cardRefundCount = count ?? 0
  }
  const priorRefundCount = Math.max(orgRefundCount ?? 0, cardRefundCount)

  const { data: orgRow } = await supabase
    .from('organizations')
    .select('refund_exceptions_granted, leads_used, leads_limit, whatsapp_campaigns_used, whatsapp_campaign_limit')
    .eq('id', profile.org_id)
    .single()

  const allowedFreeRefunds = 1 + (orgRow?.refund_exceptions_granted ?? 0)
  const isReincident = priorRefundCount >= allowedFreeRefunds

  if (isReincident) {
    try {
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: true })
    } catch (updateErr) {
      await supabase.from('subscriptions')
        .update({ status: originalStatus })
        .eq('org_id', profile.org_id)
        .eq('status', 'canceling')
      console.error('[cancel-subscription] erro ao agendar cancelamento (reincidente) — lock revertido:', updateErr)
      return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
    }

    await supabase.from('subscriptions').update({
      status: originalStatus,
      cancel_at_period_end: true,
      last_cancel_refund_amount_cents: 0,
      last_cancel_refund_reason: 'reincident',
    }).eq('org_id', profile.org_id)

    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_cancel_requested',
      p_entity_name: 'Assinatura',
      p_metadata:    { reason: 'reincident', refund_amount_cents: 0, prior_refund_count: priorRefundCount },
    })

    return json({
      canceled: false,
      scheduled: true,
      cancel_at: new Date(periodEnd).toISOString(),
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
      reason: 'reincident',
    })
  }

  // ── Regra 2: janela mínima de 2 dias ──────────────────────────────────────
  const daysSinceCycleStart = (now - periodStart) / (1000 * 60 * 60 * 24)
  const withinMinWindow = daysSinceCycleStart < MIN_WINDOW_DAYS

  // ── Regra 3: fórmula tempo × uso — o que for mais restritivo (só fora da janela) ──
  let finalFraction = 0
  if (!withinMinWindow) {
    const leadsLimit = orgRow?.leads_limit ?? 0
    const leadsUsed = orgRow?.leads_used ?? 0
    const waLimit = orgRow?.whatsapp_campaign_limit ?? 0
    const waUsed = orgRow?.whatsapp_campaigns_used ?? 0
    const leadsFraction = leadsLimit > 0 ? leadsUsed / leadsLimit : 0
    const waFraction = waLimit > 0 ? waUsed / waLimit : 0
    const usageFraction = Math.max(leadsFraction, waFraction)
    const quotaAvailFraction = Math.max(0, 1 - usageFraction)
    finalFraction = Math.min(timeFraction, quotaAvailFraction)
  }

  const refundAmountCents = Math.round(amountPaid * finalFraction)

  // ── Passo 1: cancela no Stripe (operação crítica, reversível se falhar) ──────
  try {
    await stripe.subscriptions.cancel(subscription.stripe_subscription_id)
  } catch (cancelErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao cancelar no Stripe — lock revertido:', cancelErr)
    return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
  }

  // ── Passo 2: emite reembolso (best-effort — não reverte o cancel) ──────────
  let refundId: string | null = null
  if (refundAmountCents > 0 && paymentIntentId) {
    try {
      const existingRefunds = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 1 })
      if (existingRefunds.data.length > 0) {
        refundId = existingRefunds.data[0].id
      } else {
        const refund = await stripe.refunds.create(
          { payment_intent: paymentIntentId, amount: refundAmountCents, reason: 'requested_by_customer' },
          { idempotencyKey: `refund-${paymentIntentId}-${stripeSub.current_period_start}` },
        )
        refundId = refund.id
      }
    } catch (refundErr) {
      console.error('[cancel-subscription] reembolso falhou após cancelamento confirmado:', refundErr)
    }
  } else if (refundAmountCents > 0 && !paymentIntentId) {
    console.warn('[cancel-subscription] reembolso calculado mas paymentIntentId ausente', {
      org_id: profile.org_id,
      refundAmountCents,
      stripe_subscription_id: subscription.stripe_subscription_id,
    })
  }

  const processedRefundCents = refundId ? refundAmountCents : 0
  const finalReason: 'minimum_window' | 'no_refund_due' | null =
    withinMinWindow ? 'minimum_window' : (processedRefundCents === 0 ? 'no_refund_due' : null)

  if (processedRefundCents > 0 && refundId) {
    await supabase.from('subscription_refunds').insert({
      org_id: profile.org_id,
      stripe_customer_id: subscription.stripe_customer_id,
      card_fingerprint: cardFingerprint,
      refund_amount_cents: processedRefundCents,
      stripe_refund_id: refundId,
    })
  }

  // O webhook customer.subscription.deleted vai atualizar o banco automaticamente,
  // mas atualizamos o status aqui também para resposta imediata no frontend
  await supabase.from('subscriptions').update({
    status: 'canceled',
    grace_period_end: null,
    cancel_at_period_end: false,
    last_cancel_refund_amount_cents: processedRefundCents,
    last_cancel_refund_reason: finalReason,
  }).eq('org_id', profile.org_id)

  await supabase.from('organizations').update({
    plan: 'basico',
    leads_limit: PLAN_LIMITS['basico'],
  }).eq('id', profile.org_id)

  await supabase.rpc('log_org_event', {
    p_org_id:      profile.org_id,
    p_actor_id:    user.id,
    p_event_type:  'subscription_cancel_requested',
    p_entity_name: 'Assinatura',
    p_metadata:    { reason: finalReason, refund_amount_cents: processedRefundCents, prior_refund_count: priorRefundCount },
  })

  return json({
    canceled: true,
    refund_amount_cents: processedRefundCents,
    refund_amount_brl: processedRefundCents / 100,
    refund_id: refundId,
    days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
    reason: finalReason,
  })
})
