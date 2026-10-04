// "Pagar agora": cobra AGORA a fatura em aberto de uma assinatura em atraso, sem esperar a próxima
// tentativa agendada do Stripe. Serve quem acabou de trocar o cartão no portal de cobrança, ou
// quem já esgotou as tentativas automáticas e ficou bloqueado.
//
// Segurança (a decisão é toda do servidor, nada vem do corpo da requisição):
//   * JWT do usuário, rate limit, papel owner/admin e permissão can_access_billing (mesmo
//     conjunto de change-plan / create-portal-session);
//   * a org e a assinatura saem do perfil do JWT, nunca de um id enviado pelo cliente;
//   * só assinatura Stripe REAL (nada de sentinela admin_*) em past_due/unpaid;
//   * só a fatura MAIS RECENTE da própria assinatura, e só se estiver 'open';
//   * org suspensa MANUALMENTE por um admin da plataforma não se libera pagando (a suspensão
//     automática por falta de pagamento, suspended_by nulo, sim: o trigger de pagamento a retira).
// Quem libera o acesso depois do pagamento é o stripe-webhook (invoice.payment_succeeded): esta
// função só dispara a cobrança.
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'
import { logError } from '../_shared/log-error.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { describePaymentFailure, safeStripeUrl } from '../_shared/payment-errors.ts'
import { invoiceSubscriptionId } from '../_shared/stripe-invoice.ts'

const PAYABLE_STATUSES = ['past_due', 'unpaid']

// Janela da chave de idempotência. attempt_count NÃO sobe nas tentativas manuais (só nas
// automáticas), então uma chave só com ele devolveria por 24 h a recusa da 1ª tentativa MESMO
// depois de o cliente trocar o cartão (revisão de segurança, 2026-10-04). Com a janela, um duplo
// clique cai na mesma cobrança e uma nova tentativa depois da troca de cartão é cobrança nova;
// invoices.pay já é naturalmente idempotente por fatura (fatura paga não é paga de novo).
const IDEMPOTENCY_WINDOW_MS = 30_000

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!)
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  // Mesmo balde de rate limit das demais funções de pagamento: 10 por minuto por usuário.
  const { data: rateLimitOk } = await supabase.rpc('check_rate_limit', {
    p_key: `payment:${user.id}`,
    p_max: 10,
    p_window_seconds: 60,
  })
  if (rateLimitOk === false) return json({ error: 'Muitas tentativas. Aguarde um momento.' }, 429)

  const { data: profile } = await supabase
    .from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem pagar a assinatura' }, 403)
  }
  if (!hasPermission(profile, 'can_access_billing')) {
    return json({ error: 'Você não tem permissão para gerenciar a assinatura' }, 403)
  }

  const [{ data: subscription }, { data: org }] = await Promise.all([
    supabase.from('subscriptions').select('stripe_subscription_id, status').eq('org_id', profile.org_id).maybeSingle(),
    supabase.from('organizations').select('suspended_at, suspended_by').eq('id', profile.org_id).single(),
  ])

  const subId = subscription?.stripe_subscription_id
  const isRealSub = typeof subId === 'string' && subId.startsWith('sub_')
  if (!isRealSub || !PAYABLE_STATUSES.includes(subscription?.status ?? '')) {
    return json({ error: 'Não há pagamento pendente para esta conta.' }, 400)
  }
  if (org?.suspended_at && org.suspended_by) {
    return json({ error: 'A conta foi suspensa pela equipe do DizPara. Entre em contato para regularizar.' }, 403)
  }

  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
  if (!stripeKey) return json({ error: 'Pagamentos não configurados.' }, 503)
  const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })

  try {
    // A fatura mais recente da própria assinatura. Se não estiver 'open' (já paga, anulada...)
    // não há o que cobrar: quem decide o status da conta é o webhook.
    const list = await stripe.invoices.list({ subscription: subId, limit: 1 })
    const invoice = list.data[0]
    if (!invoice || invoice.status !== 'open') {
      return json({ error: 'Não há fatura em aberto para cobrar agora.' }, 400)
    }
    // Defesa em profundidade: o filtro do list já restringe à assinatura, mas nunca pagamos uma
    // fatura que não seja, de fato, desta assinatura.
    if (invoiceSubscriptionId(invoice) !== subId) {
      console.error('[retry-invoice-payment] fatura não pertence à assinatura da org — recusado', invoice.id)
      return json({ error: 'Não há fatura em aberto para cobrar agora.' }, 400)
    }

    try {
      const bucket = Math.floor(Date.now() / IDEMPOTENCY_WINDOW_MS)
      const paid = await stripe.invoices.pay(invoice.id, {}, { idempotencyKey: `retry-pay-${invoice.id}-${bucket}` })
      if (paid.status === 'paid') return json({ ok: true })
      // 202 (não 4xx/5xx): o Stripe aceitou a cobrança mas o resultado final chega pelo webhook.
      return json({ error: 'O pagamento ainda não foi confirmado. Aguarde alguns instantes.' }, 202)
    } catch (err) {
      const failure = describePaymentFailure(err)
      // Se o banco pede autenticação e o erro não trouxe o link, usa o da própria fatura.
      const actionUrl = failure.actionUrl ?? (failure.status === 402 && /confirma/i.test(failure.message)
        ? safeStripeUrl(invoice.hosted_invoice_url)
        : undefined)
      // Recusa de cartão é resultado normal, não falha do sistema: só loga erro quando não é 402.
      if (failure.status !== 402) {
        await logError(supabase, { functionName: 'retry-invoice-payment', error: err, orgId: profile.org_id })
        console.error('[retry-invoice-payment] erro inesperado do Stripe:', err instanceof Error ? err.message : String(err))
      }
      return json({ error: failure.message, ...(actionUrl ? { action_url: actionUrl } : {}) }, failure.status)
    }
  } catch (err) {
    await logError(supabase, { functionName: 'retry-invoice-payment', error: err, orgId: profile.org_id })
    console.error('[retry-invoice-payment] falha ao consultar o Stripe:', err instanceof Error ? err.message : String(err))
    // 503, nunca 502/504: o Cloudflare troca esses dois por HTML e o front perderia a mensagem.
    return json({ error: describePaymentFailure(err).message }, 503)
  }
})
