import { assertEquals, assertRejects } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import {
  buildSyntheticEvent,
  graceAfterPastDueReplay,
  isReconcileCandidate,
  planReconciliation,
  signStripeEvent,
  type DbSubscriptionView,
} from './subscription-reconcile.ts'

// Fase C (2026-10-05): quando um webhook do Stripe se perde, o banco volta a refletir o Stripe — mas SÓ no
// sentido seguro. Os handlers de reembolso (`unpaid`) e de disputa (`past_due`) bloqueiam de propósito com a
// assinatura ainda `active` no Stripe, sem deixar marcador; "Stripe ativo" NUNCA pode liberar um banco
// bloqueado (reativaria quem foi reembolsado ou abriu chargeback). Esses testes fixam essa assimetria.

const NOW = new Date('2026-10-10T12:00:00.000Z')
const SEC = (iso: string) => Math.floor(new Date(iso).getTime() / 1000)
const PERIOD_OLD = '2026-10-04T12:00:00.000Z' // 6 dias antes de NOW
const PERIOD_NEW = '2026-11-04T12:00:00.000Z'

function db(over: Partial<DbSubscriptionView> = {}): DbSubscriptionView {
  return {
    stripe_subscription_id: 'sub_REAL123',
    status: 'active',
    current_period_end: PERIOD_OLD,
    updated_at: '2026-10-04T12:00:00.000Z',
    ...over,
  }
}

// ── planReconciliation ──────────────────────────────────────────────────────────────────────
Deno.test('plan - banco e Stripe iguais: nada a fazer', () => {
  const r = planReconciliation(db(), { status: 'active', current_period_end: SEC(PERIOD_OLD) })
  assertEquals(r.action, 'none')
})

Deno.test('plan - banco ativo, Stripe com período novo: renovação perdida, reenvia subscription.updated', () => {
  const r = planReconciliation(db(), { status: 'active', current_period_end: SEC(PERIOD_NEW) })
  assertEquals(r.action, 'replay_updated')
})

Deno.test('plan - banco ativo, Stripe past_due/unpaid/paused/incomplete: alinha ao Stripe (BLOQUEIA)', () => {
  for (const status of ['past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired']) {
    const r = planReconciliation(db(), { status, current_period_end: SEC(PERIOD_OLD) })
    assertEquals(r.action, 'replay_updated', status)
  }
})

Deno.test('plan - banco ativo/trialing e Stripe cancelado: reenvia subscription.deleted', () => {
  for (const status of ['active', 'trialing']) {
    assertEquals(planReconciliation(db({ status }), { status: 'canceled', current_period_end: SEC(PERIOD_OLD) }).action, 'replay_deleted', status)
  }
})

// "Inexistente" no Stripe pode ser chave/conta trocada (modo teste × produção), não assinatura apagada:
// reenviar `deleted` rebaixaria clientes e mandaria e-mail de cancelamento por engano. Só alerta.
Deno.test('plan - assinatura INEXISTENTE no Stripe nunca derruba nada sozinha: só alerta (pode ser chave/conta trocada)', () => {
  for (const status of ['active', 'trialing', 'past_due', 'unpaid']) {
    assertEquals(planReconciliation(db({ status }), 'missing').action, 'alert_only', status)
  }
})

Deno.test('plan - banco já cancelado e Stripe cancelado/inexistente: nada a fazer', () => {
  assertEquals(planReconciliation(db({ status: 'canceled' }), { status: 'canceled', current_period_end: SEC(PERIOD_OLD) }).action, 'none')
  assertEquals(planReconciliation(db({ status: 'canceled' }), 'missing').action, 'none')
})

Deno.test('plan - banco bloqueado e Stripe cancelado: reenvia deleted (rebaixa o plano que o evento perdido faria)', () => {
  for (const status of ['past_due', 'unpaid', 'paused', 'incomplete']) {
    assertEquals(planReconciliation(db({ status }), { status: 'canceled', current_period_end: SEC(PERIOD_OLD) }).action, 'replay_deleted', status)
  }
})

