import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { planReplacement, subscriptionsToCancel } from './subscription-replace.ts'

const OLD = 'sub_ANTIGA123'
const NEW = 'sub_NOVA456'

// ── planReplacement: o ciclo de cota congelado é zerado quando o pagamento é identificado ──
Deno.test('planReplacement - estados congelados zeram o ciclo (pagou): past_due, unpaid, canceled, paused, canceling, incomplete*', () => {
  for (const status of ['past_due', 'unpaid', 'canceled', 'paused', 'canceling', 'incomplete', 'incomplete_expired']) {
    assertEquals(planReplacement({ status }), { resetCycle: true }, status)
  }
})

Deno.test('planReplacement - 1ª compra (sem linha anterior) não zera: nada estava congelado', () => {
  assertEquals(planReplacement(null), { resetCycle: false })
  assertEquals(planReplacement(undefined), { resetCycle: false })
})

Deno.test('planReplacement - active e trialing não zeram (reentrega/duplicata não pode dar cota extra)', () => {
  for (const status of ['active', 'trialing']) {
    assertEquals(planReplacement({ status }), { resetCycle: false }, status)
  }
})

Deno.test('planReplacement - status desconhecido/ausente não zera (falha fechada)', () => {
  for (const status of ['xyz', '', null, undefined]) {
    assertEquals(planReplacement({ status: status as never }), { resetCycle: false }, String(status))
  }
})

// ── subscriptionsToCancel: decidido pelo que EXISTE NO STRIPE, não pela linha do banco ──
// (a linha do banco já aponta para a nova quando o evento é reentregue; decidir por ela
// deixaria a assinatura antiga viva e cobrando em dobro)
Deno.test('subscriptionsToCancel - cancela as assinaturas em atraso (past_due/unpaid) do cliente, exceto a nova', () => {
  const lista = [
    { id: OLD, status: 'past_due' },
    { id: NEW, status: 'active' },
    { id: 'sub_OUTRA', status: 'unpaid' },
  ]
  assertEquals(subscriptionsToCancel(lista, NEW), [OLD, 'sub_OUTRA'])
})

Deno.test('subscriptionsToCancel - nunca cancela a própria assinatura nova, mesmo que ela apareça em atraso', () => {
  assertEquals(subscriptionsToCancel([{ id: NEW, status: 'past_due' }], NEW), [])
})

Deno.test('subscriptionsToCancel - não toca em assinaturas em dia ou já encerradas', () => {
  const lista = [
    { id: 'sub_A', status: 'active' },
    { id: 'sub_B', status: 'trialing' },
    { id: 'sub_C', status: 'canceled' },
    { id: 'sub_D', status: 'incomplete' },
    { id: 'sub_E', status: 'incomplete_expired' },
    { id: 'sub_F', status: 'paused' },
  ]
  assertEquals(subscriptionsToCancel(lista, NEW), [])
})

Deno.test('subscriptionsToCancel - só ids reais do Stripe (sub_*): sentinelas e lixo são ignorados', () => {
  const lista = [
    { id: 'admin_trial_x', status: 'past_due' },
    { id: 'admin_grant_y', status: 'past_due' },
    { id: '', status: 'past_due' },
    { id: 'in_123', status: 'past_due' },
  ]
  assertEquals(subscriptionsToCancel(lista, NEW), [])
})

Deno.test('subscriptionsToCancel - idempotente: rodar de novo depois de cancelar não acha mais nada', () => {
  const depois = [{ id: OLD, status: 'canceled' }, { id: NEW, status: 'active' }]
  assertEquals(subscriptionsToCancel(depois, NEW), [])
})

Deno.test('subscriptionsToCancel - entrada inválida nunca lança e não cancela nada', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    assertEquals(subscriptionsToCancel(bad as never, NEW), [])
  }
  assertEquals(subscriptionsToCancel([null, undefined, 7, { id: 5, status: 'past_due' }] as never, NEW), [])
})
