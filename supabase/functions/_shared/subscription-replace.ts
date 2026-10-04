// O que o stripe-webhook faz quando um Checkout de assinatura é pago por uma org que JÁ tinha
// uma linha em `subscriptions` (regra do dono, 2026-10-04: quem está em atraso compra outro
// plano, com cartão novo, e o plano novo vale na hora, seja upgrade ou downgrade).
//
// activateSubscriptionFromCheckoutSession faz upsert por org_id: a linha passa a apontar para a
// assinatura NOVA. Duas decisões, separadas de propósito:
//
//   1. planReplacement: o pagamento foi identificado, então o ciclo de cota congelado
//      (migration 590) é zerado. Decidido pela linha ANTERIOR do banco, ANTES do upsert (depois
//      dele a linha já é a nova e 'active'). Vale para todo estado congelado; primeira compra e
//      org ativa/trial não zeram.
//
//   2. planRetirement: a assinatura antiga continua viva no Stripe e voltaria a
//      cobrar (cobrança em dobro). Decidido pelo que EXISTE NO STRIPE para o cliente, NUNCA pela
//      linha do banco: o Stripe reentrega o evento quando respondemos 500, e na reentrega a linha
//      já aponta para a nova, então decidir por ela deixaria a antiga viva para sempre. Listando
//      o Stripe, a operação é idempotente (depois de cancelar, a antiga já não está em atraso).
//
// Falha fechada: status desconhecido ou ausente não zera nem cancela nada.
// Módulo separado do index.ts (que roda Deno.serve ao ser importado) pra poder ser testado.
//
// Cada org tem UM customer no Stripe (subscriptions.stripe_customer_id é UNIQUE) e UM plano; pacotes
// extras são pagamentos avulsos, não assinaturas. Então toda OUTRA assinatura viva do customer é
// duplicata da que acabou de ser paga:
//   - em atraso/nunca paga (past_due, unpaid, incomplete): cancelar AGORA, sem cobrar e sem proração;
//   - já PAGA (active, trialing): acontece quando o cliente abriu o Checkout em atraso, depois pagou a
//     antiga (Pagar agora/portal) e concluiu o Checkout. Cancelar agora perderia dias que ele pagou;
//     deixar viva cobraria em dobro todo mês. Encerra ao FIM do período já pago (sem reembolso, sem
//     nova cobrança).

// Mesmo conjunto de org_cycle_frozen() no banco (migration 590).
const FROZEN_STATUSES = new Set(['past_due', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'canceling', 'canceled'])
const CANCEL_NOW_STATUSES = new Set(['past_due', 'unpaid', 'incomplete'])
const CANCEL_AT_PERIOD_END_STATUSES = new Set(['active', 'trialing'])

export interface ReplacementPlan {
  resetCycle: boolean
}

export function planReplacement(prev: { status?: string | null } | null | undefined): ReplacementPlan {
  return { resetCycle: !!prev && FROZEN_STATUSES.has(prev.status ?? '') }
}

export interface RetirementPlan {
  cancelNow: string[]
  cancelAtPeriodEnd: string[]
}

export function planRetirement(
  customerSubscriptions: ReadonlyArray<{ id?: unknown; status?: unknown; cancel_at_period_end?: unknown } | null | undefined> | null | undefined,
  newSubscriptionId: string,
): RetirementPlan {
  const plan: RetirementPlan = { cancelNow: [], cancelAtPeriodEnd: [] }
  if (!Array.isArray(customerSubscriptions)) return plan
  for (const s of customerSubscriptions) {
    if (!s || typeof s !== 'object') continue
    const { id, status, cancel_at_period_end } = s
    if (typeof id !== 'string' || !id.startsWith('sub_') || id === newSubscriptionId) continue
    if (typeof status !== 'string') continue
    if (CANCEL_NOW_STATUSES.has(status)) plan.cancelNow.push(id)
    else if (CANCEL_AT_PERIOD_END_STATUSES.has(status) && cancel_at_period_end !== true) plan.cancelAtPeriodEnd.push(id)
  }
  return plan
}
