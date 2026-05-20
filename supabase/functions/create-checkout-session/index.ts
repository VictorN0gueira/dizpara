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

  const { priceId, mode: requestedMode } = await req.json()
  if (!priceId) {
    return new Response(JSON.stringify({ error: 'priceId obrigatório' }), { status: 400 })
  }
  // mode: 'subscription' (default) ou 'payment' (one-time topup).
  // Valida estritamente pra evitar valores arbitrários do cliente.
  const mode: 'subscription' | 'payment' =
    requestedMode === 'payment' ? 'payment' : 'subscription'

  // successUrl e cancelUrl NÃO são aceitos do cliente — URLs de retorno são definidas pelo servidor
  // para prevenir Open Redirect via parâmetros controlados pelo atacante

  // Valida JWT e busca org_id
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), { status: 404 })
  }

  // Busca ou cria customer_id no Stripe
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('org_id', profile.org_id)
    .single()

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })

  let customerId = subscription?.stripe_customer_id ?? undefined

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      metadata: { org_id: profile.org_id, user_id: user.id },
    })
    customerId = customer.id

    await supabase.from('subscriptions').upsert({
      org_id: profile.org_id,
      stripe_customer_id: customerId,
    }, { onConflict: 'org_id' })
  }

  const appUrl = Deno.env.get('APP_URL') ?? 'http://localhost:5175'

  // Pra topup (mode=payment), nao usamos subscription_data e setamos
  // metadata.purpose='lead_topup' pro stripe-webhook saber que precisa
  // creditar leads em vez de ativar plano. O priceId vai ser mapeado
  // pra quantidade de leads no webhook via TOPUP_PRICE_TO_LEADS.
  const stripeSession = mode === 'payment'
    ? await stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'payment',
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${appUrl}/billing?topup_success=true`,
        cancel_url: `${appUrl}/billing`,
        metadata: {
          org_id: profile.org_id,
          purpose: 'lead_topup',
          price_id: priceId,
        },
        payment_intent_data: {
          metadata: {
            org_id: profile.org_id,
            purpose: 'lead_topup',
            price_id: priceId,
          },
        },
        allow_promotion_codes: true,
        billing_address_collection: 'auto',
      })
    : await stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'subscription',
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${appUrl}/billing?success=true`,
        cancel_url: `${appUrl}/billing`,
        metadata: { org_id: profile.org_id },
        subscription_data: {
          metadata: { org_id: profile.org_id },
        },
        allow_promotion_codes: true,
        billing_address_collection: 'auto',
      })

  const session = stripeSession

  return new Response(JSON.stringify({ url: session.url }), {
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  })
})
