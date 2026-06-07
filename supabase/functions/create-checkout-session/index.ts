import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// ALLOWLIST de Price IDs aceitos pela funcao. Defesa em profundidade contra:
// - User mandando price arbitrario via DevTools (ex: price R$0.01 de outro produto Stripe)
// - User trocando mode/price em combinacoes invalidas (price recurring com mode=payment)
// - User cobrando topup de price diferente do que escolheu na UI
//
// Mantido em sync com src/pages/Billing.tsx (plans + leadTopups)
const SUBSCRIPTION_PRICES = new Set<string>([
  // Básico 2026 v4 (R$55 mensal / R$594 anual)
  'price_1TfMqGDEIM6JilOtU2yyXUSH', // Básico mensal R$55
  'price_1TfMqHDEIM6JilOtr4uXlrSm', // Básico anual R$594
  // Starter 2026 v4 (R$125 mensal / R$1350 anual)
  'price_1TfMqIDEIM6JilOtCLlJY8z2', // Starter mensal R$125
  'price_1TfMqIDEIM6JilOtZ2paDik8', // Starter anual R$1350
  // Básico 2026 v3 (R$52 mensal / R$562 anual) — retrocompat
  'price_1TcGEuDEIM6JilOtaha8WM2h', // Básico mensal R$52
  'price_1TcGEuDEIM6JilOtEPWeqHdf', // Básico anual R$562
  // Starter 2026 v3 (R$120 mensal / R$1296 anual) — retrocompat
  'price_1TcFXuDEIM6JilOtl6mUUtJx', // Starter mensal R$120
  'price_1TcFbuDEIM6JilOt1wbpjZvm', // Starter anual R$1296
  // Pro 2026 v3 (R$347 mensal / R$3748 anual) — preço não mudou
  'price_1TcFaDDEIM6JilOtGkTue6md', // Pro mensal R$347
  'price_1TcFbvDEIM6JilOt9xDHS7mP', // Pro anual R$3748
  // Prices 2026 v2 — retrocompat
  'price_1TZDtsDEIM6JilOt59WiBkxB', // Starter mensal R$87
  'price_1TZDuODEIM6JilOtpGL4MZcE', // Starter anual R$780
  'price_1TZDuEDEIM6JilOtpOyxhWPC', // Pro mensal R$297
  'price_1TZDudDEIM6JilOt5yz2WmZ4', // Pro anual R$2664
  // Prices 2026 v1 — retrocompat
  'price_1TYxlhDEIM6JilOt94SFUW8A',
  'price_1TYxlhDEIM6JilOt9nVgXq5H',
])

const TOPUP_PRICES = new Set<string>([
  // Top-ups v3 (R$55/200 · R$125/500 · R$240/1k)
  'price_1TfMqtDEIM6JilOtOvCzhNP6', // 200 leads R$55
  'price_1TfMqtDEIM6JilOtMRSOWeDc', // 500 leads R$125
  'price_1TfMquDEIM6JilOtk0w9KTD5', // 1.000 leads R$240
  // Top-ups v2 (R$69 / R$249 / R$429) — retrocompat
  'price_1TZDunDEIM6JilOtTDPzB72O', // 1k leads R$69
  'price_1TZDusDEIM6JilOtGe3duk9K', // 5k leads R$249
  'price_1TZDuuDEIM6JilOtOkcUWUL0', // 10k leads R$429
  // Top-ups v1 — retrocompat
  'price_1TYxmBDEIM6JilOtroX2QcM9', // 1k leads R$29
  'price_1TYxmDDEIM6JilOtCX6FIZep', // 5k leads R$119
  'price_1TYxmEDEIM6JilOtnf0rKuyO', // 10k leads R$199
])

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  let priceId: string
  let requestedMode: string | undefined
  try {
    const body = await req.json()
    priceId = body?.priceId
    requestedMode = body?.mode
  } catch {
    return json({ error: 'Body inválido — JSON malformado' }, 400)
  }

  if (!priceId || typeof priceId !== 'string') {
    return json({ error: 'priceId obrigatório' }, 400)
  }

  // mode: 'subscription' (default) ou 'payment' (one-time topup).
  const mode: 'subscription' | 'payment' =
    requestedMode === 'payment' ? 'payment' : 'subscription'

  // ── Validacao server-side estrita ────────────────────────────────────────────
  // 1) priceId DEVE estar no allowlist correto pro mode escolhido
  // 2) Nao aceitamos subscription price em mode=payment nem vice-versa
  // Sem essa checagem, atacante poderia comprar topup pelo preco de assinatura
  // (R$85 vira "1k leads extras") ou vice-versa. Stripe API ate aceita
  // mas nosso webhook nao saberia processar — leak silencioso.
  if (mode === 'subscription' && !SUBSCRIPTION_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para assinatura' }, 400)
  }
  if (mode === 'payment' && !TOPUP_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para pacote extra' }, 400)
  }

  // successUrl e cancelUrl NÃO são aceitos do cliente — URLs de retorno são definidas pelo servidor
  // para prevenir Open Redirect via parâmetros controlados pelo atacante

  // Valida JWT e busca org_id
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem realizar compras' }, 403)
  }

  // Busca subscription atual (customer_id + status para guards abaixo)
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id, stripe_subscription_id, status')
    .eq('org_id', profile.org_id)
    .maybeSingle()

  // ── GUARD: previne cobrança dupla ───────────────────────────────────────────
  // A UI já redireciona assinantes ativos para change-plan, mas esta verificação
  // server-side é obrigatória como defesa em profundidade — qualquer chamada
  // direta à API (DevTools, Postman, script) seria bloqueada aqui.
  if (mode === 'subscription') {
    const hasRealActiveSub = !!subscription?.stripe_subscription_id &&
      !subscription.stripe_subscription_id.startsWith('admin_trial_') &&
      ['active', 'past_due'].includes(subscription.status ?? '')

    if (hasRealActiveSub) {
      return json({
        error: 'Você já tem uma assinatura ativa. Use o recurso de troca de plano para mudar de plano.',
      }, 400)
    }
  }

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })

  let customerId = subscription?.stripe_customer_id ?? undefined

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      metadata: { org_id: profile.org_id, user_id: user.id },
    })
    customerId = customer.id

    // UPDATE condicional: só grava se stripe_customer_id ainda for null.
    // Previne race condition onde duas requisições simultâneas criam dois customers.
    await supabase.from('subscriptions')
      .update({ stripe_customer_id: customerId })
      .eq('org_id', profile.org_id)
      .is('stripe_customer_id', null)
  }

  // Bloqueia topup para orgs sem assinatura ativa ou em trial.
  // Extra leads só fazem sentido com plano pago — evita estocar créditos
  // em trial e depois usá-los sem nunca assinar.
  if (mode === 'payment') {
    const allowedStatuses = ['active', 'past_due']
    if (!subscription || !allowedStatuses.includes(subscription.status ?? '')) {
      return json({
        error: 'Pacotes extras requerem uma assinatura ativa. Assine um plano primeiro.',
      }, 403)
    }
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

  return new Response(JSON.stringify({ url: stripeSession.url }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
