import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { SUBSCRIPTION_PRICES } from '../_shared/stripe-prices.ts'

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

  let priceId: string
  try {
    const body = await req.json()
    priceId = body?.priceId
  } catch {
    return new Response(JSON.stringify({ error: 'Body inválido' }), {
      status: 400,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (!priceId || !SUBSCRIPTION_PRICES.has(priceId)) {
    return new Response(JSON.stringify({ error: 'priceId inválido para troca de plano' }), {
      status: 400,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Valida JWT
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

  // Rate limit: 10 tentativas de troca de plano por usuário por minuto.
  // Impede abuso automatizado de endpoints de pagamento (enumeration de planos, fuzzing).
  const { data: rateLimitOk } = await supabase.rpc('check_rate_limit', {
    p_key: `payment:${user.id}`,
    p_max: 10,
    p_window_seconds: 60,
  })
  if (rateLimitOk === false) {
    return new Response(JSON.stringify({ error: 'Muitas tentativas. Aguarde um momento.' }), {
      status: 429,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: profile } = await supabase
    .from('profiles').select('org_id, role').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem alterar o plano' }), {
      status: 403,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, status')
    .eq('org_id', profile.org_id)
    .single()

  // Exige assinatura Stripe real e ativa. Admin trials (sentinel admin_trial_*)
  // e assinaturas canceladas não podem ser atualizadas — devem usar checkout.
  const subId = subscription?.stripe_subscription_id
  const isRealSub = !!subId && !subId.startsWith('admin_trial_')
  const isActive = ['active', 'past_due'].includes(subscription?.status ?? '')

  if (!isRealSub || !isActive) {
    return new Response(
      JSON.stringify({ error: 'Nenhuma assinatura ativa. Use o checkout para assinar um plano.' }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
    )
  }

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })

  try {
    const stripeSub = await stripe.subscriptions.retrieve(subId)
    const currentItemId = stripeSub.items.data[0]?.id
    const currentPriceId = stripeSub.items.data[0]?.price.id

    if (!currentItemId) {
      return new Response(JSON.stringify({ error: 'Subscription inválida no Stripe' }), {
        status: 400,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Nada a fazer se o price já é o mesmo
    if (currentPriceId === priceId) {
      return new Response(JSON.stringify({ success: true, unchanged: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Atualiza o plano via subscriptions.update com proration:
    // - Upgrade: cobra a diferença proporcional imediatamente
    // - Downgrade: gera crédito negativo aplicado na próxima fatura
    await stripe.subscriptions.update(subId, {
      items: [{ id: currentItemId, price: priceId }],
      proration_behavior: 'create_prorations',
    })

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[change-plan] Stripe error:', msg)
    return new Response(JSON.stringify({ error: 'Erro ao alterar plano. Tente novamente.' }), {
      status: 502,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
