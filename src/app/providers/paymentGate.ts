import type { DbSubscription } from '@/shared/types/database'

// Regra do gate de pagamento da TELA, como função pura (Fase A3c, 2026-10-04).
//
// Antes, o OrgContext recalculava sozinho quem está bloqueado a partir dos campos da assinatura, sem usar
// o veredito do banco: o trial de admin expirado (banco `no_subscription`, tela liberada), o relógio do
// navegador (carência "viva" localmente e já vencida no servidor) e a carência vencendo com a página aberta
// deixavam a tela mostrando "tudo certo" enquanto o banco já recusava as escritas (UPDATE/DELETE barrados
// pelo portão devolvem 0 linhas, sem erro).
//
// Regra: a tela SOMA o veredito do banco à regra local — bloqueia se QUALQUER um bloquear. Nunca libera o
// que a regra local bloqueia (o banco 'ok' não destrava nada) e, sem veredito (ainda não consultado ou a
// consulta falhou), vale só a regra local, exatamente como antes.

export type SubscriptionFields = Pick<DbSubscription, 'status' | 'stripe_subscription_id' | 'grace_period_end'>

export interface PaymentGate {
  needsPlan: boolean   // sem plano pago — redireciona para /billing?welcome=true
  isInGrace: boolean   // pagamento falhou mas ainda no prazo de carência
  isOverdue: boolean   // carência vencida (ou assinatura encerrada) — bloqueia igual a sem plano
  gracePeriodEnd: Date | null
}

// Status que bloqueiam na hora (cópia da regra que vivia no OrgContext; o banco devolve 'canceled' para todos).
const BLOCKED_STATUSES: ReadonlySet<string> = new Set([
  'canceled',
  'unpaid',
  'paused',            // Stripe pause: o backend bloqueia, a UI tem que explicar
  'incomplete',        // pagamento inicial nunca confirmado (3DS/SCA falhou ou expirou)
  'incomplete_expired',
  'canceling',         // lock atômico do cancel-subscription: a assinatura já está sendo encerrada
])

// Vereditos de check_subscription_active que NÃO são tratados por este gate:
// 'ok' libera (mas nunca destrava a regra local) e 'suspended' é da SuspendedScreen (org.suspended_at).
const SERVER_OK = 'ok'
const SERVER_SUSPENDED = 'suspended'
const SERVER_NO_SUBSCRIPTION = 'no_subscription'

export function derivePaymentGate(
  subscription: SubscriptionFields | null,
  serverStatus: string | null,
  now: Date,
  loading: boolean,
): PaymentGate {
  const gracePeriodEnd = subscription?.grace_period_end ? new Date(subscription.grace_period_end) : null
  if (loading) return { needsPlan: false, isInGrace: false, isOverdue: false, gracePeriodEnd }

  let needsPlan = subscription === null
    || (subscription.status === 'trialing' && !subscription.stripe_subscription_id)

  let isInGrace = subscription?.status === 'past_due' && gracePeriodEnd != null && gracePeriodEnd > now

  let isOverdue = !needsPlan && subscription !== null
    && (BLOCKED_STATUSES.has(subscription.status) || (subscription.status === 'past_due' && !isInGrace))

  // Soma com o banco: qualquer veredito diferente de 'ok'/'suspended' bloqueia (inclusive um valor que a
  // tela ainda não conhece — falha fechada).
  const serverBlocks = serverStatus !== null && serverStatus !== SERVER_OK && serverStatus !== SERVER_SUSPENDED
  if (serverBlocks) {
    isInGrace = false
    if (serverStatus === SERVER_NO_SUBSCRIPTION) needsPlan = true
    else if (!needsPlan) isOverdue = true
  }

  return { needsPlan, isInGrace, isOverdue, gracePeriodEnd }
}

// ─── Roteamento do gate (AppLayout) ──────────────────────────────────────────

// Exportar e apagar os próprios dados (LGPD) tem que funcionar com pagamento pendente OU conta suspensa:
// o servidor já permite (export-user-data e delete-account não checam assinatura), então só a tela impedia.
export const ACCOUNT_ROUTE = '/conta'
const BILLING_ROUTE = '/billing'

export type GateAction =
  | { kind: 'allow' }
  | { kind: 'suspended' }
  | { kind: 'redirect'; to: string }

export interface GateInput {
  pathname: string
  isAdminRoute: boolean
  suspended: boolean
  needsPlan: boolean
  isOverdue: boolean
  // can_access_billing do usuário logado. A rota /billing tem PermissionRoute que devolve quem não tem a
  // permissão para /dashboard; sem esta informação o gate o mandava de volta para /billing e os dois ficavam
  // se redirecionando para sempre (achado da revisão de código da Fase A3c, 2026-10-04).
  canAccessBilling: boolean
}

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

export function resolveGate(input: GateInput): GateAction {
  const path = normalizePath(input.pathname)
  const isAccountRoute = path === ACCOUNT_ROUTE

  // A suspensão vem ANTES de tudo (inclusive de rota de admin), menos a rota de dados da conta.
  if (input.suspended && !isAccountRoute) return { kind: 'suspended' }

  // Admins não sofrem o gate de plano: precisam do painel mesmo sem plano (gerenciam as orgs dos clientes).
  if (input.isAdminRoute) return { kind: 'allow' }

  // Quem não pode abrir a Cobrança nunca é mandado para ela: o destino é /conta, que todo membro abre.
  const exempt = isAccountRoute || (path === BILLING_ROUTE && input.canAccessBilling)
  if (input.needsPlan && !exempt) {
    return { kind: 'redirect', to: input.canAccessBilling ? '/billing?welcome=true' : ACCOUNT_ROUTE }
  }
  if (input.isOverdue && !exempt) {
    return { kind: 'redirect', to: input.canAccessBilling ? '/billing?overdue=true' : ACCOUNT_ROUTE }
  }
  return { kind: 'allow' }
}
