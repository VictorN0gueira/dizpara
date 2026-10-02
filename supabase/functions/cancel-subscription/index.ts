import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsApp } from '../_shared/cors.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { PLAN_LIMITS } from '../_shared/plan-limits.ts'
import { logError } from '../_shared/log-error.ts'

// Janela mínima sem reembolso, contada do início do ciclo atual (migration
// 280). Cancela normalmente, só não reembolsa — cobre o golpe de "assinar,
// drenar tudo em 1 dia, cancelar" mesmo se a fórmula de uso tiver algum
// edge case (camada de segurança bruta, independente de leitura de cota).
const MIN_WINDOW_DAYS = 2

Deno.serve(async (req) => {
  const cors = corsApp(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: cors })
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Valida o JWT do usuário e busca o org_id
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  )
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser(jwt)
  if (authError || !user) return json({ error: 'Não autorizado' }, 401)

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id, role, permissions')
    .eq('id', user.id)
    .single()
  if (!profile) return json({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas administradores podem gerenciar a assinatura' }, 403)
  }
  if (!hasPermission(profile, 'can_access_billing')) {
    return json({ error: 'Você não tem permissão para gerenciar a assinatura' }, 403)
  }

  // Ação: 'cancel' (padrão, corpo vazio como sempre foi) ou 'reactivate'
  // (desfaz um cancelamento agendado pro fim do ciclo).
  let requestedAction: 'cancel' | 'reactivate' = 'cancel'
  try {
    const body = await req.json()
    if (body?.action === 'reactivate') requestedAction = 'reactivate'
  } catch {
    // corpo vazio — mantém 'cancel', comportamento padrão de sempre
  }

  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, stripe_customer_id, status, current_period_end, cancel_at_period_end')
    .eq('org_id', profile.org_id)
    .single()

  if (!subscription?.stripe_subscription_id) {
    return json({ error: 'Nenhuma assinatura ativa encontrada' }, 400)
  }

  // ── Ação: reativar cancelamento agendado ─────────────────────────────────
  if (requestedAction === 'reactivate') {
    if (!subscription.cancel_at_period_end) {
      return json({ error: 'Não há cancelamento agendado pra desfazer' }, 400)
    }
    if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
        subscription.stripe_subscription_id.startsWith('admin_grant_')) {
      return json({ error: 'Assinaturas concedidas pelo suporte não têm cancelamento agendado' }, 400)
    }
    try {
      const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: false })
    } catch (err) {
      await logError(supabase, { functionName: 'cancel-subscription', error: err, orgId: profile.org_id })
      console.error('[cancel-subscription] erro ao reativar:', err)
      return json({ error: 'Erro ao reativar assinatura. Tente novamente.' }, 500)
    }
    await supabase.from('subscriptions')
      .update({ cancel_at_period_end: false })
      .eq('org_id', profile.org_id)
    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_reactivated',
      p_entity_name: 'Assinatura',
      p_metadata:    {},
    })
    return json({ reactivated: true })
  }

  // ── Ação: cancelar (padrão) ───────────────────────────────────────────────

  // Já agendado pra cancelar no fim do ciclo (reincidente que clicou de novo
  // em "cancelar") — responde com o estado atual sem chamar o Stripe outra vez.
  if (subscription.cancel_at_period_end) {
    return json({
      canceled: false,
      scheduled: true,
      cancel_at: subscription.current_period_end,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: subscription.current_period_end
        ? Math.max(0, Math.ceil((new Date(subscription.current_period_end).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : 0,
      reason: 'reincident',
    })
  }

  if (subscription.status === 'canceled' || subscription.status === 'canceling') {
    return json({ error: 'Assinatura já cancelada ou cancelamento em andamento' }, 400)
  }

  // Admin trials/grants usam sentinelas 'admin_trial_*'/'admin_grant_*' —
  // não existem no Stripe. Não há reembolso; apenas atualiza o banco.
  if (subscription.stripe_subscription_id.startsWith('admin_trial_') ||
      subscription.stripe_subscription_id.startsWith('admin_grant_')) {
    await supabase.from('subscriptions').update({
      status: 'canceled',
      grace_period_end: null,
      cancel_at_period_end: false,
    }).eq('org_id', profile.org_id)

    await supabase.from('organizations').update({
      plan: 'basico',
      leads_limit: PLAN_LIMITS['basico'],
    }).eq('id', profile.org_id)

    return json({
      canceled: true,
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: 0,
      reason: null,
    })
  }

  // Salva o status original para restaurar em caso de erro (evita reverter para
  // 'active' quando o status original era 'past_due', 'unpaid', etc.)
  const originalStatus = subscription.status

  // Marcar como "canceling" atomicamente antes de chamar o Stripe.
  // Previne que duas requisições simultâneas emitam dois reembolsos E que a
  // checagem de reincidência (abaixo) corra 2x em paralelo pra mesma org antes
  // de qualquer uma escrever em subscription_refunds — o lock cobre as duas.
  // canceling_since permite roubar locks expirados (crash após adquirir o lock).
  const lockNow = new Date().toISOString()
  const { count: freshLockCount, error: freshLockErr } = await supabase
    .from('subscriptions')
    .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
    .eq('org_id', profile.org_id)
    .not('status', 'in', '("canceled","canceling")')
    .select('*', { count: 'exact', head: true })

  // Achado 0.2 (Ultimate Code Review): antes da migration 354 largar o CHECK
  // de subscriptions.status para incluir 'canceling', este UPDATE sempre
  // falhava com 23514 (check_violation) e o erro era descartado — freshLockCount
  // ficava null tanto num erro real de banco quanto em "0 linhas elegíveis"
  // (org já em canceled/canceling), fazendo TODO cancelamento cair no roubo
  // de lock stale e depois no 409 "já está em andamento" para sempre. Um erro
  // de banco real (não check_violation) agora é distinguido e devolve 500
  // em vez de mentir dizendo que há um cancelamento concorrente.
  if (freshLockErr) {
    console.error('[cancel-subscription] erro ao adquirir lock de cancelamento:', freshLockErr)
    return json({ error: 'Erro ao iniciar cancelamento. Tente novamente.' }, 500)
  }

  if (!freshLockCount || freshLockCount === 0) {
    // Tenta roubar lock expirado (> 10 min — indica crash anterior que nunca liberou)
    const staleThreshold = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const { count: staleLockCount, error: staleLockErr } = await supabase
      .from('subscriptions')
      .update({ status: 'canceling', canceling_since: lockNow } as Record<string, unknown>)
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
      .lt('canceling_since', staleThreshold)
      .select('*', { count: 'exact', head: true })

    if (staleLockErr) {
      console.error('[cancel-subscription] erro ao roubar lock stale de cancelamento:', staleLockErr)
      return json({ error: 'Erro ao iniciar cancelamento. Tente novamente.' }, 500)
    }

    if (!staleLockCount || staleLockCount === 0) {
      return json({ error: 'Cancelamento já está em andamento. Aguarde.' }, 409)
    }
  }

  // Busca a subscription no Stripe para obter o período, último pagamento e o
  // método de pagamento (pra fingerprint do cartão — regra de reincidência).
  // CRÍTICO: Qualquer falha aqui reverteria o lock 'canceling' sem este
  // try-catch, deixando a org permanentemente bloqueada.
  let stripeSub: Stripe.Subscription & {
    customer: Stripe.Customer | Stripe.DeletedCustomer | string
    latest_invoice?: (Stripe.Invoice & {
      payment_intent: (Stripe.PaymentIntent & { payment_method: Stripe.PaymentMethod | null }) | null
    }) | null
  }
  let stripe: Stripe
  try {
    stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, { apiVersion: '2024-11-20.acacia' })
    stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id, {
      expand: ['latest_invoice.payment_intent.payment_method', 'customer'],
    }) as typeof stripeSub
  } catch (retrieveErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    await logError(supabase, { functionName: 'cancel-subscription', error: retrieveErr, orgId: profile.org_id })
    console.error('[cancel-subscription] erro ao buscar subscription no Stripe — lock revertido:', retrieveErr)
    return json({ error: 'Erro ao acessar dados de pagamento. Tente novamente.' }, 500)
  }

  const periodStart = stripeSub.current_period_start * 1000
  const periodEnd = stripeSub.current_period_end * 1000
  const now = Date.now()

  const totalMs = periodEnd - periodStart
  const remainingMs = Math.max(0, periodEnd - now)
  const timeFraction = totalMs > 0 ? remainingMs / totalMs : 0

  const latestInvoice = stripeSub.latest_invoice
  const amountPaid = latestInvoice?.amount_paid ?? 0
  const paymentIntentId = latestInvoice?.payment_intent?.id ?? null
  const paymentMethod = latestInvoice?.payment_intent?.payment_method ?? null
  const cardFingerprint = paymentMethod?.type === 'card' ? (paymentMethod.card?.fingerprint ?? null) : null

  // Sinais cruzados adicionais (adendo pós-revisão de segurança) — capturados
  // agora, sem exigir nenhuma coleta nova na assinatura. billingEmail fecha o
  // gap de boleto/Pix (que não gera fingerprint de cartão); accountEmail é o
  // e-mail de quem está executando ESTE cancelamento (já validado via JWT
  // acima); ipAddress é o IP do próprio request.
  const customerObj = typeof stripeSub.customer === 'string' ? null : stripeSub.customer
  const billingEmail = customerObj && !customerObj.deleted ? (customerObj.email ?? null) : null
  const accountEmail = user.email ?? null
  const ipAddress = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null

  // ── Regra 1: reincidência (vitalícia, por org, cartão, e-mail ou IP) ─────
  const { count: orgRefundCount } = await supabase
    .from('subscription_refunds')
    .select('*', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)

  // Ultimate Code Review 5.9: `ipAddress` vem de X-Forwarded-For — cabeçalho
  // livremente controlado pelo cliente (Kong não tem real_ip/trusted proxy
  // configurado, confirmado na investigação do achado 2.8). Interpolar isso
  // (ou qualquer um dos outros sinais) direto num `.or()` permitia injetar
  // sintaxe de filtro do PostgREST — na pior hipótese, forjar um valor que
  // quebra a query; como `{ count }` nunca checava `error`, uma query
  // malformada silenciosamente virava `count=null→0`, zerando a contagem de
  // reincidência cross-signal e permitindo reembolsos repetidos pra sempre.
  // Fix: uma consulta `.eq()` parametrizada por sinal (sem interpolação em
  // filtro nenhum) em vez de um único `.or()` construído por concatenação.
  // Conta a UNIÃO de linhas que batem em QUALQUER sinal (mesma semântica do
  // `.or()` original) — busca os ids por sinal e deduplica num Set, em vez
  // de somar/tirar máximo de contagens isoladas (que sub-contaria linhas
  // que só batem por um sinal cada).
  let crossSignalRefundCount = 0
  // deno-lint-ignore no-explicit-any
  const crossSignalQueries: Promise<{ data: { id: string }[] | null; error: any }>[] = []
  if (cardFingerprint) crossSignalQueries.push(Promise.resolve(supabase.from('subscription_refunds').select('id').eq('card_fingerprint', cardFingerprint)))
  if (billingEmail) crossSignalQueries.push(Promise.resolve(supabase.from('subscription_refunds').select('id').eq('billing_email', billingEmail)))
  if (accountEmail) crossSignalQueries.push(Promise.resolve(supabase.from('subscription_refunds').select('id').eq('account_email', accountEmail)))
  if (ipAddress) crossSignalQueries.push(Promise.resolve(supabase.from('subscription_refunds').select('id').eq('ip_address', ipAddress)))
  if (crossSignalQueries.length > 0) {
    const results = await Promise.all(crossSignalQueries)
    const matchedIds = new Set<string>()
    for (const r of results) {
      if (r.error) {
        console.error('[cancel-subscription] erro ao checar sinal cross-org de reembolso:', r.error)
        continue
      }
      for (const row of r.data ?? []) matchedIds.add(row.id)
    }
    crossSignalRefundCount = matchedIds.size
  }
  const priorRefundCount = Math.max(orgRefundCount ?? 0, crossSignalRefundCount)

  const { data: orgRow } = await supabase
    .from('organizations')
    .select('refund_exceptions_granted, leads_used, leads_limit, whatsapp_campaigns_used, whatsapp_campaign_limit')
    .eq('id', profile.org_id)
    .single()

  const allowedFreeRefunds = 1 + (orgRow?.refund_exceptions_granted ?? 0)
  const isReincident = priorRefundCount >= allowedFreeRefunds

  if (isReincident) {
    try {
      await stripe.subscriptions.update(subscription.stripe_subscription_id, { cancel_at_period_end: true })
    } catch (updateErr) {
      await supabase.from('subscriptions')
        .update({ status: originalStatus })
        .eq('org_id', profile.org_id)
        .eq('status', 'canceling')
      await logError(supabase, { functionName: 'cancel-subscription', error: updateErr, orgId: profile.org_id })
      console.error('[cancel-subscription] erro ao agendar cancelamento (reincidente) — lock revertido:', updateErr)
      return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
    }

    await supabase.from('subscriptions').update({
      status: originalStatus,
      cancel_at_period_end: true,
      last_cancel_refund_amount_cents: 0,
      last_cancel_refund_reason: 'reincident',
    }).eq('org_id', profile.org_id)

    await supabase.rpc('log_org_event', {
      p_org_id:      profile.org_id,
      p_actor_id:    user.id,
      p_event_type:  'subscription_cancel_requested',
      p_entity_name: 'Assinatura',
      p_metadata:    { reason: 'reincident', refund_amount_cents: 0, prior_refund_count: priorRefundCount },
    })

    return json({
      canceled: false,
      scheduled: true,
      cancel_at: new Date(periodEnd).toISOString(),
      refund_amount_cents: 0,
      refund_amount_brl: 0,
      refund_id: null,
      days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
      reason: 'reincident',
    })
  }

  // ── Regra 2: janela mínima de 2 dias ──────────────────────────────────────
  const daysSinceCycleStart = (now - periodStart) / (1000 * 60 * 60 * 24)
  const withinMinWindow = daysSinceCycleStart < MIN_WINDOW_DAYS

  // ── Regra 3: fórmula tempo × uso — o que for mais restritivo (só fora da janela) ──
  let finalFraction = 0
  if (!withinMinWindow) {
    const leadsLimit = orgRow?.leads_limit ?? 0
    const leadsUsed = orgRow?.leads_used ?? 0
    const waLimit = orgRow?.whatsapp_campaign_limit ?? 0
    const waUsed = orgRow?.whatsapp_campaigns_used ?? 0
    const leadsFraction = leadsLimit > 0 ? leadsUsed / leadsLimit : 0
    const waFraction = waLimit > 0 ? waUsed / waLimit : 0
    const usageFraction = Math.max(leadsFraction, waFraction)
    const quotaAvailFraction = Math.max(0, 1 - usageFraction)
    finalFraction = Math.min(timeFraction, quotaAvailFraction)
  }

  const refundAmountCents = Math.round(amountPaid * finalFraction)

  // ── Passo 1: cancela no Stripe (operação crítica, reversível se falhar) ──────
  // Achado HIGH H2 (auditoria 2026-10-02, mesmo achado do change-plan):
  // cancelar sem invoice_now DESCARTA qualquer item de fatura pendente ainda
  // não cobrado (ex.: proração de um upgrade anterior que ainda não entrou
  // numa fatura regular) -- o cliente ficaria com o benefício já usado sem
  // nunca pagar por ele. invoice_now:true fatura e cobra esse valor pendente
  // como parte do próprio cancelamento.
  try {
    await stripe.subscriptions.cancel(subscription.stripe_subscription_id, { invoice_now: true })
  } catch (cancelErr) {
    await supabase.from('subscriptions')
      .update({ status: originalStatus })
      .eq('org_id', profile.org_id)
      .eq('status', 'canceling')
    await logError(supabase, { functionName: 'cancel-subscription', error: cancelErr, orgId: profile.org_id })
    console.error('[cancel-subscription] erro ao cancelar no Stripe — lock revertido:', cancelErr)
    return json({ error: 'Erro ao processar cancelamento. Tente novamente.' }, 500)
  }

  // ── Passo 2: reserva atômica + emite reembolso (best-effort — não reverte o cancel) ──
  // O check de reincidência lá em cima (priorRefundCount) é só a decisão de
  // QUAL branch seguir (agendar pro fim do ciclo vs. seguir o fluxo normal) —
  // é só uma leitura, sem lock, então duas orgs diferentes compartilhando o
  // mesmo cartão e cancelando quase ao mesmo tempo poderiam as duas ler "0
  // reembolsos prévios" antes de qualquer uma escrever. claim_refund_slot
  // fecha essa corrida de verdade: pg_advisory_xact_lock no cartão (ou no
  // org_id, sem cartão) serializa qualquer chamada concorrente pro mesmo
  // cartão/org, e reserva a vaga com uma linha placeholder ANTES de chamar a
  // Stripe — a segunda chamada concorrente recebe null e não reembolsa.
  const REFUND_SOURCE_TAG = 'cancel_subscription_anti_abuse'
  let refundId: string | null = null
  let lateReason: 'reincident' | 'refund_failed' | null = null
  if (refundAmountCents > 0 && paymentIntentId) {
    const { data: claimId, error: claimErr } = await supabase.rpc('claim_refund_slot', {
      p_org_id: profile.org_id,
      p_card_fingerprint: cardFingerprint,
      p_stripe_customer_id: subscription.stripe_customer_id,
      p_billing_email: billingEmail,
      p_account_email: accountEmail,
      p_ip_address: ipAddress,
    })
    if (claimErr) {
      console.error('[cancel-subscription] erro ao reservar vaga de reembolso:', claimErr)
      lateReason = 'refund_failed'
    } else if (!claimId) {
      console.warn('[cancel-subscription] vaga de reembolso já reservada por corrida concorrente — sem reembolso', {
        org_id: profile.org_id, card_fingerprint: cardFingerprint,
      })
      lateReason = 'reincident'
    } else {
      try {
        // Só reaproveita um reembolso existente na Stripe se ele foi criado por
        // ESTA lógica (metadata.source) — nunca reaproveita um reembolso não
        // relacionado (ex.: reembolso manual de suporte no mesmo payment_intent).
        const existingRefunds = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 10 })
        const ours = existingRefunds.data.find((r: Stripe.Refund) => r.metadata?.source === REFUND_SOURCE_TAG)
        if (ours) {
          refundId = ours.id
        } else {
          const refund = await stripe.refunds.create(
            {
              payment_intent: paymentIntentId,
              amount: refundAmountCents,
              reason: 'requested_by_customer',
              metadata: { source: REFUND_SOURCE_TAG },
            },
            { idempotencyKey: `refund-${paymentIntentId}-${stripeSub.current_period_start}` },
          )
          refundId = refund.id
        }
        await supabase.from('subscription_refunds')
          .update({ refund_amount_cents: refundAmountCents, stripe_refund_id: refundId })
          .eq('id', claimId)
      } catch (refundErr) {
        await logError(supabase, { functionName: 'cancel-subscription', error: refundErr, orgId: profile.org_id })
        console.error('[cancel-subscription] reembolso falhou após cancelamento confirmado — vaga liberada:', refundErr)
        await supabase.from('subscription_refunds').delete().eq('id', claimId)
        lateReason = 'refund_failed'
      }
    }
  } else if (refundAmountCents > 0 && !paymentIntentId) {
    console.warn('[cancel-subscription] reembolso calculado mas paymentIntentId ausente', {
      org_id: profile.org_id,
      refundAmountCents,
      stripe_subscription_id: subscription.stripe_subscription_id,
    })
    lateReason = 'refund_failed'
  }

  const processedRefundCents = refundId ? refundAmountCents : 0
  const finalReason: 'minimum_window' | 'no_refund_due' | 'reincident' | 'refund_failed' | null =
    lateReason ?? (withinMinWindow ? 'minimum_window' : (processedRefundCents === 0 ? 'no_refund_due' : null))

  // O webhook customer.subscription.deleted vai atualizar o banco automaticamente,
  // mas atualizamos o status aqui também para resposta imediata no frontend
  await supabase.from('subscriptions').update({
    status: 'canceled',
    grace_period_end: null,
    cancel_at_period_end: false,
    last_cancel_refund_amount_cents: processedRefundCents,
    last_cancel_refund_reason: finalReason,
  }).eq('org_id', profile.org_id)

  await supabase.from('organizations').update({
    plan: 'basico',
    leads_limit: PLAN_LIMITS['basico'],
  }).eq('id', profile.org_id)

  await supabase.rpc('log_org_event', {
    p_org_id:      profile.org_id,
    p_actor_id:    user.id,
    p_event_type:  'subscription_cancel_requested',
    p_entity_name: 'Assinatura',
    p_metadata:    { reason: finalReason, refund_amount_cents: processedRefundCents, prior_refund_count: priorRefundCount },
  })

  return json({
    canceled: true,
    refund_amount_cents: processedRefundCents,
    refund_amount_brl: processedRefundCents / 100,
    refund_id: refundId,
    days_remaining: Math.ceil(remainingMs / (1000 * 60 * 60 * 24)),
    reason: finalReason,
  })
})
