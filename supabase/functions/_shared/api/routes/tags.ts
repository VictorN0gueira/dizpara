// Rotas de TAGS da API pública.
//
//   GET    /v1/tags       -- tags da organização, com a quantidade de leads de cada uma
//   POST   /v1/tags       -- cadastra uma tag no registry (Configurações > Tags > "Criar tag")
//   DELETE /v1/tags/:id   -- remove a tag da organização inteira (leads, automações, smart lists)
//
// COMO AS TAGS FUNCIONAM (CLAUDE.md / memória feedback_tags_cross_cutting): uma tag
// é um TEXTO denormalizado em `leads.tags` (text[]) + uma linha OPCIONAL na tabela
// `tags` (registry: deixa a tag aparecer nos seletores mesmo sem nenhum lead). Em
// produção quase toda tag existe só nos leads (o registry só ganha linha quando
// alguém usa "Criar tag"). Por isso:
//   - GET devolve a UNIÃO dos dois (igual à tela de Configurações): `id` é null
//     para tag que só existe em leads;
//   - apagar uma tag NÃO é "delete from tags": tem que limpar `leads.tags` e as
//     referências em automações e smart lists -- é o que a RPC faz.
//
// PARIDADE COM A UI (src/features/settings/components/TagsSection.tsx):
//   criar  -> `supabase.from('tags').insert({ org_id, name })`, nome 1..50 chars,
//             bloqueia duplicata case-insensitive contra a UNIÃO (registry + leads);
//   apagar -> RPC `delete_tag(p_tag)`: remove a tag de todos os leads, limpa
//             `add_tag`/`tag_contains` das automações, tira a regra das smart lists e
//             apaga a linha do registry. Os leads NÃO são excluídos.
//
// R3 (service_role): `delete_tag` usa `my_org_id()`, que é NULL para service_role --
// chamada daqui ela não apagaria nada (`org_id = NULL` nunca casa) e ainda devolveria
// sucesso. Por isso a rota usa `api_delete_tag(p_org_id, p_tag)` e `api_list_tags(p_org_id)`,
// que recebem a org explícita (proposta de migration entregue no relatório da tarefa;
// as duas só aceitam EXECUTE de service_role).
//
// Conjunto PEQUENO por design (dezenas de tags): GET devolve tudo, sem paginação, com
// teto de 1000 (`meta.truncated` avisa se passou). Não existe limite de tags por plano
// no banco; `MAX_TAGS_PER_ORG` é uma trava anti-abuso só da API (a UI é manual).
//
// Colunas de `tags` que NÃO saem: `org_id` (é sempre a do token).
//
// Obs.: apagar uma tag atualiza `leads.tags` -- os triggers de banco emitem
// `lead.updated` nos webhooks de saída (R5: não emitimos manualmente), igual à UI.

import { created, deleted, isUuid, ok } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import { defineRoute, errors, type RouteDef, type SupabaseLike } from '../types.ts'

/** Mesmo teto da UI (TagsSection.tsx). */
export const MAX_TAG_NAME_LENGTH = 50
/** Trava anti-abuso da API: o banco não limita o nº de tags, e uma integração cria milhares em segundos. */
export const MAX_TAGS_PER_ORG = 1000
const LIST_LIMIT = MAX_TAGS_PER_ORG
// O nome vindo do path pode ser de uma tag antiga maior que 50 (importação, outros caminhos
// não limitam); o teto de 200 é o mesmo que o roteador já impõe a qualquer parâmetro.
const MAX_PATH_TAG_LENGTH = 200

const createSchema = s.object({
  name: s.string({ min: 1, max: MAX_TAG_NAME_LENGTH }),
})
const pathNameSchema = s.object({
  name: s.string({ min: 1, max: MAX_PATH_TAG_LENGTH }),
})

interface TagRow {
  id: string | null
  name: string
  lead_count: number | string
  created_at: string | null
}

export interface PublicTag {
  /** UUID da linha no registry; null se a tag só existe nos leads. */
  id: string | null
  name: string
  lead_count: number
  created_at: string | null
}

