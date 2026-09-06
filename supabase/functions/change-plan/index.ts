import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { SUBSCRIPTION_PRICES } from '../_shared/stripe-prices.ts'
import { PLAN_LIMITS, FLOW_AUTOMATIONS_LIMITS, WHATSAPP_CAMPAIGN_LIMITS } from '../_shared/plan-limits.ts'
import { corsApp } from '../_shared/cors.ts'
import { logError } from '../_shared/log-error.ts'
import { hasPermission } from '../_shared/permissions.ts'

// Mantido em sync com PRICE_TO_PLAN em stripe-webhook/index.ts
const PRICE_TO_PLAN: Record<string, string> = {
  'price_1UCkVBDEIM6JilOthtlaQWvW': 'basico', // Básico mensal R$87 (v6)
  'price_1UCkVCDEIM6JilOtXkEUJ60m': 'basico', // Básico anual R$936 (v6)
  'price_1UCkVDDEIM6JilOt2RaOn8EN': 'inicial', // Starter mensal R$187 (v6)
  'price_1UCkVDDEIM6JilOtzPUtTmNr': 'inicial', // Starter anual R$2016 (v6)
  'price_1UCkVEDEIM6JilOtBYJqWgcM': 'pro', // Pro mensal R$547 (v4)
  'price_1UCkVFDEIM6JilOtAq5VhKmL': 'pro', // Pro anual R$5904 (v4)
  'price_1Tl9ZqDEIM6JilOtIjoS0x3j': 'basico',
  'price_1Tl9ZrDEIM6JilOtrlWNIOUr': 'basico',
  'price_1Tl9ZrDEIM6JilOtK8jbYxBG': 'inicial',
  'price_1Tl9ZsDEIM6JilOtprB7mASo': 'inicial',
  'price_1TfMqGDEIM6JilOtU2yyXUSH': 'basico',
  'price_1TfMqHDEIM6JilOtr4uXlrSm': 'basico',
  'price_1TfMqIDEIM6JilOtCLlJY8z2': 'inicial',
  'price_1TfMqIDEIM6JilOtZ2paDik8': 'inicial',
  'price_1TcGEuDEIM6JilOtaha8WM2h': 'basico',
  'price_1TcGEuDEIM6JilOtEPWeqHdf': 'basico',
  'price_1TcFXuDEIM6JilOtl6mUUtJx': 'inicial',
  'price_1TcFbuDEIM6JilOt1wbpjZvm': 'inicial',
  'price_1TcFaDDEIM6JilOtGkTue6md': 'pro',
  'price_1TcFbvDEIM6JilOt9xDHS7mP': 'pro',
  'price_1TZDtsDEIM6JilOt59WiBkxB': 'inicial',
  'price_1TZDuODEIM6JilOtpGL4MZcE': 'inicial',
  'price_1TZDuEDEIM6JilOtpOyxhWPC': 'pro',
  'price_1TZDudDEIM6JilOt5yz2WmZ4': 'pro',
  'price_1TYxlhDEIM6JilOt94SFUW8A': 'inicial',
  'price_1TYxlhDEIM6JilOt9nVgXq5H': 'pro',
  'price_1TY6WlDEIM6JilOtABykzgoK': 'inicial',
  'price_1TY6XFDEIM6JilOtv1CQgbJy': 'pro',
  'price_1TY6XHDEIM6JilOtpAQy6e0S': 'business',
}

