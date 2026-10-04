import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { CURRENT_SELLABLE_PRICES } from '../_shared/stripe-prices.ts'
import { corsApp } from '../_shared/cors.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'
import { blocksNewSubscription } from '../_shared/checkout-guard.ts'

// CURRENT_SELLABLE_PRICES é a allowlist de preços vendáveis HOJE, compartilhada
// com change-plan (_shared/stripe-prices.ts) -- distinta de SUBSCRIPTION_PRICES/
// PRICE_TO_PLAN (histórico completo, usado só pelo webhook pra resolver
// assinaturas já existentes). Defesa em profundidade contra:
// - User mandando price arbitrario via DevTools (ex: price R$0.01 de outro produto Stripe)
// - User trocando mode/price em combinacoes invalidas (price recurring com mode=payment)
// - User cobrando topup de price diferente do que escolheu na UI
//
// TOPUP_PRICES (abaixo) permanece local — é exclusivo do checkout.

// Top-ups anteriores (150/350/700 leads R$55/125/240) aposentados em 2026-09-06 —
// substituídos pelos valores novos abaixo. TOPUP_PRICE_TO_LEADS em stripe-webhook/index.ts
// mantém as entradas antigas pra resolver webhooks de compras já concluídas ou em trânsito
// (mesmo padrão usado pra aposentar os top-ups v1/v2 em 2026-07-24).
const TOPUP_PRICES = new Set<string>([
  'price_1UCkVFDEIM6JilOt3KaDK3yJ', // 150 leads R$65
  'price_1UCkVGDEIM6JilOtOLhhSl2M', // 350 leads R$145
  'price_1UCkVHDEIM6JilOtfu4Qp93n', // 700 leads R$290
])

// Pacotes extras de qualificações por IA. Separados de TOPUP_PRICES para prevenir
// que o price de IA seja usado no fluxo de leads e vice-versa.
// Valores anteriores (R$29/99/279) aposentados em 2026-09-06 — mesma lógica acima.
const AI_TOPUP_PRICES = new Set<string>([
  'price_1UCkVIDEIM6JilOtPlmbiAfd', // 100 qualificações IA R$35
  'price_1UCkVIDEIM6JilOtgx8WPYKh', // 500 qualificações IA R$119
  'price_1UCkVJDEIM6JilOtPF1RtX0F', // 2.000 qualificações IA R$329
])

