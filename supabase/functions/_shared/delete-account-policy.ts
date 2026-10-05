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

// Arquivos da ORGANIZAÇÃO que ficavam no Storage quando ela era apagada. `knowledge-base-files` e `whatsapp-template-media` guardam tudo em
// `{org_id}/{arquivo}` (migrations 260 e 533) e nenhuma rotina os removia na exclusão da conta do owner único (campaign-media tem fila própria,
// migration 160; avatars é por usuário, ver avatarObjectPaths). A Política de Privacidade admitia que podiam permanecer — agora são apagados.
export const ORG_STORAGE_BUCKETS_TO_CLEAN = ['knowledge-base-files', 'whatsapp-template-media'] as const

interface StorageListItem {
  name: string
  id: string | null // arquivo tem id; "subpasta" vem com id nulo (como o Storage real devolve)
}
export interface StorageBucketApi {
  list(path: string, options: { limit: number; offset: number }): Promise<{ data: StorageListItem[] | null; error: { message: string } | null }>
  remove(paths: string[]): Promise<{ error: { message: string } | null }>
}
export interface StorageApi {
  from(bucket: string): StorageBucketApi
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STORAGE_PAGE_SIZE = 100
const STORAGE_MAX_PAGES = 100 // teto de segurança (10 mil arquivos por bucket): um remove que "não remove" nunca vira laço infinito

function isSafeObjectName(name: string): boolean {
  return name.length > 0 && !name.includes('/') && !name.includes('..')
}

// Apaga os arquivos da pasta `{orgId}/` dos buckets acima. Best-effort: NUNCA lança — devolve o que removeu e os erros para o chamador
// logar (a org já foi apagada do banco quando isto roda). Falha FECHADA no id: só um UUID vira prefixo, então nada fora da pasta da própria
// org pode ser listado ou apagado. Lista sempre a partir de `skipped` (itens que NÃO apagamos e que continuam no começo da pasta, como
// subpastas), porque remover desloca os itens: paginar com offset crescente pularia arquivos.
export async function removeOrgStorageFiles(storage: StorageApi, orgId: string): Promise<{ removed: number; errors: string[] }> {
  const id = typeof orgId === 'string' ? orgId.trim() : ''
  if (!UUID_RE.test(id)) return { removed: 0, errors: ['org_id inválido: nenhum arquivo do Storage foi apagado'] }

  let removed = 0
  const errors: string[] = []
  for (const bucket of ORG_STORAGE_BUCKETS_TO_CLEAN) {
    try {
      const api = storage.from(bucket)
      let skipped = 0
      for (let page = 0; ; page++) {
        if (page >= STORAGE_MAX_PAGES) {
          errors.push(`${bucket}: limite de páginas atingido, pode haver arquivos restantes`)
          break
        }
        const { data, error } = await api.list(id, { limit: STORAGE_PAGE_SIZE, offset: skipped })
        if (error) {
          errors.push(`${bucket}: ${error.message}`)
          break
        }
        const items = data ?? []
        const paths = items.filter(i => i.id !== null && isSafeObjectName(i.name)).map(i => `${id}/${i.name}`)
        skipped += items.length - paths.length
        if (paths.length > 0) {
          const { error: removeError } = await api.remove(paths)
          if (removeError) {
            errors.push(`${bucket}: ${removeError.message}`)
            break
          }
          removed += paths.length
        }
        if (items.length < STORAGE_PAGE_SIZE) break // última página
      }
    } catch (e) {
      errors.push(`${bucket}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { removed, errors }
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
