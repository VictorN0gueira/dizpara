// A org já tem uma assinatura Stripe REAL que o Checkout NÃO deve substituir?
//
// Defesa server-side contra cobrança dupla (create-checkout-session): com assinatura em dia,
// mudar de plano é change-plan, nunca um segundo checkout. Bloqueia active, trialing e
// incomplete (3DS pendente: uma assinatura já existe esperando confirmação).
//
// past_due NÃO bloqueia (regra do dono, 2026-10-04): quem está em atraso precisa poder
// escolher qualquer plano com um cartão novo. O Checkout cobra na hora e o stripe-webhook
// substitui a assinatura em atraso pela nova (cancela a antiga sem cobrar, ver
// subscription-replace.ts). Os demais estados (unpaid, canceled, paused...) já podiam assinar.
//
// Sentinelas de admin (admin_trial_*, admin_grant_*) não existem no Stripe: nunca bloqueiam.
// Módulo separado do index.ts (que roda Deno.serve ao ser importado) pra poder ser testado.

const BLOCKING_STATUSES = new Set(['active', 'trialing', 'incomplete'])

export function blocksNewSubscription(
  sub: { stripe_subscription_id?: string | null; status?: string | null } | null | undefined,
): boolean {
  const id = sub?.stripe_subscription_id
  if (!id || id.startsWith('admin_trial_') || id.startsWith('admin_grant_')) return false
  return BLOCKING_STATUSES.has(sub?.status ?? '')
}
