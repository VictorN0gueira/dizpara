// Chaves de deduplicação dos e-mails de cobrança enviados pelo stripe-webhook (`sendBillingEmailOnce`, que grava a chave
// em `stripe_processed_events.event_key` — única: a 2ª tentativa recebe 23505 e não envia).
//
// A do CANCELAMENTO é por ASSINATURA, não por evento. O mesmo cancelamento chega por dois caminhos com ids de evento
// diferentes: o `customer.subscription.deleted` sintético da reconciliação (`evt_reconcile_<sub>_<ts>`, quando o
// webhook real se perdeu) e o `deleted` REAL do Stripe, que pode chegar depois. Uma chave por evento mandava o e-mail
// duas vezes. Também não dá para deduplicar pelo status `canceled`: o `cancel-subscription` já grava `canceled` ANTES
// de o webhook chegar, e isso calaria o e-mail legítimo.

export function cancellationEmailDedupKey(subscriptionId: string): string {
  const id = subscriptionId?.trim()
  // Sem id a chave seria igual para todo cancelamento e calaria os seguintes de todos os clientes.
  if (!id) throw new Error('cancellationEmailDedupKey: subscriptionId vazio')
  return `billing_email:cancellation:${id}`
}
