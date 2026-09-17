// Edge Function de cron: roda 1x/dia (05:10 UTC, via trigger_billing_snapshot
// no Postgres — migration 498). Autenticação: Bearer CRON_SECRET, o MESMO
// segredo compartilhado usado por run-radar-scans e generate-blog-post —
// nunca SERVICE_KEY (qualquer detentor do service role não pode acionar
// isso arbitrariamente). Ver
// docs/superpowers/plans/2026-09-16-superadmin-financeiro-plan.md.
//
// Três passos na mesma função porque dependem da mesma sessão Stripe e
// devem falhar/logar juntos: câmbio do dia → snapshot de assinaturas →
// ingestão incremental de faturas pagas.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { PRICE_TO_PLAN } from '../_shared/stripe-prices.ts'
import { normalizeToMonthlyCents, type StripeInterval } from '../_shared/mrr.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? ''

function todayIso(): string {
  return new Date().toISOString().slice(0, 10) // YYYY-MM-DD, UTC
}

// PTAX (Banco Central, olinda.bcb.gov.br) — aberta, sem chave. Formato de
// data exigido pela API: MM-DD-YYYY. Fim de semana/feriado devolve
// value: [] (confirmado ao vivo em 2026-09-16, não é suposição).
async function fetchPtaxRate(dateIso: string): Promise<number | null> {
  const [y, m, d] = dateIso.split('-')
  const ptaxDate = `${m}-${d}-${y}`
  const url = `https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoDolarDia(dataCotacao='${ptaxDate}')?$format=json`
  const res = await fetch(url)
  if (!res.ok) return null
  const body = await res.json().catch(() => null) as { value?: Array<{ cotacaoVenda: number }> } | null
  const rate = body?.value?.[0]?.cotacaoVenda
  return typeof rate === 'number' ? rate : null
}

