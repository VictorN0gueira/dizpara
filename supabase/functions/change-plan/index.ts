import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { CURRENT_SELLABLE_PRICES, PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { PLAN_LIMITS, WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows, disableExcessOfficialAutomations, disableExcessWhatsappInstances } from '../_shared/plan-limits.ts'
import { corsApp } from '../_shared/cors.ts'
import { logError } from '../_shared/log-error.ts'
import { hasPermission } from '../_shared/permissions.ts'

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

  if (!priceId || !CURRENT_SELLABLE_PRICES.has(priceId)) {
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

    // Achado HIGH H2 (auditoria 2026-10-02): 'create_prorations' só GERA um
    // item de fatura pendente pra PRÓXIMA fatura regular -- não cobra nada
    // agora. Um upgrade seguido de cancelamento antes dessa fatura chegar
    // nunca paga a diferença (o Stripe descarta o item pendente ao
    // cancelar). 'always_invoice' fatura e tenta cobrar a proração NA HORA.
    // payment_behavior: 'pending_if_incomplete' garante que, se a cobrança
    // falhar ou precisar de confirmação (3DS), a mudança de item FICA
    // PENDENTE no Stripe (subscription.pending_update) em vez de aplicar os
    // itens novos sem pagamento -- ver checagem de pending_update abaixo,
    // que impede liberar o plano novo no banco antes da cobrança confirmar.
    const updatedSub = await stripe.subscriptions.update(subId, {
      items: [{ id: currentItemId, price: priceId }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'pending_if_incomplete',
    }, {
      idempotencyKey: `change-plan-${profile.org_id}-${priceId}-${Math.floor(Date.now() / 10_000)}`,
    })

    // A cobrança da proração não foi confirmada ainda (cartão recusado, 3DS
    // pendente, etc.) -- não libera o plano novo. O cliente continua no
    // plano atual até a cobrança ser resolvida (nova tentativa do Stripe ou
    // o cliente atualiza o método de pagamento).
    if (updatedSub.pending_update) {
      return new Response(JSON.stringify({
        error: 'Pagamento da troca de plano pendente de confirmação. Verifique seu método de pagamento e tente novamente.',
      }), { status: 402, headers: { ...cors, 'Content-Type': 'application/json' } })
    }

    // Achado HIGH H3 (auditoria 2026-10-02): nunca confiar no priceId do
    // REQUEST nem na resposta do update acima -- ela pode vir de um CACHE de
    // idempotência (2 trocas pro MESMO destino, dentro da mesma janela de
    // 10s, com uma troca intermediária real no meio mudando o estado de
    // verdade). Um retrieve FRESCO (GET simples, sem chave de idempotência)
    // garante que o que gravamos no banco é o que o Stripe está cobrando de
    // verdade agora, não uma resposta potencialmente desatualizada.
    const freshSub = await stripe.subscriptions.retrieve(subId)
    const actualPriceId = freshSub.items.data[0]?.price.id

    const newPlan = PRICE_TO_PLAN[actualPriceId ?? '']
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

      // Downgrade: desativa flows/automações oficiais/conexões WhatsApp
      // excedentes imediatamente, em vez de esperar o webhook
      // customer.subscription.updated confirmar (que também faz isso, mas
      // alguns segundos depois). Achado da auditoria 2026-10-02: esta
      // function reimplementava só a parte de flows, inline, duplicando
      // _shared/plan-limits.ts -- agora reusa as 3 funções compartilhadas,
      // as MESMAS chamadas pelo webhook, fechando a janela de corrida sem
      // duplicar lógica.
      if (oldPlan && (PLAN_RANK[newPlan] ?? 0) < (PLAN_RANK[oldPlan] ?? 0)) {
        await disableExcessFlows(supabase, profile.org_id, newPlan)
        await disableExcessOfficialAutomations(supabase, profile.org_id, newPlan)
        await disableExcessWhatsappInstances(supabase, profile.org_id, newPlan)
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
