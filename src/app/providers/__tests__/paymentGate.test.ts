import { describe, it, expect } from 'vitest'
import { derivePaymentGate, resolveGate, ACCOUNT_ROUTE, type SubscriptionFields } from '../paymentGate'

// Regra do gate de pagamento da TELA (2026-10-04, Fase A3c). A fonte de verdade é o banco
// (check_subscription_active); a tela soma o veredito dele à regra local e NUNCA libera o que a regra
// local bloqueia. Estes testes fixam as duas metades e a soma.

const NOW = new Date('2026-10-04T12:00:00.000Z')
const FUTURE = '2026-10-06T12:00:00.000Z'
const PAST = '2026-10-03T12:00:00.000Z'

function sub(over: Partial<SubscriptionFields> = {}): SubscriptionFields {
  return { status: 'active', stripe_subscription_id: 'sub_real', grace_period_end: null, ...over }
}

const FREE = { needsPlan: false, isInGrace: false, isOverdue: false }

function flags(g: ReturnType<typeof derivePaymentGate>) {
  return { needsPlan: g.needsPlan, isInGrace: g.isInGrace, isOverdue: g.isOverdue }
}

describe('derivePaymentGate — regra local (sem veredito do banco)', () => {
  it('não bloqueia nada enquanto o contexto está carregando', () => {
    expect(flags(derivePaymentGate(null, 'canceled', NOW, true))).toEqual(FREE)
  })

  it('assinatura inexistente pede plano', () => {
    expect(flags(derivePaymentGate(null, null, NOW, false))).toEqual({ ...FREE, needsPlan: true })
  })

  it('trial sem assinatura Stripe pede plano; com assinatura Stripe fica livre', () => {
    expect(flags(derivePaymentGate(sub({ status: 'trialing', stripe_subscription_id: null }), null, NOW, false)))
      .toEqual({ ...FREE, needsPlan: true })
    expect(flags(derivePaymentGate(sub({ status: 'trialing' }), null, NOW, false))).toEqual(FREE)
  })

  it('assinatura ativa fica livre', () => {
    expect(flags(derivePaymentGate(sub(), null, NOW, false))).toEqual(FREE)
  })

  it('past_due dentro da carência fica em carência, sem bloquear', () => {
    expect(flags(derivePaymentGate(sub({ status: 'past_due', grace_period_end: FUTURE }), null, NOW, false)))
      .toEqual({ ...FREE, isInGrace: true })
  })

  it('past_due com a carência vencida ou sem carência bloqueia', () => {
    expect(flags(derivePaymentGate(sub({ status: 'past_due', grace_period_end: PAST }), null, NOW, false)))
      .toEqual({ ...FREE, isOverdue: true })
    expect(flags(derivePaymentGate(sub({ status: 'past_due', grace_period_end: null }), null, NOW, false)))
      .toEqual({ ...FREE, isOverdue: true })
  })

  it.each(['canceled', 'unpaid', 'paused', 'incomplete', 'incomplete_expired', 'canceling'] as const)(
    'status %s bloqueia',
    (status) => {
      expect(flags(derivePaymentGate(sub({ status }), null, NOW, false))).toEqual({ ...FREE, isOverdue: true })
    },
  )

  it('expõe o fim da carência como Date', () => {
    expect(derivePaymentGate(sub({ status: 'past_due', grace_period_end: FUTURE }), null, NOW, false).gracePeriodEnd)
      .toEqual(new Date(FUTURE))
    expect(derivePaymentGate(sub(), null, NOW, false).gracePeriodEnd).toBeNull()
  })
})

describe('derivePaymentGate — soma com o veredito do banco', () => {
  it('trial de admin expirado (local liberado, banco no_subscription) pede plano', () => {
    expect(flags(derivePaymentGate(sub({ status: 'trialing', stripe_subscription_id: 'admin_trial_x' }), 'no_subscription', NOW, false)))
      .toEqual({ ...FREE, needsPlan: true })
  })

  it.each(['payment_overdue', 'canceled'])('banco %s bloqueia mesmo com a regra local liberada', (server) => {
    expect(flags(derivePaymentGate(sub(), server, NOW, false))).toEqual({ ...FREE, isOverdue: true })
  })

  it('relógio do navegador atrasado: carência "viva" localmente mas vencida no banco bloqueia e sai da carência', () => {
    expect(flags(derivePaymentGate(sub({ status: 'past_due', grace_period_end: FUTURE }), 'payment_overdue', NOW, false)))
      .toEqual({ ...FREE, isOverdue: true })
  })

  it('banco ok NUNCA libera o que a regra local bloqueia', () => {
    expect(flags(derivePaymentGate(sub({ status: 'canceled' }), 'ok', NOW, false))).toEqual({ ...FREE, isOverdue: true })
    expect(flags(derivePaymentGate(null, 'ok', NOW, false))).toEqual({ ...FREE, needsPlan: true })
  })

  it('banco ok mantém a carência local', () => {
    expect(flags(derivePaymentGate(sub({ status: 'past_due', grace_period_end: FUTURE }), 'ok', NOW, false)))
      .toEqual({ ...FREE, isInGrace: true })
  })

  it('banco suspended é tratado pela SuspendedScreen, não pelo gate de plano', () => {
    expect(flags(derivePaymentGate(sub(), 'suspended', NOW, false))).toEqual(FREE)
  })

  it('sem veredito (ainda não consultado ou a consulta falhou) vale só a regra local', () => {
    expect(flags(derivePaymentGate(sub(), null, NOW, false))).toEqual(FREE)
  })

  it('veredito desconhecido do banco bloqueia (falha fechada)', () => {
    expect(flags(derivePaymentGate(sub(), 'algo_novo', NOW, false))).toEqual({ ...FREE, isOverdue: true })
  })

  it('enquanto carrega, nem o veredito do banco bloqueia', () => {
    expect(flags(derivePaymentGate(sub(), 'payment_overdue', NOW, true))).toEqual(FREE)
  })
})

