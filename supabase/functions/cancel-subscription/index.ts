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
    return json({ error: 'Apenas administradores podem cancelar a assinatura' }, 403)
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, stripe_customer_id, status, current_period_end')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_subscription_id) {
    return json({ error: 'Nenhuma assinatura ativa encontrada' }, 400)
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
    })
  }

  // Salva o status original para restaurar em caso de erro (evita reverter para
  // 'active' quando o status original era 'past_due', 'unpaid', etc.)
  const originalStatus = subscription.status

  // Marcar como "canceling" atomicamente antes de chamar o Stripe.
  // Previne que duas requisições simultâneas emitam dois reembolsos.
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

  // Busca a subscription no Stripe para obter o período e último pagamento.
  // CRÍTICO: Qualquer falha aqui (secret ausente, outage, timeout) reverteria o
  // lock 'canceling' sem este try-catch, deixando a org permanentemente bloqueada.
  // A construção do cliente Stripe entra no mesmo try — um throw síncrono do SDK
  // (ex.: secret ausente/inválida) não deve escapar sem reverter o lock.
  let stripeSub: Stripe.Subscription & { latest_invoice?: (Stripe.Invoice & { payment_intent: Stripe.PaymentIntent | null }) | null }
  let stripe: Stripe
  try {
    stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
    stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id, {
      expand: ['latest_invoice.payment_intent'],
    }) as typeof stripeSub
  } catch (retrieveErr) {
    // Revert lock — restaura status original (não necessariamente 'active')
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
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    console.error('[cancel-subscription] erro ao cancelar no Stripe — lock revertido:', cancelErr)
    return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
  }

  // ── Passo 2: emite reembolso proporcional (best-effort — não reverte o cancel) ──
  // IMPORTANTE: Se o reembolso falhar aqui, a subscription JÁ está cancelada no Stripe.
  // NÃO revertemos o status para originalStatus (o Stripe enviará customer.subscription.deleted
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
          { idempotencyKey: `refund-${paymentIntentId}-${stripeSub.current_period_start}` },
        )
        refundId = refund.id
      }
    } catch (refundErr) {
      // Reembolso falhou mas cancelamento foi confirmado — não revertemos.
      // Admin deve emitir o reembolso manualmente no painel Stripe.
      console.error('[cancel-subscription] reembolso falhou após cancelamento confirmado:', refundErr)
      // Continua para atualizar o banco e retornar sucesso (sem reembolso)
    }
  } else if (refundAmountCents > 0 && !paymentIntentId) {
    // Fatura sem payment_intent (open, pagamento externo, trial recente) — reembolso não processado.
    // Nunca retornar amount > 0 ao frontend quando o reembolso não foi emitido.
    console.warn('[cancel-subscription] reembolso calculado mas paymentIntentId ausente', {
      org_id: profile.org_id,
      refundAmountCents,
      stripe_subscription_id: subscription.stripe_subscription_id,
    })
  }

  // O webhook customer.subscription.deleted vai atualizar o banco automaticamente,
  // mas atualizamos o status aqui também para resposta imediata no frontend
  await supabase.from('subscriptions').update({
    status: 'canceled',
    grace_period_end: null,
    cancel_at_period_end: false,
  }).eq('org_id', profile.org_id)

  await supabase.from('organizations').update({
    plan: 'basico',
    leads_limit: PLAN_LIMITS['basico'],
  }).eq('id', profile.org_id)

  const processedRefundCents = refundId ? refundAmountCents : 0
  return json({
    canceled: true,
    refund_amount_cents: processedRefundCents,
    refund_amount_brl: processedRefundCents / 100,
    refund_id: refundId,
    days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
  })
})
