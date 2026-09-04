import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'
import { logError } from '../_shared/log-error.ts'
import { hasPermission } from '../_shared/permissions.ts'

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  // Valida JWT do usuário
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) {
    return new Response(JSON.stringify({ error: 'Não autorizado' }), {
      status: 401,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role, permissions')
    .eq('id', user.id)
    .single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem acessar o portal de cobrança' }), {
      status: 403,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
  // Achado 2026-09-04 (auditoria de Billing/Stripe): mesma inconsistência de
  // change-plan -- faltava a checagem granular que as outras 2 Edge
  // Functions de billing já fazem.
  if (!hasPermission(profile, 'can_access_billing')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar a assinatura' }), {
      status: 403,
      headers: { ...cors, 'Content-Type': 'application/json' },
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
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
  if (!stripeKey) {
    return new Response(JSON.stringify({ error: 'Portal de pagamentos não configurado.' }), {
      status: 503,
      headers: { ...cors, 'Content-Type': 'application/json' },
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
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    await logError(supabase, { functionName: 'create-portal-session', error: err, orgId: profile?.org_id })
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
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
})
