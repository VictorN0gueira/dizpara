// Reconciliação de assinatura com o Stripe (Fase C, 2026-10-05).
//
// Quando um webhook do Stripe se perde (endpoint fora do ar por dias, evento nunca entregue), o banco fica
// dizendo "ativo" para quem já não paga — e a org segue usando de graça. Este módulo decide, SEM efeito
// colateral, o que fazer quando o banco e o Stripe divergem; a Edge Function `reconcile-subscriptions`
// executa a decisão.
//
// PRINCÍPIO: só no sentido SEGURO. O banco "pago" (`active`/`trialing`) que o Stripe contradiz é alinhado ao
// Stripe (bloqueia). Já o banco "bloqueado" com o Stripe `active` NUNCA é liberado aqui: os handlers de
// reembolso (`unpaid`) e de disputa (`past_due`) bloqueiam DE PROPÓSITO com a assinatura ainda `active` no
// Stripe e não deixam marcador — "Stripe ativo" não distingue pagamento perdido de reembolso/chargeback.
// Esse caso só gera ALERTA para um humano decidir.
//
// A "correção" reaproveita o próprio handler do webhook: reenvia um evento sintético ASSINADO
// (`customer.subscription.updated`/`deleted`). O handler re-busca o estado atual no Stripe e grava status,
// período, plano e preço; `deleted` também rebaixa a org e manda o e-mail de cancelamento. O `updated`
// reenviado NÃO concede carência, NÃO manda e-mail de falha/renovação e NÃO zera a cota do ciclo (isso é de
// `invoice.*`): para o `past_due` a carência é devolvida por `graceAfterPastDueReplay`. Nenhuma linha do código
// que mexe com dinheiro foi alterada.

export interface DbSubscriptionView {
  stripe_subscription_id: string | null
  status: string
  current_period_end: string | null
  updated_at: string
}

/** Visão mínima da assinatura no Stripe; 'missing' = o Stripe respondeu "não existe" (resource_missing). */
export type StripeSubscriptionView = { status: string; current_period_end: number } | 'missing'

export type ReconcileDecision =
  | { action: 'none' }
  | { action: 'replay_updated'; reason: string }
  | { action: 'replay_deleted'; reason: string }
  | { action: 'alert_only'; reason: string }

// Estados em que o banco concede acesso pago.
const PAID_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing'])
// Estados bloqueados que o Stripe também usa (e que os handlers de reembolso/disputa/falha gravam).
const BLOCKED_STATUSES: ReadonlySet<string> = new Set(['past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired'])
// 'canceling' é a trava interna do cancel-subscription (nunca vem do Stripe): não se mexe.
const INTERNAL_LOCK = 'canceling'

const PERIOD_STALE_MS = 24 * 60 * 60 * 1000   // fim do período + 24 h sem renovação gravada = suspeito
const WEBHOOK_IN_FLIGHT_MS = 10 * 60 * 1000   // linha mexida há <10 min é do webhook em andamento
const PERIOD_TOLERANCE_MS = 60 * 1000         // ruído de arredondamento entre ISO e epoch

function sameInstant(dbIso: string | null, stripeEpochSeconds: number): boolean {
  if (!dbIso) return false
  const dbMs = new Date(dbIso).getTime()
  if (Number.isNaN(dbMs)) return false
  return Math.abs(dbMs - stripeEpochSeconds * 1000) <= PERIOD_TOLERANCE_MS
}

/** A linha merece uma consulta ao Stripe? (Barata e sem rede: a Edge Function usa antes de chamar a API.) */
export function isReconcileCandidate(row: DbSubscriptionView, now: Date): boolean {
  const id = row.stripe_subscription_id
  // Só assinatura Stripe real: sentinelas admin_grant_/admin_trial_ (concessão manual) nunca existem no Stripe.
  if (!id || !id.startsWith('sub_')) return false
  if (row.status === INTERNAL_LOCK || row.status === 'canceled') return false
  if (now.getTime() - new Date(row.updated_at).getTime() < WEBHOOK_IN_FLIGHT_MS) return false

  if (PAID_STATUSES.has(row.status)) {
    // Linha Stripe real "paga" SEM período é anômala (o webhook sempre grava): vira divergência a corrigir.
    if (!row.current_period_end) return true
    // Pago só é suspeito depois de o período acabar há mais de 24 h (renovação normal tem tempo de chegar).
    return now.getTime() - new Date(row.current_period_end).getTime() > PERIOD_STALE_MS
  }
  // Bloqueado: entra para o alerta "Stripe diz ativo".
  return BLOCKED_STATUSES.has(row.status)
}

