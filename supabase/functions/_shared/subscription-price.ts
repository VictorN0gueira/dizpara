// Preço RECORRENTE real de uma assinatura do Stripe (migration 588), pra gravar
// em subscriptions.price_amount_cents/price_currency/price_interval.
//
// Por que existe: a tela de Faturamento e os e-mails usavam um mapa fixo de
// preços de VENDA (Starter = R$187) e erravam pra quem assinou num price legado
// (Starter a R$147). O valor real é o unit_amount do price da assinatura — o
// Price do Stripe é imutável, então ele não muda sob os pés de um assinante.
//
// Módulo separado do stripe-webhook (cujo index.ts roda Deno.serve ao ser
// importado) pra poder ser testado; o tipo de entrada é estrutural pra não
// acoplar o teste ao SDK do Stripe.

export interface SubscriptionPriceSource {
  items: {
    data: Array<{
      price?: {
        unit_amount?: number | null
        currency?: string | null
        recurring?: { interval?: string | null; interval_count?: number | null } | null
      } | null
    }>
  }
  discount?: unknown | null
  discounts?: unknown[] | null
}

export interface SubscriptionPriceFields {
  price_amount_cents: number | null
  price_currency: string | null
  price_interval: string | null
}

export function subscriptionPriceFields(sub: SubscriptionPriceSource): SubscriptionPriceFields {
  const price = sub.items.data[0]?.price
  const recurring = price?.recurring

  // unit_amount é o preço de TABELA: ignora cupom. Com desconto ativo o cartão é
  // cobrado menos que isso, e mostrar o valor cheio no lembrete de renovação seria
  // mentir sobre a cobrança — melhor não gravar valor (a tela cai no preço do plano
  // e o e-mail omite o preço).
  const hasDiscount = sub.discount != null || (sub.discounts?.length ?? 0) > 0

  // "/mês" e "/ano" só valem pra intervalo de 1: "a cada 3 meses" não pode virar "/mês".
  const interval = recurring?.interval && (recurring.interval_count ?? 1) === 1
    ? recurring.interval
    : null

  return {
    price_amount_cents: hasDiscount ? null : (price?.unit_amount ?? null),
    price_currency: price?.currency ?? null,
    price_interval: interval,
  }
}
