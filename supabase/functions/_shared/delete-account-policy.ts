// Regra de quando a exclusão de conta deve cancelar a assinatura Stripe da ORGANIZAÇÃO.
//
// A RPC delete_operator_account (migration 480) só apaga a org quando quem se exclui é o ÚNICO owner; qualquer
// outro papel (member, admin, owner com co-owner) remove só o próprio perfil e a org segue existindo. A Edge
// Function delete-account cancelava o Stripe ANTES da RPC, para qualquer papel — então um membro com a própria
// senha cancelava a assinatura paga da org inteira (achado da revisão de segurança da Fase A3c, 2026-10-04).
// Esta função espelha a condição da RPC para o Stripe só ser cancelado quando a org de fato vai ser apagada.
// Falha fechada: papel ou contagem ausente/estranha = não cancela.

export function shouldCancelStripeOnAccountDeletion(input: {
  role: string | null | undefined
  ownerCount: number | null | undefined
}): boolean {
  return input.role === 'owner' && input.ownerCount === 1
}

// Objetos do bucket `avatars` que somem junto com os usuários removidos. A foto de perfil mora em `{userId}/avatar` (Settings.tsx
// grava com upsert) e nada a apagava: o usuário saía do Auth e a org do banco, mas o arquivo ficava no Storage — dado pessoal
// sobrevivendo à exclusão (6 de 7 objetos do bucket eram de usuários inexistentes em 2026-10-05). Só aceita um id "limpo": um id com
// "/" ou ".." nunca pode apontar para fora da pasta do próprio usuário, e vazio/duplicado é ignorado.
export function avatarObjectPaths(userIds: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>()
  for (const raw of userIds) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (!id || id.includes('/') || id.includes('..')) continue
    seen.add(`${id}/avatar`)
  }
  return [...seen]
}