const PLAN_RANK: Record<string, number> = {
  basico: 1, inicial: 2, pro: 3, business: 4,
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

  let priceId: string
  try {
    const body = await req.json()
    priceId = body?.priceId
  } catch {
    return json({ error: 'Body inválido' }, 400)
  }

  if (!priceId || !SUBSCRIPTION_PRICES.has(priceId)) {
    return new Response(JSON.stringify({ error: 'priceId inválido para troca de plano' }), {
      status: 400,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  // Valida JWT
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
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  const { data: profile } = await supabase
    .from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) {
    return new Response(JSON.stringify({ error: 'Perfil não encontrado' }), {
      status: 404,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
  if (!['owner', 'admin'].includes(profile.role)) {
    return new Response(JSON.stringify({ error: 'Apenas administradores podem alterar o plano' }), {
      status: 403,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
  // Achado 2026-09-04 (auditoria de Billing/Stripe): as outras 3 Edge
  // Functions de billing (create-checkout-session, cancel-subscription)
  // checam a flag granular can_access_billing além do role -- esta e
  // create-portal-session não checavam, permitindo que um admin com a
  // permissão explicitamente negada pelo owner ainda trocasse de plano.
  if (!hasPermission(profile, 'can_access_billing')) {
    return new Response(JSON.stringify({ error: 'Você não tem permissão para gerenciar a assinatura' }), {
      status: 403,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, status, grace_period_end')
    .eq('org_id', profile.org_id)
    .single()

  // Exige assinatura Stripe real e ativa. Sentinelas admin (admin_trial_*,
  // admin_grant_*) não existem no Stripe e não podem ser atualizadas — devem
  // usar checkout para assinar de verdade.
  const subId = subscription?.stripe_subscription_id
  const isRealSub = !!subId && !subId.startsWith('admin_trial_') && !subId.startsWith('admin_grant_')
  const graceExpired = subscription?.grace_period_end
    ? new Date(subscription.grace_period_end) < new Date()
    : false
  const isActive = ['active', 'past_due'].includes(subscription?.status ?? '') && !graceExpired

  if (!isRealSub || !isActive) {
    return new Response(
      JSON.stringify({ error: 'Nenhuma assinatura ativa. Use o checkout para assinar um plano.' }),
      { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } },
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
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    // Nada a fazer se o price já é o mesmo
    if (currentPriceId === priceId) {
      return new Response(JSON.stringify({ success: true, unchanged: true }), {
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }

    // Atualiza o plano via subscriptions.update com proration:
    // - Upgrade: cobra a diferença proporcional imediatamente
    // - Downgrade: gera crédito negativo aplicado na próxima fatura
    // Achado 2026-09-04 (auditoria de Billing/Stripe): sem lock nem chave de
    // idempotência, duplo clique/duas abas trocando de plano quase ao mesmo
    // tempo podiam gerar 2 chamadas concorrentes de proração pro mesmo alvo.
    // idempotencyKey colapsa chamadas idênticas (mesma org + mesmo priceId)
    // dentro de uma janela de 10s num único evento de proração no Stripe.
    await stripe.subscriptions.update(subId, {
      items: [{ id: currentItemId, price: priceId }],
      proration_behavior: 'create_prorations',
    }, {
      idempotencyKey: `change-plan-${profile.org_id}-${priceId}-${Math.floor(Date.now() / 10_000)}`,
    })

    // Aplica mudanças locais imediatamente — não depende apenas do webhook
    // (customer.subscription.updated confirma depois de forma idempotente)
    const newPlan = PRICE_TO_PLAN[priceId]
    const oldPlan = PRICE_TO_PLAN[currentPriceId ?? '']
    if (newPlan) {
      // whatsapp_campaigns_used NÃO é zerado aqui — só ajusta o limite do
      // novo plano (o webhook customer.subscription.updated confirma depois,
      // idempotente); GREATEST(0, limit-used) no RPC evita valor negativo.
      await supabase.from('organizations').update({
        plan: newPlan,
        leads_limit: PLAN_LIMITS[newPlan],
        whatsapp_campaign_limit: WHATSAPP_CAMPAIGN_LIMITS[newPlan] ?? 0,
      }).eq('id', profile.org_id)

      // Downgrade: desativar flows excedentes imediatamente
      if (oldPlan && (PLAN_RANK[newPlan] ?? 0) < (PLAN_RANK[oldPlan] ?? 0)) {
        const newFlowLimit = FLOW_AUTOMATIONS_LIMITS[newPlan] ?? 1
        const { data: activeFlows } = await supabase
          .from('flow_automations')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('enabled', true)
          .order('created_at', { ascending: false })
        const excessCount = (activeFlows?.length ?? 0) - newFlowLimit
        if (excessCount > 0) {
          const toDisable = activeFlows!.slice(0, excessCount)
          await supabase.from('flow_automations')
            .update({ enabled: false })
            .in('id', toDisable.map((f: { id: string }) => f.id))
            .eq('org_id', profile.org_id)
        }
      }
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await logError(supabase, { functionName: 'change-plan', error: err, orgId: profile.org_id })
    console.error('[change-plan] Stripe error:', msg)
    return new Response(JSON.stringify({ error: 'Erro ao alterar plano. Tente novamente.' }), {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
})
