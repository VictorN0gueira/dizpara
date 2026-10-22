// Grupos de LEADS pela API (`lead_groups` + `lead_group_members`): as listas
// manuais de leads do app (telas /groups e /groups/:id), que alimentam campanhas
// e automações. NÃO confundir com os grupos do WhatsApp (`whatsapp_groups`, chats
// do WhatsApp) -- esses são outro recurso e outro escopo.
//
// PARIDADE COM A UI (src/features/leads/LeadGroups.tsx e LeadGroupDetail.tsx):
//   - criar/editar: mesmos campos (nome 2..50, descrição <=200, cor #RRGGBB, ícone
//     da lista fixa); unicidade de nome case-insensitive por org
//     (lead_groups_org_lower_name_key, 23505) -> 409 com a mesma mensagem da UI;
//   - excluir: a UI só mostra o botão a owner/admin e o banco reforça com a
//     policy RESTRICTIVE `lead_groups_role_delete`. Como o gateway escreve como
//     service_role (RLS não vale) e o escopo `groups:write` vale para qualquer
//     papel, a checagem de papel é refeita AQUI (senão um membro com token teria
//     mais poder na API do que na tela);
//   - excluir apaga os vínculos (FK ON DELETE CASCADE) e NUNCA os leads;
//   - adicionar membros: mesmo upsert da UI (`onConflict: group_id,lead_id`,
//     `ignoreDuplicates`) e mesma regra do seletor: oportunidades do Radar que
//     não foram aceitas (radar_status pendente/arquivado) não entram em grupo,
//     porque o grupo alimenta campanha;
//   - o trigger `fire_lead_in_group` IGNORA service_role (migration 380), então o
//     evento `lead_in_group` é disparado explicitamente (effects.ts) para cada
//     vínculo NOVO -- sem isso a automação do cliente "quando entrar no grupo X"
//     rodaria pela tela e não pela API.
//
// LIMITES DE PLANO: não existe limite de grupos nem de membros por plano (nem
// trigger `enforce_*` no banco, nem checagem na UI -- confirmado ao vivo em
// pg_trigger). A paridade, portanto, é "ilimitado"; o freio é o rate limit do
// gateway e o teto de 200 leads por chamada. Ver relatório da tarefa.
//
// COLUNAS que NÃO saem: `lead_groups.org_id` (o integrador já sabe a própria
// org); em `lead_group_members` só saem `lead_id` e `added_at` (o `id` do vínculo
// é interno -- a API endereça o vínculo por (grupo, lead)).

import {
  created,
  deleted,
  encodeCursor,
  isUuid,
  keysetOrFilter,
  list,
  ok,
  pageResult,
  parsePage,
  type PageCursor,
} from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { LEAD_SELECT } from '../lead-fields.ts'
import { s } from '../validate.ts'
import { ApiError, assertCanExportLeads, defineRoute, errors, type ApiContext, type RouteDef } from '../types.ts'

/** Deve bater com GROUP_ICONS de LeadGroups.tsx (a UI cai em 'UsersThree' para ícone desconhecido). */
export const GROUP_ICONS = [
  'UsersThree', 'Star', 'Crown', 'Lightning', 'Heart', 'Tag',
  'Briefcase', 'Buildings', 'ShoppingBag', 'Trophy', 'Globe', 'Rocket',
] as const

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const HEX_COLOR_MESSAGE = 'deve ser uma cor hexadecimal no formato #RRGGBB.'

/** Teto de leads por chamada de POST /groups/:id/members. */
export const MAX_LEADS_PER_CALL = 200
/** `.in('id', [...])` vira URL: 100 UUIDs (~3,7 KB) ficam longe do limite de request-line do Kong/PostgREST. */
const LEAD_ID_CHUNK = 100
const MAX_SEARCH_LENGTH = 100

