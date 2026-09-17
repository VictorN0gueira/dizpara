// Edge Function chamada manualmente pelo superadmin (JWT + is_platform_admin,
// nao CRON_SECRET) — carga historica completa de faturas pagas, rodada uma
// vez pra popular /admin/financeiro antes do cron diario ter acumulado
// historico proprio. Depois de ingerir, chama a RPC que reconstroi
// billing_daily_snapshot a partir do periodo de cada fatura (migration 497).
//
// Duplica DE PROPOSITO a logica de ingestao de fatura da Task 8
// (billing-snapshot/ingestRecentInvoices) em vez de importar — ainda nao
// extraida pra modulo compartilhado porque o volume e pequeno o suficiente
// (poucos clientes) pra nao justificar um 3o modulo so pra isso; se o
// volume crescer, considerar mover pra _shared/billing-ingest.ts.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { requireAdmin, jsonResponse, corsHeaders, AdminAuthError, auditLog } from '../_shared/admin-auth.ts'
import { logError } from '../_shared/log-error.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'

const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? ''

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status, req)
    return jsonResponse({ error: 'Erro de autenticação' }, 500, req)
  }

  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })
  let invoiceCount = 0
  let startingAfter: string | undefined
  // Declarada fora do try: se falhar no meio, o catch precisa saber até onde
  // chegou (mesmo padrão de billing-snapshot/index.ts) — sem isso o log só
  // tinha a mensagem de erro, sem dizer se falhou ingerindo faturas ou
  // rodando a RPC de reconstrução do snapshot.
  let step = 'ingestInvoices'

  try {
    do {
      const page = await stripe.invoices.list({
        status: 'paid',
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })
      for (const invoice of page.data) {
        if (!invoice.id || invoice.amount_paid <= 0) continue
        const chargeId = typeof invoice.charge === 'string' ? invoice.charge : invoice.charge?.id
        let feeCents: number | null = null
        let paymentMethodType: string | null = null
        let paymentMethodBrand: string | null = null
        if (chargeId) {
          try {
            const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] })
            const bt = charge.balance_transaction
            feeCents = typeof bt === 'object' && bt !== null ? bt.fee : null
            const pmd = charge.payment_method_details
            paymentMethodType = pmd?.type ?? null
            paymentMethodBrand = pmd?.type === 'card' ? (pmd.card?.brand ?? null) : null
          } catch { /* segue sem taxa — melhor registrar a receita sem fee do que perder a fatura inteira */ }
        }

        const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id ?? null
        const custId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null

        let orgId: string | null = null
        if (subId) {
          const { data } = await ctx.adminClient.from('subscriptions').select('org_id').eq('stripe_subscription_id', subId).maybeSingle()
          orgId = (data as { org_id: string } | null)?.org_id ?? null
        }
        if (!orgId && custId) {
          const { data } = await ctx.adminClient.from('subscriptions').select('org_id').eq('stripe_customer_id', custId).maybeSingle()
          orgId = (data as { org_id: string } | null)?.org_id ?? null
        }

        const line = invoice.lines.data[0]
        const priceId = line?.price?.id
        const plan = priceId ? (PRICE_TO_PLAN[priceId] ?? null) : null
        const periodStart = line?.period?.start ? new Date(line.period.start * 1000) : null
        const periodEnd = line?.period?.end ? new Date(line.period.end * 1000) : null
        const mrrNormalized = periodStart && periodEnd
          ? Math.round((invoice.amount_paid * 30) / Math.max(1, (periodEnd.getTime() - periodStart.getTime()) / 86_400_000))
          : invoice.amount_paid

        await ctx.adminClient.from('billing_invoices').upsert({
          stripe_invoice_id: invoice.id,
          org_id: orgId,
          stripe_customer_id: custId,
          stripe_subscription_id: subId,
          amount_paid_cents: invoice.amount_paid,
          fee_cents: feeCents,
          payment_method_type: paymentMethodType,
          payment_method_brand: paymentMethodBrand,
          currency: invoice.currency,
          billing_reason: invoice.billing_reason ?? null,
          plan,
          mrr_cents_normalized: mrrNormalized,
          period_start: periodStart?.toISOString() ?? null,
          period_end: periodEnd?.toISOString() ?? null,
          paid_at: invoice.status_transitions?.paid_at
            ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
            : new Date(invoice.created * 1000).toISOString(),
        }, { onConflict: 'stripe_invoice_id' })
        invoiceCount++
      }
      startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
      if (page.data.length === 0) break
    } while (startingAfter)

    step = 'runBackfillRpc'
    const { data: snapshotRows, error: rpcError } = await ctx.adminClient.rpc('admin_backfill_snapshot_from_invoices')
    if (rpcError) throw rpcError

    await auditLog(ctx, {
      action: 'billing_backfill_run',
      metadata: { invoices_ingested: invoiceCount, snapshot_rows_inserted: snapshotRows },
    })

    return jsonResponse({ ok: true, invoices_ingested: invoiceCount, snapshot_rows_inserted: snapshotRows }, 200, req)
  } catch (e) {
    await logError(ctx.adminClient, {
      functionName: 'billing-backfill',
      error: e,
      severity: 'error',
      context: { step, invoices_ingested_before_failure: invoiceCount, admin_id: ctx.adminId },
    })
    try {
      await auditLog(ctx, {
        action: 'billing_backfill_run',
        metadata: {
          success: false,
          step,
          invoices_ingested_before_failure: invoiceCount,
          error: e instanceof Error ? e.message : String(e),
        },
      })
    } catch {
      // auditLog dá throw por design se a própria inserção de audit falhar
      // (ver admin-auth.ts) — não deixamos isso mascarar a resposta de erro
      // real; o logError acima já garante rastro em platform_error_log
      // mesmo que este também falhe.
    }
    console.error('[billing-backfill]', step, e)
    return jsonResponse({
      error: e instanceof Error ? e.message : 'Erro desconhecido',
      step,
      invoices_ingested_before_failure: invoiceCount,
    }, 502, req)
  }
})