export function planReconciliation(db: DbSubscriptionView, stripe: StripeSubscriptionView): ReconcileDecision {
  if (db.status === INTERNAL_LOCK) return { action: 'none' }

  // ── Stripe diz que não existe ──
  // Nunca derruba sozinho: "inexistente" também é o que se vê com a chave/conta trocada (modo teste ×
  // produção). Reenviar `deleted` nesse caso rebaixaria clientes e mandaria e-mail de cancelamento por engano.
  if (stripe === 'missing') {
    if (db.status === 'canceled') return { action: 'none' }
    return { action: 'alert_only', reason: `assinatura inexistente no Stripe e o banco diz "${db.status}": conferir a chave/conta do Stripe` }
  }

  // ── Stripe diz que foi cancelada ──
  if (stripe.status === 'canceled') {
    if (db.status === 'canceled') return { action: 'none' }
    return { action: 'replay_deleted', reason: `Stripe cancelou a assinatura e o banco ainda diz "${db.status}"` }
  }

  const dbPaid = PAID_STATUSES.has(db.status)
  const stripePaid = PAID_STATUSES.has(stripe.status)

  // ── Banco "pago": alinha ao Stripe (sentido que BLOQUEIA ou apenas atualiza o período) ──
  if (dbPaid) {
    if (db.status === stripe.status && sameInstant(db.current_period_end, stripe.current_period_end)) {
      return { action: 'none' }
    }
    return {
      action: 'replay_updated',
      reason: stripePaid
        ? 'período/status divergem do Stripe (renovação perdida)'
        : `Stripe está "${stripe.status}" e o banco ainda concede acesso`,
    }
  }

  // ── Banco bloqueado (ou cancelado) ──
  if (stripePaid) {
    // NUNCA libera: reembolso e disputa bloqueiam de propósito com a assinatura ativa no Stripe.
    return {
      action: 'alert_only',
      reason: `banco "${db.status}" mas Stripe "${stripe.status}": pagamento perdido OU reembolso/disputa — revisar à mão`,
    }
  }
  return { action: 'none' }
}

// ── Carência do past_due reenviado ───────────────────────────────────────────────────────

// Espelha GRACE_PERIOD_DAYS de stripe-webhook/index.ts (mantidos em sync à mão, como os demais espelhos).
export const GRACE_PERIOD_DAYS = 3

/**
 * O fluxo normal dá GRACE_PERIOD_DAYS de carência a partir da FALHA do pagamento (≈ o fim do período antigo).
 * O handler de `customer.subscription.updated` grava `past_due` sem carência, o que bloquearia na hora e sem
 * aviso quem ainda estaria no prazo normal. Usa o período ANTIGO do banco (o do Stripe já avançou para o próximo
 * ciclo ao criar a fatura) e só devolve carência se ainda estiver no futuro; senão null (fica bloqueado).
 */
export function graceAfterPastDueReplay(oldPeriodEndIso: string | null, now: Date): string | null {
  if (!oldPeriodEndIso) return null
  const periodEndMs = new Date(oldPeriodEndIso).getTime()
  if (Number.isNaN(periodEndMs)) return null
  const graceMs = periodEndMs + GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000
  return graceMs > now.getTime() ? new Date(graceMs).toISOString() : null
}

// ── Evento sintético assinado ────────────────────────────────────────────────────────────

export type SyntheticEventType = 'customer.subscription.updated' | 'customer.subscription.deleted'

export interface SyntheticStripeEvent {
  id: string
  object: 'event'
  api_version: string
  created: number
  livemode: boolean
  type: SyntheticEventType
  data: { object: { id: string; object: 'subscription' } }
  pending_webhooks: number
  request: { id: null; idempotency_key: null }
}

/**
 * O handler só lê `data.object.id` (e re-busca o estado no Stripe); o `id` com prefixo evt_reconcile_ é único
 * por execução e entra na deduplicação normal (`stripe_processed_events`), como qualquer evento.
 */
export function buildSyntheticEvent(type: SyntheticEventType, subscriptionId: string, nowSeconds: number): SyntheticStripeEvent {
  return {
    id: `evt_reconcile_${subscriptionId}_${nowSeconds}`,
    object: 'event',
    api_version: '2025-12-15.clover',
    created: nowSeconds,
    livemode: true,
    type,
    data: { object: { id: subscriptionId, object: 'subscription' } },
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
  }
}

/** Cabeçalho `Stripe-Signature`: `t=<ts>,v1=HMAC-SHA256(segredo, "<ts>.<corpo>")` em hexadecimal. */
export async function signStripeEvent(secret: string, body: string, timestampSeconds: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestampSeconds}.${body}`))
  const hex = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('')
  return `t=${timestampSeconds},v1=${hex}`
}