const GROUP_COLUMNS = 'id,name,description,color,icon,created_at,updated_at'
// `lead_group_members(count)` é a contagem embutida do PostgREST: UMA query para
// a página inteira (sem N+1) e sem trazer as linhas de membro. Mesmo recurso já
// usado em produção por KnowledgeBaseSection.tsx (`knowledge_base_chunks(count)`).
const GROUP_SELECT = `${GROUP_COLUMNS},lead_group_members(count)`

// Só entra em grupo lead "normal" (radar_status nulo) ou oportunidade do Radar
// já ACEITA -- o mesmo filtro do seletor de leads da UI (LeadGroupDetail.tsx).
// Exportada: campaigns-create.ts (POST /campaigns) reusa o MESMO critério pra decidir quem
// pode ser destinatário de campanha a partir de `lead_ids` explícitos -- nunca duplicar
// esta constante lá.
export const GROUPABLE_RADAR_STATUS: ReadonlySet<string | null> = new Set([null, 'aceito'])

const createSchema = s.object({
  name: s.string({ min: 2, max: 50 }),
  description: s.string({ max: 200 }).nullable().optional(),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  icon: s.enum(GROUP_ICONS).optional(),
})

const updateSchema = s.object({
  name: s.string({ min: 2, max: 50 }).optional(),
  description: s.string({ max: 200 }).nullable().optional(),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  icon: s.enum(GROUP_ICONS).optional(),
})

const addMembersSchema = s.object({
  lead_ids: s.array(s.uuid(), { min: 1, max: MAX_LEADS_PER_CALL }),
})

const searchSchema = s.object({ q: s.string({ min: 1, max: MAX_SEARCH_LENGTH }).optional() })

interface GroupRow {
  id: string
  name: string
  description: string | null
  color: string
  icon: string
  created_at: string
  updated_at: string
  lead_group_members?: Array<{ count: number }> | null
}

interface MemberRow {
  id: string
  lead_id: string
  added_at: string
  leads: Record<string, unknown> | null
}

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

function memberCountOf(row: GroupRow): number {
  return row.lead_group_members?.[0]?.count ?? 0
}

/** Linha do banco -> representação pública (contagem embutida vira `member_count`). */
function toGroupView(row: GroupRow): Record<string, unknown> {
  const { lead_group_members: _members, ...rest } = row
  return { ...rest, member_count: memberCountOf(row) }
}

function toMemberView(row: MemberRow): Record<string, unknown> {
  return { lead_id: row.lead_id, added_at: row.added_at, lead: row.leads }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = []
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size))
  return parts
}

/** Descrição vazia vira NULL (a tela mostra "Sem descrição" nos dois casos). */
function normalizeDescription(value: string | null | undefined): string | null {
  return value ? value : null
}

/** 23505 = unicidade de nome por org (lead_groups_org_lower_name_key). Mesma mensagem da UI. */
function throwIfDuplicateName(error: { code?: string } | null | undefined): void {
  if (error?.code === '23505') throw errors.conflict('Já existe um grupo com esse nome.')
}

