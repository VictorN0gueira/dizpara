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
  // month
  return Math.round(total / (intervalCount || 1))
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
  if (!Number.isFinite(days) || days <= 0) return amountPaidCents // período inválido: não inventa proporção
  return Math.round((amountPaidCents * 30) / days)
}
