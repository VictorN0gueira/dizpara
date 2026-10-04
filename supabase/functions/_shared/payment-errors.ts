// Traduz um erro do Stripe ao tentar COBRAR uma fatura (invoices.pay, "Pagar agora") em uma
// resposta segura para o usuário: status HTTP + mensagem em português + (3D Secure) o link da
// fatura. Nunca devolve o texto cru do Stripe nem de erro interno (pode citar IPs, ids e chaves).
//
// Módulo separado da Edge Function pra poder ser testado; a entrada é `unknown` pra não acoplar
// o teste ao SDK. Os campos lidos (code, decline_code, raw.hosted_invoice_url) são os que o SDK
// do Stripe coloca soltos no objeto de erro.

export interface PaymentFailure {
  status: number
  message: string
  /** Só quando o banco pede autenticação (3D Secure) e o link é seguro (https em *.stripe.com). */
  actionUrl?: string
}

const DECLINE_MESSAGES: Record<string, string> = {
  insufficient_funds: 'O pagamento não foi aprovado por falta de saldo ou limite no cartão. Use outro cartão ou libere limite e tente de novo.',
  expired_card: 'O cartão está vencido. Atualize os dados do cartão no portal de cobrança e tente de novo.',
  incorrect_cvc: 'O código de segurança do cartão está incorreto. Confira os dados no portal de cobrança e tente de novo.',
  lost_card: 'O cartão foi recusado pelo banco. Use outro cartão no portal de cobrança e tente de novo.',
  stolen_card: 'O cartão foi recusado pelo banco. Use outro cartão no portal de cobrança e tente de novo.',
  invalid_account: 'O banco informa que este cartão não pode ser usado (pode ter sido cancelado ou substituído). Cadastre outro cartão no portal de cobrança e tente de novo.',
  do_not_honor: 'O banco recusou a cobrança sem informar o motivo. Fale com o banco ou use outro cartão e tente de novo.',
}

const GENERIC_DECLINE = 'O pagamento não foi aprovado pelo banco. Atualize o cartão no portal de cobrança ou use outro e tente de novo.'
const NEEDS_AUTH = 'O seu banco pede uma confirmação (autenticação) para concluir este pagamento. Abra o link para confirmar com o banco.'
const NEEDS_AUTH_NO_LINK = 'O seu banco pede uma confirmação (autenticação) para concluir este pagamento. Atualize o cartão no portal de cobrança e tente de novo.'
const UNKNOWN = 'Não foi possível processar o pagamento agora. Tente novamente em instantes.'
const CARD_PROBLEM = 'Houve um problema com os dados do cartão. Confira ou atualize o cartão no portal de cobrança e tente de novo.'

// Códigos que o SDK entrega SOLTOS em `code` (sem passar por card_declined): usam a mesma mensagem
// do decline_code equivalente, ou a genérica de cartão.
const CARD_CODE_MESSAGES: Record<string, string> = {
  expired_card: DECLINE_MESSAGES.expired_card,
  incorrect_cvc: DECLINE_MESSAGES.incorrect_cvc,
  incorrect_number: CARD_PROBLEM,
  processing_error: 'O banco não conseguiu processar o pagamento agora. Tente de novo em instantes ou use outro cartão.',
}

const AUTH_CODES = new Set(['authentication_required', 'invoice_payment_intent_requires_action'])

// Mesmo critério de safeStripeUrl em transactional-templates.ts: o link entra num botão, então
// só https e host stripe.com / *.stripe.com (stripe.com.evil.io não passa).
export function safeStripeUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return undefined
    if (u.hostname !== 'stripe.com' && !u.hostname.endsWith('.stripe.com')) return undefined
    return u.href
  } catch {
    return undefined
  }
}

export function describePaymentFailure(err: unknown): PaymentFailure {
  if (!err || typeof err !== 'object') return { status: 503, message: UNKNOWN }
  const e = err as { code?: unknown; decline_code?: unknown; raw?: { hosted_invoice_url?: unknown } | null }
  const code = typeof e.code === 'string' ? e.code : ''

  if (AUTH_CODES.has(code)) {
    const actionUrl = safeStripeUrl(e.raw?.hosted_invoice_url)
    return actionUrl
      ? { status: 402, message: NEEDS_AUTH, actionUrl }
      : { status: 402, message: NEEDS_AUTH_NO_LINK }
  }

  if (code === 'card_declined') {
    const decline = typeof e.decline_code === 'string' ? e.decline_code : ''
    return { status: 402, message: DECLINE_MESSAGES[decline] ?? GENERIC_DECLINE }
  }

  if (code in CARD_CODE_MESSAGES) return { status: 402, message: CARD_CODE_MESSAGES[code] }

  // 503, nunca 502/504: o Cloudflare troca esses dois por uma página HTML e o front perderia a mensagem.
  return { status: 503, message: UNKNOWN }
}
