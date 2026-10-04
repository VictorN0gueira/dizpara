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
//   2. subscriptionsToCancel: a assinatura antiga em atraso continua viva no Stripe e voltaria a
//      cobrar (cobrança em dobro). Decidido pelo que EXISTE NO STRIPE para o cliente, NUNCA pela
//      linha do banco: o Stripe reentrega o evento quando respondemos 500, e na reentrega a linha
//      já aponta para a nova, então decidir por ela deixaria a antiga viva para sempre. Listando
//      o Stripe, a operação é idempotente (depois de cancelar, a antiga já não está em atraso).
//
// Falha fechada: status desconhecido ou ausente não zera nem cancela nada.
// Módulo separado do index.ts (que roda Deno.serve ao ser importado) pra poder ser testado.

// Mesmo conjunto de org_cycle_frozen() no banco (migration 590).
const FROZEN_STATUSES = new Set(['past_due', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'canceling', 'canceled'])
const CANCELABLE_STATUSES = new Set(['past_due', 'unpaid'])

export interface ReplacementPlan {
  resetCycle: boolean
}

export function planReplacement(prev: { status?: string | null } | null | undefined): ReplacementPlan {
  return { resetCycle: !!prev && FROZEN_STATUSES.has(prev.status ?? '') }
}

export function subscriptionsToCancel(
  customerSubscriptions: ReadonlyArray<{ id?: unknown; status?: unknown } | null | undefined> | null | undefined,
  newSubscriptionId: string,
): string[] {
  if (!Array.isArray(customerSubscriptions)) return []
  const ids: string[] = []
  for (const s of customerSubscriptions) {
    if (!s || typeof s !== 'object') continue
    const { id, status } = s
    if (typeof id !== 'string' || !id.startsWith('sub_') || id === newSubscriptionId) continue
    if (typeof status === 'string' && CANCELABLE_STATUSES.has(status)) ids.push(id)
  }
  return ids
}