// Pacotes extras de disparos de campanha WhatsApp (nunca expiram, mesmo padrão
// de leads/IA — ver migration de add_extra_whatsapp_campaigns).
const WHATSAPP_CAMPAIGN_TOPUP_PRICES = new Set<string>([
  'price_1UCLPxDEIM6JilOtgqFELRYY', // 10 disparos R$18
  'price_1UCLPyDEIM6JilOtGsotVLuT', // 25 disparos R$40
  'price_1UCLPyDEIM6JilOtZdW5PXSu', // 60 disparos R$90
])

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  let priceId: string
  let requestedMode: string | undefined
  let requestedPurpose: string | undefined
  try {
    const body = await req.json()
    priceId = body?.priceId
    requestedMode = body?.mode
    requestedPurpose = body?.purpose
  } catch {
    return json({ error: 'Body inválido — JSON malformado' }, 400)
  }

  if (!priceId || typeof priceId !== 'string') {
    return json({ error: 'priceId obrigatório' }, 400)
  }

  // mode: 'subscription' (default) ou 'payment' (one-time topup).
  const mode: 'subscription' | 'payment' =
    requestedMode === 'payment' ? 'payment' : 'subscription'

  // purpose: discrimina entre 'lead_topup' e 'ai_topup' em mode=payment.
  const purpose: string | undefined = requestedPurpose

  // ── Validacao server-side estrita ────────────────────────────────────────────
  // priceId DEVE estar no allowlist correto para o mode + purpose.
  // Sem essa checagem, atacante poderia usar price de IA no fluxo de leads, etc.
  if (mode === 'subscription' && !CURRENT_SELLABLE_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para assinatura' }, 400)
  }
  if (mode === 'payment' && purpose === 'ai_topup' && !AI_TOPUP_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para pacote extra de IA' }, 400)
  }
  if (mode === 'payment' && purpose === 'whatsapp_campaign_topup' && !WHATSAPP_CAMPAIGN_TOPUP_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para pacote extra de disparos WhatsApp' }, 400)
  }
  if (mode === 'payment' && purpose !== 'ai_topup' && purpose !== 'whatsapp_campaign_topup' && !TOPUP_PRICES.has(priceId)) {
    return json({ error: 'priceId inválido para pacote extra' }, 400)
  }

  // successUrl e cancelUrl NÃO são aceitos do cliente — URLs de retorno são definidas pelo servidor
  // para prevenir Open Redirect via parâmetros controlados pelo atacante

  // Valida JWT e busca org_id
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Rate limit: 10 tentativas de checkout por usuário por minuto.
  // Impede abuso automatizado de endpoints de pagamento (criação em massa de sessões Stripe).
  const { data: rateLimitOk } = await supabase.rpc('check_rate_limit', {
    p_key: `payment:${user.id}`,
    p_max: 10,
    p_window_seconds: 60,
  })
  if (rateLimitOk === false) {
    return json({ error: 'Muitas tentativas. Aguarde um momento.' }, 429)
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role, permissions')
    .eq('id', user.id)
    .single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem realizar compras' }, 403)
  }
  if (!hasPermission(profile, 'can_access_billing')) {
    return json({ error: 'Você não tem permissão para gerenciar a assinatura' }, 403)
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
    // Ultimate Code Review 5.1: 'incomplete' faltava — uma assinatura Stripe
    // real existe aguardando confirmação de pagamento (3DS/SCA); sem essa
    // checagem o guard deixava passar e criava uma SEGUNDA assinatura pro
    // mesmo customer.
    // past_due NÃO bloqueia mais (2026-10-04): quem está em atraso assina com cartão novo e o
    // webhook substitui a assinatura em atraso (ver _shared/checkout-guard.ts).
    const hasRealActiveSub = blocksNewSubscription(subscription)

    if (hasRealActiveSub) {
      return json({
        error: 'Você já tem uma assinatura ativa. Use o recurso de troca de plano para mudar de plano.',
      }, 400)
    }
  }

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })

  let customerId = subscription?.stripe_customer_id ?? undefined

  try {
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { org_id: profile.org_id, user_id: user.id },
      })
      const createdCustomerId = customer.id

      // UPDATE condicional: só grava se stripe_customer_id ainda for null.
      // Previne race condition onde duas requisições simultâneas criam dois customers.
      await supabase.from('subscriptions')
        .update({ stripe_customer_id: createdCustomerId })
        .eq('org_id', profile.org_id)
        .is('stripe_customer_id', null)

      // RACE-001: Re-lê o customer_id real após o UPDATE condicional.
      // Se outra requisição venceu a corrida, o UPDATE foi no-op — usar o ID dela
      // em vez do ID órfão criado localmente (que nunca foi persistido).
      const { data: freshSub } = await supabase
        .from('subscriptions')
        .select('stripe_customer_id')
        .eq('org_id', profile.org_id)
        .single()
      customerId = freshSub?.stripe_customer_id ?? createdCustomerId
    }

    // Bloqueia topup para orgs sem assinatura ativa ou em trial.
    // Créditos extras só fazem sentido com plano pago.
    if (mode === 'payment') {
      const allowedStatuses = ['active', 'past_due']
      if (!subscription || !allowedStatuses.includes(subscription.status ?? '')) {
        return json({
          error: 'Pacotes extras requerem uma assinatura ativa. Assine um plano primeiro.',
        }, 403)
      }
    }

    // Guard adicional: AI topup só para planos com IA (inicial, pro, business).
    // Básico não tem qualificação por IA — comprar extras seria inútil e confuso.
    if (purpose === 'ai_topup' || purpose === 'whatsapp_campaign_topup') {
      const { data: org } = await supabase
        .from('organizations')
        .select('plan')
        .eq('id', profile.org_id)
        .single()
      if (!org || !['inicial', 'pro', 'business'].includes(org.plan ?? '')) {
        return json({
          error: purpose === 'ai_topup'
            ? 'Pacotes extras de IA disponíveis apenas nos planos Inicial, Pro e Business.'
            : 'Pacotes extras de disparo WhatsApp disponíveis apenas nos planos Inicial, Pro e Business.',
        }, 403)
      }
    }

    const appUrl = Deno.env.get('APP_URL') ?? 'https://dizpara.com'

    // Em mode=payment, metadata.purpose discrimina o tipo de topup para o webhook.
    const resolvedPurpose = purpose === 'ai_topup'
      ? 'ai_topup'
      : purpose === 'whatsapp_campaign_topup' ? 'whatsapp_campaign_topup' : 'lead_topup'
    const successUrl = purpose === 'ai_topup'
      ? `${appUrl}/billing?ai_topup_success=true`
      : purpose === 'whatsapp_campaign_topup'
        ? `${appUrl}/billing?whatsapp_topup_success=true`
        : `${appUrl}/billing?topup_success=true`

    // Uma sessão de assinatura aberta por vez: com past_due liberado, o cliente pode abrir o
    // Checkout duas vezes (ou abrir, pagar a antiga e voltar) e concluir as duas = duas
    // assinaturas cobrando. Expira as de ASSINATURA ainda abertas do customer (as de pacote extra,
    // mode=payment, não são tocadas). Melhor esforço: falhar aqui não bloqueia a compra, porque o
    // webhook também encerra duplicatas ao concluir (planRetirement).
    if (mode === 'subscription' && customerId) {
      try {
        const openSessions = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 })
        for (const s of openSessions.data) {
          if (s.mode === 'subscription') await stripe.checkout.sessions.expire(s.id)
        }
      } catch (expireErr) {
        console.warn('[create-checkout-session] não consegui expirar sessões de assinatura abertas (segue):', expireErr)
      }
    }

    const stripeSession = mode === 'payment'
      ? await stripe.checkout.sessions.create({
          customer: customerId,
          mode: 'payment',
          line_items: [{ price: priceId, quantity: 1 }],
          success_url: successUrl,
          cancel_url: `${appUrl}/billing`,
          metadata: {
            org_id: profile.org_id,
            purpose: resolvedPurpose,
            price_id: priceId,
          },
          payment_intent_data: {
            metadata: {
              org_id: profile.org_id,
              purpose: resolvedPurpose,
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

    return json({ url: stripeSession.url })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await logError(supabase, { functionName: 'create-checkout-session', error: err, orgId: profile?.org_id })
    console.error('[create-checkout-session] Stripe error:', msg)
    return json({ error: 'Erro ao processar pagamento. Tente novamente.' }, 502)
  }
})