// any: mesmo motivo documentado em collect-leads/index.ts (svcClient) e
// log-error.ts — ReturnType<typeof createClient> resolve pra um generic
// incompatível com o client de fato criado (esm.sh não fixa a versão exata
// do supabase-js), gerando falsos TS2345/TS2353 ("never") em toda chamada
// .from()/.upsert(). Confirmado ao vivo: o mesmo padrão já causa 82 desses
// erros em flow-processor/index.ts (em produção) — pré-existente, não é bug
// introduzido aqui.
// deno-lint-ignore no-explicit-any
async function ensureFxRate(supabase: any, dateIso: string): Promise<number> {
  const real = await fetchPtaxRate(dateIso)
  if (real !== null) {
    await supabase.from('fx_rates_daily').upsert(
      { rate_date: dateIso, usd_brl: real, source: 'ptax' },
      { onConflict: 'rate_date' },
    )
    return real
  }
  // Fim de semana/feriado/falha: repete a última cotação conhecida.
  const { data: last } = await supabase
    .from('fx_rates_daily')
    .select('usd_brl')
    .order('rate_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  const fallback = (last as { usd_brl: number } | null)?.usd_brl ?? 5.0
  await supabase.from('fx_rates_daily').upsert(
    { rate_date: dateIso, usd_brl: fallback, source: 'fallback_anterior' },
    { onConflict: 'rate_date' },
  )
  return fallback
}

// deno-lint-ignore no-explicit-any
async function snapshotSubscriptions(supabase: any, stripe: Stripe, dateIso: string) {
  // 1) Mapa de TODAS as assinaturas Stripe (qualquer status), por id.
  const byStripeId = new Map<string, { plan: string; mrr_cents: number; status: string }>()
  let startingAfter: string | undefined
  do {
    const page = await stripe.subscriptions.list({
      status: 'all',
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    for (const sub of page.data) {
      const item = sub.items.data[0]
      if (!item) continue
      const unit = item.price.unit_amount ?? 0
      const qty = item.quantity ?? 1
      const interval = (item.price.recurring?.interval ?? 'month') as StripeInterval
      const intervalCount = item.price.recurring?.interval_count ?? 1
      const mrr = normalizeToMonthlyCents(unit, qty, interval, intervalCount)
      const plan = PRICE_TO_PLAN[item.price.id] ?? 'outro'
      byStripeId.set(sub.id, { plan, mrr_cents: mrr, status: sub.status })
    }
    startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
    if (page.data.length === 0) break
  } while (startingAfter)

  // 2) Nossa tabela `subscriptions` é a fonte da verdade de org↔assinatura —
  // inclui admin_trial_*/admin_grant_* que nunca existiram na Stripe.
  // Paginado (não confia no default de max_rows do PostgREST — hoje 1000,
  // supabase/config.toml). Sem isso, passar de 1000 orgs cortaria o
  // snapshot em silêncio: orgs_snapshotted reportaria sucesso parcial como
  // se fosse total.
  const PAGE_SIZE = 1000
  const ourSubs: { org_id: string; stripe_subscription_id: string | null; plan: string; status: string }[] = []
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('subscriptions')
      .select('org_id, stripe_subscription_id, plan, status')
      .order('org_id')
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    if (!data || data.length === 0) break
    ourSubs.push(...data)
    if (data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }

  const rows = (ourSubs ?? []).map((s: { org_id: string; stripe_subscription_id: string | null; plan: string; status: string }) => {
    const stripeInfo = s.stripe_subscription_id ? byStripeId.get(s.stripe_subscription_id) : undefined
    const plan = stripeInfo?.plan ?? s.plan
    const mrr_cents = stripeInfo?.mrr_cents ?? 0 // sentinela admin_trial_*/admin_grant_*: não é receita real
    const status = stripeInfo?.status ?? s.status
    return {
      snapshot_date: dateIso,
      org_id: s.org_id,
      stripe_subscription_id: s.stripe_subscription_id,
      plan,
      status,
      mrr_cents,
      currency: 'brl',
      is_paying: (status === 'active' || status === 'past_due') && mrr_cents > 0,
      // Explícito, não só o DEFAULT now() da coluna: o upsert do supabase-js
      // só atualiza no conflito as colunas presentes no payload — sem isso
      // updated_at nunca mudaria depois do primeiro INSERT de cada org.
      updated_at: new Date().toISOString(),
    }
  })

  if (rows.length > 0) {
    const { error: upsertErr } = await supabase
      .from('billing_daily_snapshot')
      .upsert(rows, { onConflict: 'snapshot_date,org_id' })
    if (upsertErr) throw upsertErr
  }
  return rows.length
}

// deno-lint-ignore no-explicit-any
async function ingestRecentInvoices(supabase: any, stripe: Stripe, usdBrl: number) {
  // Janela de 3 dias: cobre reprocessamento seguro (upsert por PK) mesmo se
  // o cron falhar 1-2 execuções seguidas.
  const threeDaysAgo = Math.floor((Date.now() - 3 * 24 * 60 * 60 * 1000) / 1000)
  let count = 0
  let startingAfter: string | undefined
  do {
    const page = await stripe.invoices.list({
      status: 'paid',
      created: { gte: threeDaysAgo },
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
          // charge.payment_method_details já vem no objeto padrão (sem
          // precisar de expand adicional nem chamada extra à API).
          const pmd = charge.payment_method_details
          paymentMethodType = pmd?.type ?? null
          paymentMethodBrand = pmd?.type === 'card' ? (pmd.card?.brand ?? null) : null
        } catch { /* fatura pode não ter charge (ex.: valor zerado/crédito) */ }
      }

      const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id ?? null
      const custId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null

      // Resolve org_id pela nossa tabela subscriptions, nunca por metadata da
      // Stripe (que pode não existir em faturas antigas).
      let orgId: string | null = null
      if (subId) {
        const { data } = await supabase.from('subscriptions').select('org_id').eq('stripe_subscription_id', subId).maybeSingle()
        orgId = (data as { org_id: string } | null)?.org_id ?? null
      }
      if (!orgId && custId) {
        const { data } = await supabase.from('subscriptions').select('org_id').eq('stripe_customer_id', custId).maybeSingle()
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

      await supabase.from('billing_invoices').upsert({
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
      count++
    }
    startingAfter = page.has_more ? page.data[page.data.length - 1]?.id : undefined
    if (page.data.length === 0) break
  } while (startingAfter)
  void usdBrl // câmbio já foi gravado por ensureFxRate; a conversão pra BRL acontece na leitura (RPCs), não na ingestão.
  return count
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const auth = req.headers.get('Authorization') ?? ''
  if (auth !== `Bearer ${CRON_SECRET}` || !CRON_SECRET) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const stripe = new Stripe(STRIPE_KEY, { apiVersion: '2024-11-20.acacia' })
  const dateIso = todayIso()

  // Declaradas fora do try: se um passo falhar no meio, o catch precisa
  // saber até onde chegou pra registrar contexto útil no platform_error_log
  // -- achado real da revisão de qualidade: sem isso, o log só tinha a
  // mensagem de erro, sem dizer qual dos 3 passos falhou nem quanto já
  // tinha sido processado (o snapshot do passo 2 pode já ter sido gravado
  // com sucesso mesmo que o passo 3 falhe).
  let step = 'ensureFxRate'
  let rate: number | null = null
  let snapshotCount = 0
  let invoiceCount = 0

  try {
    rate = await ensureFxRate(supabase, dateIso)
    step = 'snapshotSubscriptions'
    snapshotCount = await snapshotSubscriptions(supabase, stripe, dateIso)
    step = 'ingestRecentInvoices'
    invoiceCount = await ingestRecentInvoices(supabase, stripe, rate)

    return new Response(JSON.stringify({
      ok: true, date: dateIso, usd_brl: rate, orgs_snapshotted: snapshotCount, invoices_ingested: invoiceCount,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (e) {
    await logError(supabase, {
      functionName: 'billing-snapshot',
      error: e,
      severity: 'error',
      context: { step, date: dateIso, usd_brl: rate, orgs_snapshotted: snapshotCount, invoices_ingested_before_failure: invoiceCount },
    })
    console.error('[billing-snapshot]', step, e)
    return new Response(JSON.stringify({
      error: e instanceof Error ? e.message : 'Erro desconhecido',
      step, orgs_snapshotted: snapshotCount, invoices_ingested_before_failure: invoiceCount,
    }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
