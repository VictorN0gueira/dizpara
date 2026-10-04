import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { planReplacement, planRetirement } from './subscription-replace.ts'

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

// ── planRetirement: decidido pelo que EXISTE NO STRIPE, não pela linha do banco ──
// (a linha do banco já aponta para a nova quando o evento é reentregue; decidir por ela
// deixaria a assinatura antiga viva e cobrando em dobro)
Deno.test('planRetirement - em atraso (past_due/unpaid) e nunca pagas (incomplete): cancela AGORA, exceto a nova', () => {
  const lista = [
    { id: OLD, status: 'past_due' },
    { id: NEW, status: 'active' },
    { id: 'sub_UNPAID', status: 'unpaid' },
    { id: 'sub_INCOMPLETE', status: 'incomplete' },
  ]
  assertEquals(planRetirement(lista, NEW), { cancelNow: [OLD, 'sub_UNPAID', 'sub_INCOMPLETE'], cancelAtPeriodEnd: [] })
})

Deno.test('planRetirement - assinatura JÁ PAGA (active/trialing) que sobrou: encerra ao FIM do período pago, sem reembolso e sem nova cobrança', () => {
  // o caso real: cliente em atraso abriu o Checkout, depois pagou a antiga (Pagar agora/portal) e concluiu o Checkout
  const lista = [{ id: OLD, status: 'active' }, { id: 'sub_TRIAL', status: 'trialing' }, { id: NEW, status: 'active' }]
  assertEquals(planRetirement(lista, NEW), { cancelNow: [], cancelAtPeriodEnd: [OLD, 'sub_TRIAL'] })
})

Deno.test('planRetirement - active que JÁ está agendada para encerrar não é mexida de novo (idempotente)', () => {
  const lista = [{ id: OLD, status: 'active', cancel_at_period_end: true }, { id: NEW, status: 'active' }]
  assertEquals(planRetirement(lista, NEW), { cancelNow: [], cancelAtPeriodEnd: [] })
})

Deno.test('planRetirement - nunca toca na própria assinatura nova, em nenhum status', () => {
  for (const status of ['past_due', 'unpaid', 'incomplete', 'active', 'trialing']) {
    assertEquals(planRetirement([{ id: NEW, status }], NEW), { cancelNow: [], cancelAtPeriodEnd: [] }, status)
  }
})

Deno.test('planRetirement - já encerradas não são tocadas (idempotência depois de cancelar)', () => {
  const lista = [{ id: 'sub_C', status: 'canceled' }, { id: 'sub_E', status: 'incomplete_expired' }, { id: 'sub_P', status: 'paused' }]
  assertEquals(planRetirement(lista, NEW), { cancelNow: [], cancelAtPeriodEnd: [] })
})

Deno.test('planRetirement - só ids reais do Stripe (sub_*): sentinelas e lixo são ignorados', () => {
  const lista = [
    { id: 'admin_trial_x', status: 'past_due' },
    { id: 'admin_grant_y', status: 'active' },
    { id: '', status: 'past_due' },
    { id: 'in_123', status: 'past_due' },
  ]
  assertEquals(planRetirement(lista, NEW), { cancelNow: [], cancelAtPeriodEnd: [] })
})

Deno.test('planRetirement - entrada inválida nunca lança e não cancela nada', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    assertEquals(planRetirement(bad as never, NEW), { cancelNow: [], cancelAtPeriodEnd: [] })
  }
  assertEquals(planRetirement([null, undefined, 7, { id: 5, status: 'past_due' }] as never, NEW), { cancelNow: [], cancelAtPeriodEnd: [] })
})
