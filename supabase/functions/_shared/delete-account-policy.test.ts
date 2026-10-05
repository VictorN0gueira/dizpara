import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { shouldCancelStripeOnAccountDeletion } from './delete-account-policy.ts'

// delete-account cancelava a assinatura Stripe da ORG para QUALQUER usuário que mandasse a própria senha,
// antes de a RPC delete_operator_account decidir que um membro só apagaria o próprio perfil: um member, um
// admin ou um co-owner cancelava a assinatura paga da organização inteira (achado da revisão de segurança da
// Fase A3c, 2026-10-04). A regra aqui é a MESMA da RPC (migration 480): a org só some — e só então a
// assinatura deve ser cancelada — quando quem se exclui é o ÚNICO owner.

Deno.test('delete-account - só o owner único cancela a assinatura da org', () => {
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'owner', ownerCount: 1 }), true)
})

Deno.test('delete-account - owner com co-owner NÃO cancela (a org continua existindo)', () => {
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'owner', ownerCount: 2 }), false)
})

Deno.test('delete-account - admin e member NÃO cancelam, mesmo sendo o único membro com aquele papel', () => {
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'admin', ownerCount: 1 }), false)
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'member', ownerCount: 1 }), false)
})

Deno.test('delete-account - dado ausente ou estranho NÃO cancela (falha fechada)', () => {
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: null, ownerCount: 1 }), false)
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: undefined, ownerCount: 1 }), false)
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'owner', ownerCount: 0 }), false)
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'owner', ownerCount: null }), false)
  assertEquals(shouldCancelStripeOnAccountDeletion({ role: 'OWNER', ownerCount: 1 }), false)
})