describe('resolveGate — o que o AppLayout faz com cada rota', () => {
  const base = { pathname: '/leads', isAdminRoute: false, suspended: false, needsPlan: false, isOverdue: false, canAccessBilling: true }

  // Achado da revisão de código da Fase A3c (2026-10-04): um membro SEM a permissão can_access_billing numa org
  // bloqueada era mandado para /billing, o PermissionRoute da rota o devolvia para /dashboard e o gate o mandava
  // de novo para /billing — laço de redirecionamento, sem nunca chegar a /conta. Quem não pode abrir a Cobrança
  // vai direto para /conta (que ele sempre pode abrir).
  it('membro sem permissão de cobrança vai para /conta, não para /billing (sem laço de redirecionamento)', () => {
    expect(resolveGate({ ...base, isOverdue: true, canAccessBilling: false })).toEqual({ kind: 'redirect', to: '/conta' })
    expect(resolveGate({ ...base, needsPlan: true, canAccessBilling: false })).toEqual({ kind: 'redirect', to: '/conta' })
  })

  it('membro sem permissão de cobrança também não fica em /billing: vai para /conta', () => {
    expect(resolveGate({ ...base, isOverdue: true, canAccessBilling: false, pathname: '/billing' }))
      .toEqual({ kind: 'redirect', to: '/conta' })
  })

  it('membro sem permissão de cobrança abre /conta normalmente (destino final, sem laço)', () => {
    expect(resolveGate({ ...base, isOverdue: true, canAccessBilling: false, pathname: '/conta' })).toEqual({ kind: 'allow' })
  })

  it('a permissão de cobrança não muda nada para org em dia nem para a suspensão', () => {
    expect(resolveGate({ ...base, canAccessBilling: false })).toEqual({ kind: 'allow' })
    expect(resolveGate({ ...base, suspended: true, canAccessBilling: false })).toEqual({ kind: 'suspended' })
  })

  it('org em dia: libera', () => {
    expect(resolveGate(base)).toEqual({ kind: 'allow' })
  })

  it('sem plano: manda para /billing?welcome=true, menos em /billing e /conta', () => {
    expect(resolveGate({ ...base, needsPlan: true })).toEqual({ kind: 'redirect', to: '/billing?welcome=true' })
    expect(resolveGate({ ...base, needsPlan: true, pathname: '/billing' })).toEqual({ kind: 'allow' })
    expect(resolveGate({ ...base, needsPlan: true, pathname: ACCOUNT_ROUTE })).toEqual({ kind: 'allow' })
  })

  it('em atraso: manda para /billing?overdue=true, menos em /billing e /conta', () => {
    expect(resolveGate({ ...base, isOverdue: true })).toEqual({ kind: 'redirect', to: '/billing?overdue=true' })
    expect(resolveGate({ ...base, isOverdue: true, pathname: '/billing' })).toEqual({ kind: 'allow' })
    expect(resolveGate({ ...base, isOverdue: true, pathname: ACCOUNT_ROUTE })).toEqual({ kind: 'allow' })
  })

  it('conta suspensa: mostra a tela de suspensão em qualquer rota, menos /conta', () => {
    expect(resolveGate({ ...base, suspended: true })).toEqual({ kind: 'suspended' })
    expect(resolveGate({ ...base, suspended: true, pathname: '/billing' })).toEqual({ kind: 'suspended' })
    expect(resolveGate({ ...base, suspended: true, pathname: ACCOUNT_ROUTE })).toEqual({ kind: 'allow' })
  })

  it('a barra final de /conta/ é normalizada', () => {
    expect(resolveGate({ ...base, isOverdue: true, pathname: '/conta/' })).toEqual({ kind: 'allow' })
  })

  it('só /conta exato é isento: um subcaminho continua bloqueado', () => {
    expect(resolveGate({ ...base, isOverdue: true, pathname: '/conta/outra-coisa' }))
      .toEqual({ kind: 'redirect', to: '/billing?overdue=true' })
  })

  it('rota de admin não sofre o gate de plano, mas sofre a suspensão', () => {
    expect(resolveGate({ ...base, isOverdue: true, isAdminRoute: true, pathname: '/admin/orgs' })).toEqual({ kind: 'allow' })
    expect(resolveGate({ ...base, suspended: true, isAdminRoute: true, pathname: '/admin/orgs' })).toEqual({ kind: 'suspended' })
  })

  it('sem plano tem precedência sobre em atraso', () => {
    expect(resolveGate({ ...base, needsPlan: true, isOverdue: true })).toEqual({ kind: 'redirect', to: '/billing?welcome=true' })
  })
})
