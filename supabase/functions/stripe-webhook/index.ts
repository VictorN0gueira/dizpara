import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const PLAN_LIMITS: Record<string, number> = {
  inicial: 2500,
  pro: 6000,
  business: 15000,
}

const PRICE_TO_PLAN: Record<string, string> = {
  'price_1TY6WlDEIM6JilOtABykzgoK': 'inicial',
  'price_1TY6XFDEIM6JilOtv1CQgbJy': 'pro',
  'price_1TY6XHDEIM6JilOtpAQy6e0S': 'business',
}

const GRACE_PERIOD_DAYS = 3

function planFromPriceId(priceId: string): string {
  return PRICE_TO_PLAN[priceId] ?? 'inicial'
}

function gracePeriodEnd(): string {
  const d = new Date()
  d.setDate(d.getDate() + GRACE_PERIOD_DAYS)
  return d.toISOString()
}

Deno.serve(async (req) => {
  const signature = req.headers.get('stripe-signature')
  if (!signature) {
    return new Response('Missing stripe-signature header', { status: 400 })
  }

  const body = await req.text()
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')!
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')!

  const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })

  let event: Stripe.Event
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret)
  } catch (err) {
    return new Response(`Webhook signature error: ${err}`, { status: 400 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  switch (event.type) {

    // ── COMPRA INICIAL ──────────────────────────────────────────────────────────
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session
      if (session.mode !== 'subscription') break

      const customerId = session.customer as string
      const subscriptionId = session.subscription as string
      const orgId = session.metadata?.org_id
      if (!orgId) break

      const sub = await stripe.subscriptions.retrieve(subscriptionId)
      const priceId = sub.items.data[0]?.price.id
      const plan = planFromPriceId(priceId)

      await supabase.from('subscriptions').upsert({
        org_id: orgId,
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
        status: 'active',
        plan,
        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        grace_period_end: null,
        cancel_at_period_end: sub.cancel_at_period_end,
      }, { onConflict: 'org_id' })

      await supabase.from('organizations').update({
        plan,
        leads_limit: PLAN_LIMITS[plan],
      }).eq('id', orgId)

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

      // Só inicia o grace period se ainda não estiver contando
      const alreadyInGrace = existing.grace_period_end != null

      await supabase.from('subscriptions').update({
        status: 'past_due',
        // grace_period_end: preserva o original se já existir (não estende a cada retry)
        ...(alreadyInGrace ? {} : { grace_period_end: gracePeriodEnd() }),
      }).eq('stripe_subscription_id', subscriptionId)

      break
    }

    // ── TROCA DE PLANO (upgrade / downgrade) ────────────────────────────────────
    // Dispara quando qualquer campo da subscription muda — filtramos por mudança de price_id
    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription
      const prevAttr = event.data.previous_attributes as Record<string, unknown> | undefined

      const priceId = sub.items.data[0]?.price.id
      const plan = planFromPriceId(priceId)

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

      // Se o plano mudou (troca de plano), limpa qualquer inadimplência anterior
      const prevItems = prevAttr?.items as { data?: { price?: { id?: string } }[] } | undefined
      const prevPriceId = prevItems?.data?.[0]?.price?.id
      if (prevPriceId && prevPriceId !== priceId) {
        updatePayload.grace_period_end = null
      }

      await supabase.from('subscriptions').update(updatePayload)
        .eq('stripe_subscription_id', sub.id)

      await supabase.from('organizations').update({
        plan,
        leads_limit: PLAN_LIMITS[plan],
      }).eq('id', existing.org_id)

      break
    }

    // ── CANCELAMENTO ────────────────────────────────────────────────────────────
    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription

      const { data: existing } = await supabase
        .from('subscriptions')
        .select('org_id')
        .eq('stripe_subscription_id', sub.id)
        .single()
      if (!existing) break

      await supabase.from('subscriptions').update({
        status: 'canceled',
        grace_period_end: null,
        cancel_at_period_end: false,
      }).eq('stripe_subscription_id', sub.id)

      // Volta para o plano mínimo ao cancelar
      await supabase.from('organizations').update({
        plan: 'inicial',
        leads_limit: PLAN_LIMITS['inicial'],
      }).eq('id', existing.org_id)

      break
    }
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
