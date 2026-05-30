// Edge Function: agregados financeiros via Stripe API.
// Não replica valores no banco — sempre consulta a Stripe pra evitar drift.
// Cache no React Query (1 min) limita custo de chamadas.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError } from '../_shared/admin-auth.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY')

interface PlanBreakdown { count: number; mrr_cents: number }

interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, PlanBreakdown>
  canceled_last_30d: number
  trialing_count: number
  generated_at: string
}

function classifyPlan(text: string): string {
  const t = text.toLowerCase()
  if (t.includes('business')) return 'business'
  if (t.includes('pro'))      return 'pro'
  if (t.includes('inicial'))  return 'inicial'
  if (t.includes('basico'))   return 'basico'
  return 'outro'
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
    canceled_last_30d: 0,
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
          // Normaliza pra mensal independente do interval
          const interval = price.recurring?.interval ?? 'month'
          const intervalCount = price.recurring?.interval_count ?? 1
          const monthly =
            interval === 'year'  ? Math.round((unit * qty) / 12) :
            interval === 'week'  ? Math.round((unit * qty * 52) / 12) :
            interval === 'day'   ? Math.round((unit * qty * 365) / 12) :
            /* month */            Math.round((unit * qty) / intervalCount)
          snapshot.mrr_total_cents += monthly

          const planKey = classifyPlan(price.nickname ?? price.id ?? '')
          snapshot.by_plan[planKey] ??= { count: 0, mrr_cents: 0 }
          snapshot.by_plan[planKey].count++
          snapshot.by_plan[planKey].mrr_cents += monthly
        }
      }
      starting_after = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      // Safety: limita iterações em caso de bug com has_more
      if ((page.data.length ?? 0) === 0) break
    } while (starting_after)

    // ─── Trialing count ──────────────────────────────────────────────────────
    const trialing = await stripe.subscriptions.list({ status: 'trialing', limit: 100 })
    snapshot.trialing_count = trialing.data.length

    // ─── Canceled últimos 30d ────────────────────────────────────────────────
    const thirtyDaysAgo = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000)
    const canceled = await stripe.subscriptions.list({
      status: 'canceled',
      limit: 100,
      created: { gte: thirtyDaysAgo },
    })
    snapshot.canceled_last_30d = canceled.data.length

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
