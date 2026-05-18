// Edge Function: agregados financeiros via Stripe API.
// Não replica valores no banco — sempre consulta a Stripe pra evitar drift.
// Cache no React Query (1 min) limita custo de chamadas.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError } from '../_shared/admin-auth.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY')!

const stripe = new Stripe(STRIPE_KEY, {
  apiVersion: '2024-12-18.acacia',
  httpClient: Stripe.createFetchHttpClient(),
})

interface MrrSnapshot {
  mrr_total_cents: number
  active_count: number
  by_plan: Record<string, { count: number; mrr_cents: number }>
  canceled_last_30d: number
  trialing_count: number
  generated_at: string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })

  try {
    await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status)
    return jsonResponse({ error: 'Erro de autenticação' }, 500)
  }

  try {
    const snapshot: MrrSnapshot = {
      mrr_total_cents: 0,
      active_count: 0,
      by_plan: {},
      canceled_last_30d: 0,
      trialing_count: 0,
      generated_at: new Date().toISOString(),
    }

    // Paginação: pega ativas
    let starting_after: string | undefined
    do {
      const page = await stripe.subscriptions.list({
        status: 'active',
        limit: 100,
        starting_after,
        expand: ['data.items.data.price.product'],
      })
      for (const sub of page.data) {
        snapshot.active_count++
        for (const item of sub.items.data) {
          const price = item.price
          const unit = price.unit_amount ?? 0
          const qty = item.quantity ?? 1
          const monthly = price.recurring?.interval === 'year'
            ? Math.round((unit * qty) / 12)
            : unit * qty
          snapshot.mrr_total_cents += monthly

          const product = price.product as Stripe.Product
          const nick = (price.nickname ?? product.name ?? 'unknown').toLowerCase()
          const planKey = nick.includes('business') ? 'business'
                        : nick.includes('pro')      ? 'pro'
                        : nick.includes('inicial')  ? 'inicial'
                        : 'outro'
          snapshot.by_plan[planKey] ??= { count: 0, mrr_cents: 0 }
          snapshot.by_plan[planKey].count++
          snapshot.by_plan[planKey].mrr_cents += monthly
        }
      }
      starting_after = page.has_more ? page.data[page.data.length - 1]?.id : undefined
    } while (starting_after)

    // Trialing count
    const trialing = await stripe.subscriptions.list({ status: 'trialing', limit: 100 })
    snapshot.trialing_count = trialing.data.length

    // Canceled últimos 30d (busca por evento)
    const thirtyDaysAgo = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000)
    const canceled = await stripe.subscriptions.list({
      status: 'canceled',
      limit: 100,
      created: { gte: thirtyDaysAgo },
    })
    snapshot.canceled_last_30d = canceled.data.length

    return jsonResponse(snapshot)
  } catch (e) {
    console.error('[admin-stripe-mrr]', e)
    return jsonResponse({ error: e instanceof Error ? e.message : 'Erro Stripe' }, 500)
  }
})
