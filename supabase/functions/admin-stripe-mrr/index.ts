// Edge Function: agregados financeiros via Stripe API.
// Não replica valores no banco — sempre consulta a Stripe pra evitar drift.
// Cache no React Query (1 min) limita custo de chamadas.
//
// 2026-09-16: classificação de plano trocada de substring do price.nickname
// (frágil — caía em 'outro' se o apelido não contivesse a palavra certa) pro
// PRICE_TO_PLAN compartilhado. trialing_count ganhou paginação (travava em
// 100). canceled_last_30d foi REMOVIDO — media created_at da assinatura
// (data de CRIAÇÃO), não a data do cancelamento, respondendo a pergunta
// errada; a partir de agora churn real vem do snapshot diário
// (admin_revenue_overview, ver migration 497).

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError } from '../_shared/admin-auth.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { normalizeToMonthlyCents, type StripeInterval } from '../_shared/mrr.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY')

interface PlanBreakdown { count: number; mrr_cents: number }

interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, PlanBreakdown>
  trialing_count: number
  generated_at: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })

  try {
    await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  if (!STRIPE_KEY) {
    return jsonResponse({
      error: 'STRIPE_SECRET_KEY não configurada nas secrets da Edge Function',
    }, 500, req)
  }

  // Mesma versão usada com sucesso pelo stripe-webhook. Versões inválidas/inexistentes
  // fazem o SDK rejeitar com erro genérico que é difícil de diagnosticar.
  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })

  const snapshot: MrrSnapshot = {
    mrr_total_cents: 0,
    active_count: 0,
    by_plan: {},
    trialing_count: 0,
    generated_at: new Date().toISOString(),
  }

  try {
    // ─── Subs ativas (com paginação) ─────────────────────────────────────────
    let starting_after: string | undefined
    do {
      const page: Stripe.ApiList<Stripe.Subscription> = await stripe.subscriptions.list({
        status: 'active',
        limit: 100,
        ...(starting_after ? { starting_after } : {}),
      })

      for (const sub of page.data) {
        snapshot.active_count++
        for (const item of sub.items.data) {
          const price = item.price
          const unit = price.unit_amount ?? 0
          const qty = item.quantity ?? 1
          const interval = (price.recurring?.interval ?? 'month') as StripeInterval
          const intervalCount = price.recurring?.interval_count ?? 1
          const monthly = normalizeToMonthlyCents(unit, qty, interval, intervalCount)
          snapshot.mrr_total_cents += monthly

          const planKey = PRICE_TO_PLAN[price.id] ?? 'outro'
          snapshot.by_plan[planKey] ??= { count: 0, mrr_cents: 0 }
          snapshot.by_plan[planKey].count++
          snapshot.by_plan[planKey].mrr_cents += monthly
        }
      }
      starting_after = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      // Safety: limita iterações em caso de bug com has_more
      if (page.data.length === 0) break
    } while (starting_after)

    // ─── Trialing count (com paginação — antes travava em 100) ─────────────────
    let trialingAfter: string | undefined
    do {
      const page = await stripe.subscriptions.list({
        status: 'trialing',
        limit: 100,
        ...(trialingAfter ? { starting_after: trialingAfter } : {}),
      })
      snapshot.trialing_count += page.data.length
      trialingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      // Safety: limita iterações em caso de bug com has_more
      if (page.data.length === 0) break
    } while (trialingAfter)

    return jsonResponse(snapshot, 200, req)
  } catch (e) {
    // Mensagem detalhada — frontend exibe pro admin
    const stripeErr = e as { type?: string; message?: string; code?: string }
    const msg = stripeErr.type
      ? `Stripe ${stripeErr.type}${stripeErr.code ? `/${stripeErr.code}` : ''}: ${stripeErr.message}`
      : e instanceof Error ? e.message : 'Erro Stripe desconhecido'
    console.error('[admin-stripe-mrr]', msg, e)
    return jsonResponse({ error: msg }, 502, req)
  }
})