function toPublicTag(row: TagRow): PublicTag {
  return {
    id: row.id ?? null,
    name: row.name,
    // bigint do Postgres pode chegar como string em alguns clientes.
    lead_count: Number(row.lead_count ?? 0),
    created_at: row.created_at ?? null,
  }
}

async function listOrgTags(sb: SupabaseLike, orgId: string, limit: number): Promise<PublicTag[]> {
  const rows = (unwrap(await sb.rpc('api_list_tags', { p_org_id: orgId, p_limit: limit })) ?? []) as TagRow[]
  return rows.map(toPublicTag)
}

/** `:id` que é UUID aponta pra uma linha do registry DESTA org; resolve o nome (404 se não for da org). */
async function registryNameById(sb: SupabaseLike, orgId: string, id: string): Promise<string> {
  const row = unwrap(await sb.from('tags').select('id,name').eq('id', id).eq('org_id', orgId).maybeSingle()) as
    | { id: string; name: string }
    | null
  if (!row) throw errors.notFound('Tag')
  return row.name
}

export const tagRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/tags',
    scope: 'tags:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as tags da organização (registry + tags em uso nos leads) com a contagem de leads',
    handler: async (ctx) => {
      // Pede 1 a mais que o teto só pra saber se houve corte.
      const rows = await listOrgTags(ctx.sb, ctx.orgId, LIST_LIMIT + 1)
      const truncated = rows.length > LIST_LIMIT
      return ok(truncated ? rows.slice(0, LIST_LIMIT) : rows, { truncated })
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/tags',
    scope: 'tags:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cadastra uma tag na organização (nome de 1 a 50 caracteres, sem duplicar maiúsculas/minúsculas)',
    handler: async (ctx) => {
      const { name } = createSchema.parse(await ctx.body())

      // Mesma checagem da UI: duplicata case-insensitive contra registry + tags em uso nos leads.
      const existing = await listOrgTags(ctx.sb, ctx.orgId, MAX_TAGS_PER_ORG + 1)
      const lowered = name.toLowerCase()
      if (existing.some((tag) => tag.name.toLowerCase() === lowered)) throw errors.conflict('Essa tag já existe.')
      if (existing.length >= MAX_TAGS_PER_ORG) {
        throw errors.unprocessable(`Limite de ${MAX_TAGS_PER_ORG} tags por organização atingido.`)
      }

      const res = await ctx.sb.from('tags').insert({ org_id: ctx.orgId, name }).select('id,name,created_at').single()
      // Corrida: duas requisições simultâneas com o mesmo nome -- o índice único (org_id, lower(name)) decide.
      if (res.error?.code === '23505') throw errors.conflict('Essa tag já existe.')
      const row = unwrap(res) as { id: string; name: string; created_at: string }

      ctx.audit({ action: 'tag_created', entityName: row.name, metadata: { tag_id: row.id } })
      return created(toPublicTag({ id: row.id, name: row.name, lead_count: 0, created_at: row.created_at }))
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/tags/:id',
    scope: 'tags:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Remove a tag da organização inteira (leads, automações e smart lists); aceita o UUID do cadastro ou o nome exato',
    handler: async (ctx) => {
      const raw = ctx.params.id
      // UUID = linha do registry; qualquer outro valor é o NOME da tag (a maioria das tags
      // só existe em leads e não tem id). Nome com "/" não cabe na URL: só dá pra apagar pelo UUID.
      const name = isUuid(raw)
        ? await registryNameById(ctx.sb, ctx.orgId, raw)
        : pathNameSchema.parse({ name: raw }).name

      const result = unwrap(await ctx.sb.rpc('api_delete_tag', { p_org_id: ctx.orgId, p_tag: name })) as
        | { leads_updated?: number; registry_removed?: number }
        | null
      const leadsUpdated = Number(result?.leads_updated ?? 0)

      ctx.audit({ action: 'tag_deleted', entityName: name, metadata: { leads_updated: leadsUpdated } })
      // `id` = o UUID do cadastro quando foi ele que veio na URL; senão o nome (já sem espaços nas pontas).
      return deleted(isUuid(raw) ? raw : name, { name, leads_updated: leadsUpdated })
    },
  }),
]