Deno.test('plan - ASSIMETRIA: banco bloqueado + Stripe ativo NUNCA libera, só alerta (reembolso/disputa bloqueiam de propósito)', () => {
  for (const dbStatus of ['past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired']) {
    for (const stripeStatus of ['active', 'trialing']) {
      const r = planReconciliation(db({ status: dbStatus }), { status: stripeStatus, current_period_end: SEC(PERIOD_NEW) })
      assertEquals(r.action, 'alert_only', `${dbStatus} x ${stripeStatus}`)
    }
  }
})

Deno.test('plan - banco bloqueado e Stripe também bloqueado: nada (não há ganho de segurança em reescrever)', () => {
  assertEquals(planReconciliation(db({ status: 'past_due' }), { status: 'unpaid', current_period_end: SEC(PERIOD_OLD) }).action, 'none')
  assertEquals(planReconciliation(db({ status: 'unpaid' }), { status: 'past_due', current_period_end: SEC(PERIOD_OLD) }).action, 'none')
})

Deno.test('plan - banco cancelado mas Stripe vivo é estranho (assinatura cancelada não revive): só alerta, nunca libera', () => {
  assertEquals(planReconciliation(db({ status: 'canceled' }), { status: 'active', current_period_end: SEC(PERIOD_NEW) }).action, 'alert_only')
})

Deno.test('plan - "canceling" é trava interna do cancel-subscription: nunca mexe', () => {
  assertEquals(planReconciliation(db({ status: 'canceling' }), { status: 'canceled', current_period_end: SEC(PERIOD_OLD) }).action, 'none')
  assertEquals(planReconciliation(db({ status: 'canceling' }), { status: 'active', current_period_end: SEC(PERIOD_NEW) }).action, 'none')
})

Deno.test('plan - ruído de milissegundos no período não vira divergência; banco sem período vira', () => {
  const sameWithNoise = planReconciliation(db({ current_period_end: '2026-10-04T12:00:00.400Z' }), { status: 'active', current_period_end: SEC(PERIOD_OLD) })
  assertEquals(sameWithNoise.action, 'none')
  assertEquals(planReconciliation(db({ current_period_end: null }), { status: 'active', current_period_end: SEC(PERIOD_OLD) }).action, 'replay_updated')
})

// ── isReconcileCandidate ────────────────────────────────────────────────────────────────────
Deno.test('candidato - só assinatura Stripe real (sub_...); sentinelas admin_* e linha sem id nunca entram', () => {
  assertEquals(isReconcileCandidate(db({ stripe_subscription_id: 'admin_grant_1ebf2337' }), NOW), false)
  assertEquals(isReconcileCandidate(db({ stripe_subscription_id: 'admin_trial_x' }), NOW), false)
  assertEquals(isReconcileCandidate(db({ stripe_subscription_id: '' }), NOW), false)
  assertEquals(isReconcileCandidate(db({ stripe_subscription_id: null }), NOW), false)
  assertEquals(isReconcileCandidate(db(), NOW), true)
})

Deno.test('candidato - ativo só depois de 24 h do fim do período (renovação normal tem tempo de chegar)', () => {
  assertEquals(isReconcileCandidate(db({ current_period_end: '2026-10-10T00:00:00.000Z' }), NOW), false) // 12 h
  assertEquals(isReconcileCandidate(db({ current_period_end: '2026-10-09T11:00:00.000Z' }), NOW), true) // 25 h
  assertEquals(isReconcileCandidate(db({ current_period_end: PERIOD_NEW }), NOW), false) // futuro (ex.: anual)
  // Linha Stripe real "paga" SEM período é anômala (o webhook sempre grava): vira divergência a corrigir, não ponto cego.
  assertEquals(isReconcileCandidate(db({ current_period_end: null }), NOW), true)
})

Deno.test('candidato - bloqueado entra (para o alerta), "canceling" e "canceled" não', () => {
  for (const status of ['past_due', 'unpaid', 'paused', 'incomplete']) {
    assertEquals(isReconcileCandidate(db({ status, current_period_end: PERIOD_NEW }), NOW), true, status)
  }
  assertEquals(isReconcileCandidate(db({ status: 'canceling' }), NOW), false)
  assertEquals(isReconcileCandidate(db({ status: 'canceled' }), NOW), false)
})

