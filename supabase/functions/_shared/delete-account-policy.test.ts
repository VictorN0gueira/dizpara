import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  avatarObjectPaths,
  ORG_STORAGE_BUCKETS_TO_CLEAN,
  removeOrgStorageFiles,
  shouldCancelStripeOnAccountDeletion,
  type StorageApi,
} from './delete-account-policy.ts'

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

// Arquivos da ORG que a exclusão da conta deixava no Storage: `knowledge-base-files` e `whatsapp-template-media` guardam tudo em
// `{org_id}/{arquivo}` (migrations 260 e 533) e nada os removia quando a org era apagada (campaign-media tem fila própria, migration
// 160; avatars é por usuário). A Política de Privacidade (seção 8) admitia que podiam permanecer — agora são apagados.
const ORG_ID = '0b9c5f2e-3a1d-4e7b-9c10-5d2f8a6b7c11'

// Storage falso em memória: cada bucket é um mapa pasta -> arquivos. `list` devolve os itens da pasta (arquivo tem `id`, subpasta tem
// `id: null`, como o Storage real), `remove` apaga de verdade — então paginar com offset enquanto remove perderia itens.
function fakeStorage(buckets: Record<string, Record<string, string[]>>, opts: { failRemoveOn?: string } = {}): { api: StorageApi; removed: string[]; listed: string[] } {
  const removed: string[] = []
  const listed: string[] = []
  const api: StorageApi = {
    from: (bucket: string) => ({
      list: (path: string, o: { limit: number; offset: number }) => {
        listed.push(`${bucket}:${path}:${o.offset}`)
        const names = (buckets[bucket]?.[path] ?? []).slice(o.offset, o.offset + o.limit)
        return Promise.resolve({ data: names.map(n => ({ name: n, id: n.endsWith('/') ? null : `id-${n}` })), error: null })
      },
      remove: (paths: string[]) => {
        if (opts.failRemoveOn === bucket) return Promise.resolve({ error: { message: 'storage fora do ar' } })
        for (const p of paths) {
          removed.push(`${bucket}:${p}`)
          const folder = p.split('/')[0]
          const file = p.slice(folder.length + 1)
          buckets[bucket][folder] = (buckets[bucket][folder] ?? []).filter(n => n !== file)
        }
        return Promise.resolve({ error: null })
      },
    }),
  }
  return { api, removed, listed }
}

Deno.test('delete-account - os buckets limpos na exclusão da org são os dois que guardam {org_id}/arquivo', () => {
  assertEquals([...ORG_STORAGE_BUCKETS_TO_CLEAN], ['knowledge-base-files', 'whatsapp-template-media'])
})

Deno.test('delete-account - apaga todos os arquivos da pasta da org nos dois buckets', async () => {
  const { api, removed } = fakeStorage({
    'knowledge-base-files': { [ORG_ID]: ['a-doc.pdf', 'b-doc.pdf'] },
    'whatsapp-template-media': { [ORG_ID]: ['header-1.png'] },
  })
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(r, { removed: 3, errors: [] })
  assertEquals(removed.sort(), [
    `knowledge-base-files:${ORG_ID}/a-doc.pdf`,
    `knowledge-base-files:${ORG_ID}/b-doc.pdf`,
    `whatsapp-template-media:${ORG_ID}/header-1.png`,
  ])
})

Deno.test('delete-account - pasta grande: pagina e apaga tudo (a listagem recomeça do 0 porque remover desloca os itens)', async () => {
  const many = Array.from({ length: 250 }, (_, i) => `f${i}.png`)
  const { api, removed } = fakeStorage({ 'knowledge-base-files': { [ORG_ID]: many }, 'whatsapp-template-media': { [ORG_ID]: [] } })
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(r.removed, 250)
  assertEquals(removed.length, 250)
})

Deno.test('delete-account - org sem arquivos não faz nada e não dá erro', async () => {
  const { api, removed } = fakeStorage({ 'knowledge-base-files': {}, 'whatsapp-template-media': {} })
  assertEquals(await removeOrgStorageFiles(api, ORG_ID), { removed: 0, errors: [] })
  assertEquals(removed, [])
})

Deno.test('delete-account - só mexe na pasta da PRÓPRIA org (nunca nas de outras)', async () => {
  const OTHER = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
  const { api, removed } = fakeStorage({
    'knowledge-base-files': { [ORG_ID]: ['meu.pdf'], [OTHER]: ['alheio.pdf'] },
    'whatsapp-template-media': { [OTHER]: ['alheio.png'] },
  })
  await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(removed, [`knowledge-base-files:${ORG_ID}/meu.pdf`])
})

Deno.test('delete-account - org_id que não é UUID é recusado: nada é listado nem apagado (falha fechada)', async () => {
  for (const bad of ['', '  ', '../outra', 'a/b', 'não-é-uuid', '0b9c5f2e-3a1d-4e7b-9c10-5d2f8a6b7c1', `${ORG_ID}/x`]) {
    const { api, removed, listed } = fakeStorage({ 'knowledge-base-files': { [ORG_ID]: ['x.pdf'] }, 'whatsapp-template-media': {} })
    const r = await removeOrgStorageFiles(api, bad)
    assertEquals(r.removed, 0, `org_id ${JSON.stringify(bad)}`)
    assertEquals(removed, [])
    assertEquals(listed, [])
    assertEquals(r.errors.length, 1)
  }
})

Deno.test('delete-account - subpastas (id nulo) são ignoradas, nome com ".." ou "/" nunca é apagado', async () => {
  const { api, removed } = fakeStorage({
    'knowledge-base-files': { [ORG_ID]: ['sub/', '../fora.pdf', 'a/b.pdf', 'ok.pdf'] },
    'whatsapp-template-media': {},
  })
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(removed, [`knowledge-base-files:${ORG_ID}/ok.pdf`])
  assertEquals(r.removed, 1)
})

Deno.test('delete-account - itens ignorados (subpastas) ocupando a 1ª página não escondem os arquivos que vêm depois', async () => {
  const folders = Array.from({ length: 100 }, (_, i) => `pasta${i}/`)
  const { api, removed } = fakeStorage({ 'knowledge-base-files': { [ORG_ID]: [...folders, 'depois.pdf'] }, 'whatsapp-template-media': {} })
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(removed, [`knowledge-base-files:${ORG_ID}/depois.pdf`])
  assertEquals(r.removed, 1)
})

Deno.test('delete-account - falha em UM bucket é registrada e o outro bucket continua sendo limpo (best-effort, sem lançar)', async () => {
  const { api, removed } = fakeStorage(
    { 'knowledge-base-files': { [ORG_ID]: ['a.pdf'] }, 'whatsapp-template-media': { [ORG_ID]: ['b.png'] } },
    { failRemoveOn: 'knowledge-base-files' },
  )
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(removed, [`whatsapp-template-media:${ORG_ID}/b.png`])
  assertEquals(r.removed, 1)
  assertEquals(r.errors.length, 1)
})

Deno.test('delete-account - se o Storage lançar exceção, devolve o erro em vez de propagar', async () => {
  const api: StorageApi = { from: () => ({ list: () => Promise.reject(new Error('boom')), remove: () => Promise.resolve({ error: null }) }) }
  const r = await removeOrgStorageFiles(api, ORG_ID)
  assertEquals(r.removed, 0)
  assertEquals(r.errors.length, 2)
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
