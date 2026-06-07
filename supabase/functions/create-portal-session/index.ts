import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), {
      status: 401,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Valida JWT do usuário
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), {
      status: 401,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem acessar o portal de cobrança' }), {
      status: 403,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_customer_id) {
    return new Response(JSON.stringify({ error: 'Nenhum cliente Stripe encontrado para esta org' }), {
      status: 400,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
  if (!stripeKey) {
    return new Response(JSON.stringify({ error: 'Portal de pagamentos não configurado.' }), {
      status: 503,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  try {
    const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })
    const appUrl = Deno.env.get('APP_URL') ?? 'https://dizpara.com'

    const session = await stripe.billingPortal.sessions.create({
      customer: subscription.stripe_customer_id,
      return_url: `${appUrl}/billing`,
    })

    return new Response(JSON.stringify({ url: session.url }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    console.error('[create-portal-session] Stripe error:', raw)

    // Traduz erros Stripe para mensagens amigáveis — nunca expõe chaves ou detalhes internos
    let friendly = 'Não foi possível abrir o portal de cobrança. Tente novamente em instantes.'
    if (/No such customer/i.test(raw)) {
      friendly = 'Conta de cobrança não encontrada. Entre em contato com o suporte.'
    } else if (/portal.*not.*configured|billing portal.*not/i.test(raw)) {
      friendly = 'Portal de cobrança não configurado. Entre em contato com o suporte.'
    }

    return new Response(JSON.stringify({ error: friendly }), {
      status: 502,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
