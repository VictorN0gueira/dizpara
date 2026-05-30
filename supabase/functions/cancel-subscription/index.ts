import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, content-type',
      },
    })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Valida o JWT do usuário e busca o org_id
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401 })
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), { status: 404 })
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, stripe_customer_id, status, current_period_end')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_subscription_id) {
    return new Response(JSON.stringify({ error: 'Nenhuma assinatura ativa encontrada' }), { status: 400 })
  }

  if (subscription.status === 'canceled' || subscription.status === 'canceling') {
    return new Response(JSON.stringify({ error: 'Assinatura já cancelada ou cancelamento em andamento' }), { status: 400 })
  }

  // Admin trials usam sentinela 'admin_trial_*' — não existem no Stripe.
  // Não há reembolso; apenas atualiza o banco para cancelar o acesso.
  if (subscription.stripe_subscription_id.startsWith('admin_trial_')) {
    await supabase.from('subscriptions').update({
      status: 'canceled',
      grace_period_end: null,
      cancel_at_period_end: false,
    }).eq('org_id', profile.org_id)

    await supabase.from('organizations').update({
      plan: 'inicial',
      leads_limit: 1500,
    }).eq('id', profile.org_id)

    return new Response(JSON.stringify({
      canceled: true,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: 0,
    }), {
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    })
  }

  // Marcar como "canceling" atomicamente antes de chamar o Stripe
  // Previne que duas requisições simultâneas emitam dois reembolsos
  const { count: lockCount } = await supabase
    .from('subscriptions')
    .update({ status: 'canceling' } as Record<string, unknown>)
    .eq('org_id', profile.org_id)
    .not('status', 'in', '("canceled","canceling")')
    .select('*', { count: 'exact', head: true })

  if (!lockCount || lockCount === 0) {
    return new Response(JSON.stringify({ error: 'Cancelamento já está em andamento. Aguarde.' }), { status: 409 })
  }

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })

  // Busca a subscription no Stripe para obter o período e último pagamento.
  // CRÍTICO: Qualquer falha aqui (outage, timeout) reverteria o lock 'canceling'
  // sem este try-catch, deixando a org permanentemente bloqueada.
  let stripeSub: Stripe.Subscription & { latest_invoice?: (Stripe.Invoice & { payment_intent: Stripe.PaymentIntent | null }) | null }
  try {
    stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id, {
      expand: ['latest_invoice.payment_intent'],
    }) as typeof stripeSub
  } catch (retrieveErr) {
    // Revert lock — subscription ainda está ativa no Stripe
    await supabase.from('subscriptions')
      .update({ status: 'active' })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao buscar subscription no Stripe — lock revertido:', retrieveErr)
    return new Response(JSON.stringify({ error: 'Erro ao acessar dados de pagamento. Tente novamente.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    })
  }

  const periodStart = stripeSub.current_period_start * 1000
  const periodEnd = stripeSub.current_period_end * 1000
  const now = Date.now()

  const totalMs = periodEnd - periodStart
  const usedMs = Math.max(0, now - periodStart)
  const remainingMs = Math.max(0, periodEnd - now)
  const proportion = totalMs > 0 ? remainingMs / totalMs : 0

  // Valor pago na última fatura
  const latestInvoice = stripeSub.latest_invoice

  const amountPaid = latestInvoice?.amount_paid ?? 0
  const paymentIntentId = latestInvoice?.payment_intent?.id ?? null

  // Calcula reembolso proporcional (em centavos)
  const refundAmountCents = Math.round(amountPaid * proportion)

  let refundId: string | null = null

  // ── Passo 1: cancela no Stripe (operação crítica, reversível se falhar) ──────
  try {
    await stripe.subscriptions.cancel(subscription.stripe_subscription_id)
  } catch (cancelErr) {
    // Cancelamento falhou — subscription ainda ativa no Stripe, podemos reverter.
    await supabase.from('subscriptions')
      .update({ status: 'active' })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao cancelar no Stripe — lock revertido:', cancelErr)
    return new Response(JSON.stringify({ error: 'Erro ao processar cancelamento. Tente novamente.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    })
  }

  // ── Passo 2: emite reembolso proporcional (best-effort — não reverte o cancel) ──
  // IMPORTANTE: Se o reembolso falhar aqui, a subscription JÁ está cancelada no Stripe.
  // NÃO revertemos o status para 'active' (o Stripe enviará customer.subscription.deleted
  // que reconcilia o banco). O reembolso pode ser tentado novamente pelo admin via
  // painel Stripe. Logamos o erro para visibilidade operacional.
  if (refundAmountCents > 0 && paymentIntentId) {
    try {
      const existingRefunds = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 1 })
      if (existingRefunds.data.length > 0) {
        refundId = existingRefunds.data[0].id
      } else {
        const refund = await stripe.refunds.create(
          { payment_intent: paymentIntentId, amount: refundAmountCents, reason: 'requested_by_customer' },
          { idempotencyKey: `refund-${subscription.stripe_subscription_id}` },
        )
        refundId = refund.id
      }
    } catch (refundErr) {
      // Reembolso falhou mas cancelamento foi confirmado — não revertemos.
      // Admin deve emitir o reembolso manualmente no painel Stripe.
      console.error('[cancel-subscription] reembolso falhou após cancelamento confirmado:', refundErr)
      // Continua para atualizar o banco e retornar sucesso (sem reembolso)
    }
  }

  // O webhook customer.subscription.deleted vai atualizar o banco automaticamente,
  // mas atualizamos o status aqui também para resposta imediata no frontend
  await supabase.from('subscriptions').update({
    status: 'canceled',
    grace_period_end: null,
    cancel_at_period_end: false,
  }).eq('org_id', profile.org_id)

  // leads_limit: 1500 (plano inicial — igual ao PLAN_LIMITS no stripe-webhook)
  await supabase.from('organizations').update({
    plan: 'inicial',
    leads_limit: 1500,
  }).eq('id', profile.org_id)

  return new Response(JSON.stringify({
    canceled: true,
    refund_amount_cents: refundAmountCents,
    refund_amount_brl: refundAmountCents / 100,
    refund_id: refundId,
    days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
  }), {
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  })
})
