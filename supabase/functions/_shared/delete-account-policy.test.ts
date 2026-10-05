import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { avatarObjectPaths, shouldCancelStripeOnAccountDeletion } from './delete-account-policy.ts'

// A foto de perfil mora em `avatars/{userId}/avatar` (Settings.tsx grava com upsert). A exclusão da conta apagava o usuário no Auth
// e a org no banco, mas NUNCA o arquivo: em 2026-10-05, 6 dos 7 objetos do bucket `avatars` eram de usuários que já não existem.
Deno.test('delete-account - o avatar de cada usuário removido é {id}/avatar (convenção do upload em Settings.tsx)', () => {
  assertEquals(avatarObjectPaths(['u1', 'u2']), ['u1/avatar', 'u2/avatar'])
})

Deno.test('delete-account - avatares: ignora ids vazios/nulos e não repete', () => {
  assertEquals(avatarObjectPaths(['u1', '', 'u1', '  ']), ['u1/avatar'])
  assertEquals(avatarObjectPaths([]), [])
})

Deno.test('delete-account - avatares: id com "/" ou ".." é recusado (nunca apaga fora da pasta do usuário)', () => {
  assertEquals(avatarObjectPaths(['../outro', 'a/b', 'ok']), ['ok/avatar'])
})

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
