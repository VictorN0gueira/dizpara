// Gates de dinheiro do stripe-webhook, extraídos como funções puras pra
// serem testáveis sem mockar Stripe/Supabase (o handler em si roda em
// Deno.serve e não pode ser importado direto num teste).
//
// Bug que motivou a extração (auditoria Fase 0.1, 2026-07-28): o webhook
// concedia plano pago / creditava top-up de leads e IA a partir de
// checkout.session.completed sem checar se o pagamento tinha de fato sido
// confirmado. Em métodos assíncronos (Pix, boleto), esse evento chega com
// o pagamento ainda pendente — o boleto foi só GERADO, não pago. Sem o gate
// abaixo, o produto era liberado na hora e nunca revogado se o pagamento
// nunca caísse.

/** Status de payment_status de um Stripe.Checkout.Session. */
export type CheckoutPaymentStatus = 'paid' | 'unpaid' | 'no_payment_required'

/** Status de uma Stripe.Subscription relevantes aqui. */
export type StripeSubscriptionStatus =
  | 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete'
  | 'incomplete_expired' | 'unpaid' | 'paused'

// Só libera plano/crédito quando o Checkout Session já foi efetivamente
// pago. 'unpaid' cobre tanto cartão recusado quanto Pix/boleto ainda não
// confirmado — nos dois casos, nada deve ser concedido agora.
export function isCheckoutSessionPaid(paymentStatus: CheckoutPaymentStatus | string): boolean {
  return paymentStatus === 'paid'
}

// Mesmo com o pagamento confirmado, só concede acesso pago se a subscription
// no Stripe está num status utilizável — payment_status='paid' não implica
// sub.status='active' (pode ter sido cancelada/incompleta por outro motivo
// entre a criação da sessão e a confirmação do pagamento).
export function isActivatableSubscriptionStatus(status: StripeSubscriptionStatus | string): boolean {
  return status === 'active' || status === 'trialing'
}