Deno.test('candidato - linha mexida há menos de 10 min é do webhook em andamento: não compete com ele', () => {
  assertEquals(isReconcileCandidate(db({ updated_at: '2026-10-10T11:55:00.000Z' }), NOW), false)
  assertEquals(isReconcileCandidate(db({ updated_at: '2026-10-10T11:40:00.000Z' }), NOW), true)
})

// ── carência do past_due reenviado ──────────────────────────────────────────────────────────
// O fluxo normal dá 3 dias de carência a partir da FALHA (≈ o fim do período antigo). O handler de
// `customer.subscription.updated` grava `past_due` SEM carência, o que bloquearia na hora e sem aviso quem
// ainda estaria dentro do prazo normal. A carência devolvida usa o período ANTIGO do banco (o do Stripe já
// avançou para o próximo ciclo ao criar a fatura) e só vale se ainda estiver no futuro.
Deno.test('carência - fim do período antigo do banco + 3 dias, só se ainda no futuro', () => {
  assertEquals(graceAfterPastDueReplay('2026-10-09T12:00:00.000Z', NOW), '2026-10-12T12:00:00.000Z')
  assertEquals(graceAfterPastDueReplay('2026-10-04T12:00:00.000Z', NOW), null) // 07/10 já passou: sem carência
  assertEquals(graceAfterPastDueReplay('2026-10-07T12:00:00.000Z', NOW), null) // vence exatamente antes de NOW
})

Deno.test('carência - período ausente ou inválido não inventa carência', () => {
  assertEquals(graceAfterPastDueReplay(null, NOW), null)
  assertEquals(graceAfterPastDueReplay('lixo', NOW), null)
})

// ── evento sintético assinado ───────────────────────────────────────────────────────────────
Deno.test('evento sintético - id único por execução, tipo e assinatura aceitos pelo constructEventAsync REAL do Stripe', async () => {
  const secret = 'whsec_test_secret_apenas_para_o_teste'
  const nowSec = 1_790_000_000
  const event = buildSyntheticEvent('customer.subscription.updated', 'sub_REAL123', nowSec)
  assertEquals(event.type, 'customer.subscription.updated')
  assertEquals((event.data.object as { id: string }).id, 'sub_REAL123')
  assertEquals(event.id.startsWith('evt_reconcile_'), true)
  assertEquals(buildSyntheticEvent('customer.subscription.updated', 'sub_REAL123', nowSec + 1).id === event.id, false)

  const body = JSON.stringify(event)
  const header = await signStripeEvent(secret, body, nowSec)
  assertEquals(/^t=\d+,v1=[0-9a-f]{64}$/.test(header), true)

  const stripe = new Stripe('sk_test_nao_usada', { apiVersion: '2024-11-20.acacia' })
  // `tolerance` alto: o timestamp do teste é fixo e o SDK compara com o relógio atual.
  const parsed = await stripe.webhooks.constructEventAsync(body, header, secret, 10 ** 9)
  assertEquals(parsed.id, event.id)
  assertEquals(parsed.type, 'customer.subscription.updated')
})

Deno.test('evento sintético - assinatura com outro segredo OU corpo adulterado é recusada pelo Stripe SDK', async () => {
  const nowSec = 1_790_000_000
  const body = JSON.stringify(buildSyntheticEvent('customer.subscription.deleted', 'sub_REAL123', nowSec))
  const header = await signStripeEvent('whsec_um_segredo', body, nowSec)
  const stripe = new Stripe('sk_test_nao_usada', { apiVersion: '2024-11-20.acacia' })
  await assertRejects(() => stripe.webhooks.constructEventAsync(body, header, 'whsec_outro_segredo', 10 ** 9))
  await assertRejects(() => stripe.webhooks.constructEventAsync(body + ' ', header, 'whsec_um_segredo', 10 ** 9))
})
