// Id da assinatura de uma fatura do Stripe, aceitando os DOIS formatos de API.
//
// Por que existe (incidente 2026-10-04, primeira renovação real): o endpoint de
// webhook não fixa versão e usa a padrão da conta, 2025-12-15.clover. Nessa versão a
// fatura NÃO tem mais o campo `subscription` — ele foi para
// parent.subscription_details.subscription. O stripe-webhook lia `invoice.subscription`
// e fazia `if (!subscriptionId) break`: invoice.payment_succeeded / payment_failed /
// payment_action_required viravam no-op silencioso (sem carência, sem e-mail de
// cobrança, sem restaurar a cota mensal na renovação paga).
//
// Já `stripe.invoices.retrieve(...)` usa o client fixado em 2024-11-20.acacia e devolve
// o formato antigo (com `invoice.subscription`) — por isso os dois formatos convivem no
// mesmo arquivo, e o campo antigo tem prioridade (é o que o retrieve devolve).
//
// Módulo separado do stripe-webhook (cujo index.ts roda Deno.serve ao ser importado)
// pra poder ser testado; entrada tipada como `unknown` pra não acoplar o teste ao SDK.

function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value || null
  if (value && typeof value === 'object') {
    const id = (value as { id?: unknown }).id
    if (typeof id === 'string' && id) return id
  }
  return null
}

export function invoiceSubscriptionId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null
  const { subscription, parent } = invoice as {
    subscription?: unknown
    parent?: { subscription_details?: { subscription?: unknown } | null } | null
  }
  return idOf(subscription) ?? idOf(parent?.subscription_details?.subscription)
}

export interface InvoiceAttemptInfo {
  /** Nº da tentativa de cobrança desta fatura (attempt_count do Stripe; 1 se ausente/inválido). */
  attemptCount: number
  /** ISO da próxima tentativa agendada pelo Stripe, ou null se não há (ou o valor é inválido). */
  nextAttemptAt: string | null
  /** True só quando o Stripe diz explicitamente que NÃO há mais tentativa (next_payment_attempt === null). */
  isLastAttempt: boolean
}

// O e-mail de "pagamento não aprovado" é personalizado por tentativa (1ª, 2ª, última) e diz
// quando será a próxima. Tudo vem do payload do evento invoice.payment_failed (os campos
// existem no formato clover, conferido no evento real de 2026-10-04).
//
// "Última tentativa" NÃO é um número fixo (o Stripe pode estar configurado com 2, 3 ou mais
// retentativas): é quando o Stripe já não agenda nenhuma. Campo ausente (undefined) não conta
// como "última": sem certeza, o e-mail não promete um bloqueio iminente.
export function invoiceAttemptInfo(invoice: unknown): InvoiceAttemptInfo {
  const inv = (invoice && typeof invoice === 'object' ? invoice : {}) as {
    attempt_count?: unknown
    next_payment_attempt?: unknown
  }
  const count = inv.attempt_count
  const attemptCount = typeof count === 'number' && Number.isInteger(count) && count >= 1 ? count : 1
  const next = inv.next_payment_attempt
  let nextAttemptAt: string | null = null
  if (typeof next === 'number' && Number.isFinite(next)) {
    const date = new Date(next * 1000)
    if (!Number.isNaN(date.getTime())) nextAttemptAt = date.toISOString()
  }
  return { attemptCount, nextAttemptAt, isLastAttempt: next === null }
}