/** Escapa os curingas do LIKE para a busca ser "contém" literal. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&')
}

async function findGroup(ctx: ApiContext, id: string): Promise<GroupRow> {
  const row = unwrap(
    await ctx.sb.from('lead_groups').select(GROUP_SELECT).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as GroupRow | null
  if (!row) throw errors.notFound('Grupo')
  return row
}

/** Confere que o grupo é DESTA org (404 igual a "não existe") sem pagar a contagem de membros. */
async function requireGroup(ctx: ApiContext, id: string): Promise<{ id: string; name: string }> {
  const row = unwrap(
    await ctx.sb.from('lead_groups').select('id,name').eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { id: string; name: string } | null
  if (!row) throw errors.notFound('Grupo')
  return row
}

/** Paridade com a policy RESTRICTIVE `lead_groups_role_delete` (owner/admin). */
async function requireOwnerOrAdmin(ctx: ApiContext): Promise<void> {
  const profile = unwrap(
    await ctx.sb.from('profiles').select('role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { role: string } | null
  if (!profile || (profile.role !== 'owner' && profile.role !== 'admin')) {
    throw errors.forbidden('Apenas proprietários e administradores podem excluir grupos.')
  }
}

function groupInUseError(): ApiError {
  return errors.conflict(
    'Este grupo é o público de uma campanha recorrente. Altere o público ou exclua a recorrência antes de excluir o grupo.',
    { reason: 'used_by_campaign_schedule' },
  )
}

/**
 * Uma campanha recorrente pode ter este grupo como público. O FK é ON DELETE SET
 * NULL, mas o CHECK `campaign_schedules_audience_shape` exige o grupo preenchido
 * quando audience_kind='lead_group' -- então o DELETE falharia no banco com um
 * erro genérico (23514). Avisa antes, com o motivo real; o 23514 do próprio
 * DELETE (recorrência criada no meio do caminho) cai no mesmo erro.
 */
async function assertNoRecurringSchedule(ctx: ApiContext, groupId: string): Promise<void> {
  const rows = unwrap(
    await ctx.sb.from('campaign_schedules').select('id')
      .eq('org_id', ctx.orgId).eq('audience_lead_group_id', groupId).limit(1),
  ) as unknown[] | null
  if (rows && rows.length > 0) throw groupInUseError()
}

/**
 * Todo lead_id enviado precisa ser desta org (consulta com org_id) e "agrupável".
 * Tudo-ou-nada: se qualquer id falhar, NADA é inserido. Id de outra org e id
 * inexistente são indistinguíveis (mesmo 404) -- não confirma existência.
 */
async function assertLeadsGroupable(ctx: ApiContext, leadIds: readonly string[]): Promise<void> {
  const radarById = new Map<string, string | null>()
  for (const part of chunk(leadIds, LEAD_ID_CHUNK)) {
    const rows = unwrap(
      // Lead anonimizado por LGPD é tratado como inexistente (404), como em GET /leads/:id.
      await ctx.sb.from('leads').select('id,radar_status').in('id', part).eq('org_id', ctx.orgId).is('lgpd_erased_at', null),
    ) as Array<{ id: string; radar_status: string | null }> | null
    for (const row of rows ?? []) radarById.set(row.id, row.radar_status ?? null)
  }
  const missing = leadIds.filter((id) => !radarById.has(id))
  if (missing.length > 0) {
    throw new ApiError(404, 'not_found', 'Um ou mais leads não foram encontrados. Nenhum lead foi adicionado.', {
      details: { lead_ids: missing },
    })
  }
  const blocked = leadIds.filter((id) => !GROUPABLE_RADAR_STATUS.has(radarById.get(id) ?? null))
  if (blocked.length > 0) {
    throw errors.unprocessable(
      'Oportunidades do Radar ainda não aceitas não podem entrar em grupos. Nenhum lead foi adicionado.',
      { lead_ids: blocked, reason: 'radar_opportunity_not_accepted' },
    )
  }
}

/**
 * `lead_in_group` para cada vínculo NOVO. A UI dispara isso por um trigger de banco
 * com net.http_post (assíncrono), mas esse trigger pula service_role -- então a rota
 * usa a MESMA via numa RPC só (api_fire_lead_in_group, migration 577). Antes eram até
 * 200 chamadas síncronas ao trigger-processor (~200 s, contra os 60 s do runtime), e o
 * retry do cliente via `ignoreDuplicates` nunca mais disparava as automações.
 * Nunca lança: os vínculos já estão gravados.
 */
async function fireLeadInGroupEvents(ctx: ApiContext, groupId: string, leadIds: readonly string[]): Promise<void> {
  if (leadIds.length === 0) return
  const { error } = await ctx.sb.rpc('api_fire_lead_in_group', {
    p_org_id: ctx.orgId,
    p_group_id: groupId,
    p_lead_ids: [...leadIds],
  })
  if (error) {
    console.warn(`[api-v1] falha ao disparar lead_in_group para ${leadIds.length} lead(s): ${error.message}`)
  }
}

/**
 * Keyset de `lead_group_members` (a tabela não tem `created_at`: o instante do
 * vínculo é `added_at`). O cursor já passou por decodeCursor (formato exato de
 * timestamptz/uuid), então é seguro interpolar -- mesma garantia de keysetOrFilter.
 */
function memberKeysetFilter(cursor: PageCursor): string {
  return `added_at.lt.${cursor.createdAt},and(added_at.eq.${cursor.createdAt},id.lt.${cursor.id})`
}

function memberPage(rows: MemberRow[], limit: number): { items: MemberRow[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null }
  const items = rows.slice(0, limit)
  const last = items[items.length - 1]
  return { items, nextCursor: encodeCursor(last.added_at, last.id) }
}

export const groupRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/groups',
    scope: 'groups:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista os grupos de leads da organização, com a contagem de membros',
    handler: async (ctx) => {
      const page = parsePage(ctx.query)
      const { q } = searchSchema.parse({ q: ctx.query.get('q') || undefined })

      let query = ctx.sb.from('lead_groups').select(GROUP_SELECT)
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(page.limit + 1)
      // Busca "contém" no nome: ilike numa coluna só, com curingas escapados.
      if (q) query = query.ilike('name', `%${escapeLike(q)}%`)
      if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

      const rows = (unwrap(await query) as GroupRow[] | null) ?? []
      const { items, nextCursor } = pageResult(rows, page.limit)
      return list(items.map(toGroupView), { nextCursor })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/groups/:id',
    scope: 'groups:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de um grupo de leads (inclui a contagem de membros)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      return ok(toGroupView(await findGroup(ctx, id)))
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/groups',
    scope: 'groups:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria um grupo de leads (nome único por organização)',
    handler: async (ctx) => {
      const body = createSchema.parse(await ctx.body())
      const row = {
        org_id: ctx.orgId,
        name: body.name,
        description: normalizeDescription(body.description),
        // Sem cor/ícone enviados, valem os defaults do banco (mesmos da UI).
        ...(body.color ? { color: body.color } : {}),
        ...(body.icon ? { icon: body.icon } : {}),
      }
      const res = await ctx.sb.from('lead_groups').insert(row).select(GROUP_COLUMNS).single()
      throwIfDuplicateName(res.error)
      const group = unwrap(res) as GroupRow

      ctx.audit({ action: 'group_created', entityName: group.name, metadata: { group_id: group.id } })
      return created(toGroupView(group))
    },
  }),

  defineRoute({
    method: 'PATCH',
    path: '/groups/:id',
    scope: 'groups:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Altera nome, descrição, cor ou ícone de um grupo de leads',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      const body = updateSchema.parse(await ctx.body())
      if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')
      const patch = body.description === undefined
        ? body
        : { ...body, description: normalizeDescription(body.description) }

      const res = await ctx.sb.from('lead_groups').update(patch)
        .eq('id', id).eq('org_id', ctx.orgId).select('id').maybeSingle()
      throwIfDuplicateName(res.error)
      if (!unwrap(res)) throw errors.notFound('Grupo')

      const group = await findGroup(ctx, id)
      ctx.audit({ action: 'group_updated', entityName: group.name, metadata: { group_id: id, changed: Object.keys(patch) } })
      return ok(toGroupView(group))
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/groups/:id',
    scope: 'groups:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Exclui um grupo de leads (os leads não são apagados, só saem do grupo)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      await requireOwnerOrAdmin(ctx)
      const group = await findGroup(ctx, id)
      await assertNoRecurringSchedule(ctx, id)

      const res = await ctx.sb.from('lead_groups').delete().eq('id', id).eq('org_id', ctx.orgId).select('id')
      if (res.error?.code === '23514') throw groupInUseError()
      const removed = unwrap(res) as unknown[] | null
      if (!removed || removed.length === 0) throw errors.notFound('Grupo')

      const membersUnlinked = memberCountOf(group)
      ctx.audit({
        action: 'group_deleted',
        entityName: group.name,
        metadata: { group_id: id, members_unlinked: membersUnlinked },
      })
      return deleted(id, { members_unlinked: membersUnlinked })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/groups/:id/members',
    scope: 'groups:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Leads de um grupo (mais recentemente adicionados primeiro), paginado por cursor. Exige que o dono do token possa exportar leads',
    handler: async (ctx) => {
      assertCanExportLeads(ctx)
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      const page = parsePage(ctx.query)
      await requireGroup(ctx, id)

      // `leads!inner` + filtro em leads.org_id: o lead também tem que ser desta org
      // (defesa em profundidade -- o vínculo e o lead já são da org por construção).
      let query = ctx.sb.from('lead_group_members')
        .select(`id,lead_id,added_at,leads!inner(${LEAD_SELECT})`)
        .eq('org_id', ctx.orgId).eq('group_id', id)
        .eq('leads.org_id', ctx.orgId)
        // LGPD: lead anonimizado não aparece como membro (GET /leads já o esconde).
        .is('leads.lgpd_erased_at', null)
        .order('added_at', { ascending: false }).order('id', { ascending: false })
        .limit(page.limit + 1)
      if (page.cursor) query = query.or(memberKeysetFilter(page.cursor))

      const rows = (unwrap(await query) as MemberRow[] | null) ?? []
      const { items, nextCursor } = memberPage(rows, page.limit)
      return list(items.map(toMemberView), { nextCursor })
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/groups/:id/members',
    scope: 'groups:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Adiciona leads a um grupo (até 200 por chamada; quem já está no grupo é ignorado)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      const body = addMembersSchema.parse(await ctx.body())
      // Minúsculas + sem repetidos: os ids que voltam do banco são minúsculos.
      const leadIds = Array.from(new Set(body.lead_ids.map((leadId) => leadId.toLowerCase())))
      const group = await requireGroup(ctx, id)
      await assertLeadsGroupable(ctx, leadIds)

      const rows = leadIds.map((leadId) => ({ group_id: id, lead_id: leadId, org_id: ctx.orgId }))
      const inserted = unwrap(
        await ctx.sb.from('lead_group_members')
          .upsert(rows, { onConflict: 'group_id,lead_id', ignoreDuplicates: true })
          .select('lead_id'),
      ) as Array<{ lead_id: string }> | null
      // Com ignoreDuplicates o PostgREST devolve SÓ as linhas realmente inseridas.
      const addedIds = (inserted ?? []).map((row) => row.lead_id)

      await fireLeadInGroupEvents(ctx, id, addedIds)
      if (addedIds.length > 0) {
        ctx.audit({
          action: 'group_member_added',
          entityName: group.name,
          metadata: { group_id: id, added_count: addedIds.length, lead_ids: addedIds },
        })
      }
      return ok({
        group_id: id,
        requested: leadIds.length,
        added: addedIds.length,
        already_in_group: leadIds.length - addedIds.length,
        added_lead_ids: addedIds,
      })
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/groups/:id/members/:lead_id',
    scope: 'groups:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Remove um lead de um grupo (o lead continua existindo)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do grupo')
      const leadId = requireUuid(ctx.params.lead_id, 'ID do lead')
      const group = await requireGroup(ctx, id)

      const removed = unwrap(
        await ctx.sb.from('lead_group_members').delete()
          .eq('org_id', ctx.orgId).eq('group_id', id).eq('lead_id', leadId).select('id'),
      ) as unknown[] | null
      if (!removed || removed.length === 0) throw new ApiError(404, 'not_found', 'O lead não faz parte deste grupo.')

      ctx.audit({
        action: 'group_member_removed',
        entityName: group.name,
        metadata: { group_id: id, lead_id: leadId },
      })
      return deleted(leadId, { group_id: id })
    },
  }),
]
