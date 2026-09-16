// Normalização de valores de assinatura/fatura pra MRR mensal. Extraído de
// admin-stripe-mrr/index.ts (só existia lá) pra ser reusado pelo cron de
// snapshot diário (billing-snapshot) e pelo backfill de histórico
// (billing-backfill) sem duplicar a conta em 3 lugares — ver
// docs/superpowers/specs/2026-09-16-superadmin-financeiro-design.md.

export type StripeInterval = 'day' | 'week' | 'month' | 'year'

// Mesma lógica que já rodava em produção dentro de admin-stripe-mrr — só
// extraída, comportamento idêntico.
export function normalizeToMonthlyCents(
  unitAmountCents: number,
  quantity: number,
  interval: StripeInterval,
  intervalCount: number,
): number {
  const total = unitAmountCents * quantity
  if (interval === 'year') return Math.round(total / 12)
  if (interval === 'week') return Math.round((total * 52) / 12)
  if (interval === 'day') return Math.round((total * 365) / 12)
  // month — guard explícito (não só `|| 1`): intervalCount <= 0 nunca deveria
  // acontecer (a Stripe sempre manda um inteiro positivo), mas um `-1 || 1`
  // não pegaria negativo (só 0/NaN/'' são falsy em JS) e produziria MRR
  // negativo em silêncio se algum chamador futuro passar dado corrompido.
  return Math.round(total / (intervalCount > 0 ? intervalCount : 1))
}

// Normaliza uma fatura PAGA pra mensal usando a duração real do período
// cobrado (period_end - period_start), sem depender de conhecer o preço nem
// o interval declarado em lugar nenhum. Usado pro backfill de
// billing_daily_snapshot a partir de billing_invoices, onde só temos o
// valor pago e as datas do período, não o Price ID original.
export function normalizeInvoiceToMonthlyCents(
  amountPaidCents: number,
  periodStart: Date,
  periodEnd: Date,
): number {
  const days = (periodEnd.getTime() - periodStart.getTime()) / (1000 * 60 * 60 * 24)
  // days < 1 (não só <= 0): período de poucas horas também não é "1 dia de
  // assinatura" — normalizar isso pra mensal explode o valor (uma fatura de
  // R$5 com período de 1h viraria ~R$3.600/mês). Faturas de proração (troca
  // de plano no meio do ciclo) têm período curto por natureza — cai no
  // fallback do valor bruto em vez de inventar uma proporção sem sentido.
  if (!Number.isFinite(days) || days < 1) return amountPaidCents
  return Math.round((amountPaidCents * 30) / days)
}
