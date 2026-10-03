// Rotas de leads da API pública: listar, ler, criar, alterar e excluir; mais as
// ações por lead (notas, score, tags, etapa) em leads-actions.ts.
//
// PARIDADE COM A UI (princípio inegociável do dono): cada rota escreve pelo
// MESMO caminho da tela -- INSERT/UPDATE/DELETE direto em `leads` com os
// triggers de banco que a UI também aciona (cota de base `_trg_enforce_and_count
// _leads_insert`, `validate_lead_status`, contagem/log de exclusão, score...),
// ou as mesmas RPCs atômicas. O gateway usa service_role, então o que na UI é
// RLS/`auth.uid()`/`my_org_id()` é REPLICADO em código (filtro org_id em toda
// query, regra de duplicata, regra de atribuição de responsável).
//
// Colunas de `leads` que NUNCA saem (LEAD_SELECT, lead-fields.ts): score_factors,
// base_score, behavioral_score_delta, ai_notes, consent_ip/user_agent/notice_version,
// photo_url/photo_reference, radar_*, contact_*, processing_at, lgpd_erased_at,
// email_source, phone_digits. Colunas que NUNCA entram: org_id, created_by,
// source, source_id, lead_score (use POST /leads/:id/score), unsubscribed_*, consent_*.

import { created, deleted, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { LEAD_SELECT } from '../lead-fields.ts'
import { ApiError, assertCanExportLeads, defineRoute, errors, type RouteDef } from '../types.ts'
import { fireAutomationEvent } from '../effects.ts'
import {
  assertCanAssign,
  assertStatusAllowed,
  findDuplicateLead,
  fireStatusChangedEvent,
  fireTagAddedEvents,
  leadIdParam,
  loadFavoriteLeadIds,
  loadVisibleLead,
  type PublicLead,
  RADAR_VISIBLE_FILTER,
  readPublicLead,
  applyLeadCustomFieldChanges,
  removeLeadPhoto,
  resolveCustomFieldChanges,
  resolveCustomFields,
  setUserFavorite,
  withUserFavorites,
} from './leads-db.ts'
import { leadActionRoutes } from './leads-actions.ts'
import {
  blankStringsToNull,
  buildSearchOrFilter,
  createLeadSchema,
  invalidField,
  listQuerySchema,
  sanitizeSearchTerm,
  tagContainsLiteral,
  tagsAdded,
  toLeadColumns,
  uniqueTagsCI,
  updateLeadSchema,
} from './leads-input.ts'

const NIL_UUID = '00000000-0000-0000-0000-000000000000'

/**
 * 409 duplicate_lead, igual para o pré-check do POST /leads e para a corrida que o trigger do banco
 * pega (migration 584). `duplicate` nulo = o vencedor já não é visível (apagado/anonimizado entre os
 * dois passos): continua sendo duplicata, só sem apontar um id.
 */
function duplicateLeadError(duplicate: { id: string; visible: boolean } | null): ApiError {
  if (duplicate && !duplicate.visible) {
    // Oportunidade do Radar ainda não aceita (ou recusada): a tela e GET /leads/:id não a mostram, então
    // apontar o id seria apontar pra um lead inacessível. Continua sendo duplicata (mesma regra do importador
    // de CSV: aceitar depois geraria dois leads iguais), mas diz o motivo real.
    return new ApiError(409, 'duplicate_lead',
      'Já existe uma oportunidade do Radar com este telefone ou site (ainda não aceita ou recusada). Aceite-a no app em vez de criar de novo.', {
        details: { reason: 'radar_opportunity' },
      })
  }
  return new ApiError(409, 'duplicate_lead', 'Já existe um lead com este telefone ou site nesta organização.',
    duplicate ? { details: { existing_lead_id: duplicate.id } } : {})
}

type ListFilters = ReturnType<typeof listQuerySchema.parse>

/**
 * Aplica os filtros da listagem. Cada valor já foi validado por listQuerySchema
 * (nada de texto livre cru em filtro). SÍNCRONA DE PROPÓSITO: o builder do
 * supabase-js é "thenable" -- devolvê-lo de uma função `async` faria o `await`
 * EXECUTAR a consulta antes de terminar de montá-la.
 */
// deno-lint-ignore no-explicit-any
function applyListFilters(query: any, f: ListFilters, favoriteIds: string[] | null): any {
  let q = query
  if (f.status) q = q.eq('status', f.status)
  if (f.source) q = q.eq('source', f.source)
  if (f.assigned_to) q = q.eq('assigned_to', f.assigned_to)
  if (f.whatsapp_valid !== undefined) q = q.eq('whatsapp_valid', f.whatsapp_valid)
  // [created_after, created_before): intervalo semiaberto -- sincronização
  // incremental sem repetir nem perder a linha da fronteira.
  if (f.created_after) q = q.gte('created_at', f.created_after)
  if (f.created_before) q = q.lt('created_at', f.created_before)
  // Operador `cs` com literal de array escapado: o `.contains()` do cliente não
  // aspeia os elementos (uma tag com espaço/aspas quebraria o filtro).
  if (f.tag) q = q.filter('tags', 'cs', tagContainsLiteral(f.tag))

  if (f.q !== undefined) {
    const term = sanitizeSearchTerm(f.q)
    if (term === '') throw invalidField('q', 'informe ao menos um caractere de busca (vírgulas, parênteses, aspas e * são ignorados).')
    q = q.or(buildSearchOrFilter(term))
  }

  if (f.is_favorite !== undefined && favoriteIds !== null) {
    // Favorito é por usuário (lead_favorites): mesma técnica `id IN (...)` da UI
    // (SmartLists.tsx), mas com teto explícito. Os ids vêm do banco (uuid), não do cliente.
    const ids = favoriteIds.length > 0 ? favoriteIds : [NIL_UUID]
    q = f.is_favorite ? q.in('id', ids) : q.not('id', 'in', `(${ids.join(',')})`)
  }
  return q
}

export const leadRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/leads',
    scope: 'leads:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista os leads da organização (paginação por cursor, com filtros). Exige que o dono do token possa exportar leads',
    handler: async (ctx) => {
      assertCanExportLeads(ctx)
      const filters = listQuerySchema.parse(Object.fromEntries(ctx.query))
      const page = parsePage(ctx.query)

      // Mesmos guards da tela de Leads (applyLeadFilters): oculta anonimizados
      // por LGPD e oportunidades do Radar ainda em triagem/recusadas.
      let query = ctx.sb.from('leads').select(LEAD_SELECT)
        .eq('org_id', ctx.orgId)
        .is('lgpd_erased_at', null)
        .or(RADAR_VISIBLE_FILTER)
      const favoriteIds = filters.is_favorite !== undefined ? await loadFavoriteLeadIds(ctx) : null
      query = applyListFilters(query, filters, favoriteIds)
      query = query
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(page.limit + 1)
      if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

      const rows = unwrap(await query) as Array<PublicLead & { created_at: string }>
      const { items, nextCursor } = pageResult(rows ?? [], page.limit)
      return list(await withUserFavorites(ctx, items), { nextCursor })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/leads/:id',
    scope: 'leads:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de um lead',
    handler: async (ctx) => {
      const lead = await loadVisibleLead<PublicLead>(ctx, leadIdParam(ctx), LEAD_SELECT)
      const [withFavorite] = await withUserFavorites(ctx, [lead])
      return ok(withFavorite)
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/leads',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria um lead manualmente (conta na base de leads do plano; bloqueia duplicata por telefone/site)',
    handler: async (ctx) => {
      const body = createLeadSchema.parse(blankStringsToNull(await ctx.body()))

      const status = body.status ?? 'novo'
      await assertStatusAllowed(ctx, status)
      if (body.assigned_to !== undefined && body.assigned_to !== null) {
        await assertCanAssign(ctx, body.assigned_to, null)
      }
      const customFields = await resolveCustomFields(ctx, body.custom_fields, {})

      // Mesma regra do importador de CSV (find_existing_duplicate_keys): telefone
      // (só dígitos) ou domínio do site idênticos a um lead existente da org.
      const duplicate = await findDuplicateLead(ctx, { phone: body.phone, website: body.website })
      if (duplicate) throw duplicateLeadError(duplicate)

      const row = {
        ...toLeadColumns(body),
        org_id: ctx.orgId,
        created_by: ctx.userId,
        source: 'api',
        source_id: null,
        status,
        tags: uniqueTagsCI(body.tags ?? []),
        custom_fields: customFields ?? {},
      }
      // Sem .single(): o trigger de cota devolve NULL (descarta a linha, sem erro)
      // quando a base do plano está cheia -- o INSERT "passa" com 0 linhas.
      const insertRes = await ctx.sb.from('leads').insert(row).select('id')
      if (insertRes.error?.code === '23505') {
        // CORRIDA (migration 584): o pré-check acima é um SELECT e o INSERT é outra chamada; outra criação
        // com o mesmo telefone/site pode ter commitado entre os dois. O trigger BEFORE INSERT de source='api'
        // levanta 23505 (lead com source_id NULL fora do índice único, então só ele pode ser a origem).
        // Reconsulta o vencedor e responde igual ao pré-check (QA ao vivo 2026-10-03: 10 POST simultâneos
        // com o mesmo telefone criavam até 8 leads).
        throw duplicateLeadError(await findDuplicateLead(ctx, { phone: body.phone, website: body.website }))
      }
      const inserted = unwrap(insertRes) as Array<{ id: string }> | null
      const id = inserted?.[0]?.id
      if (!id) {
        throw errors.planLimit(
          'Base de leads no limite do plano. Exclua leads que não precisa mais ou faça upgrade para continuar criando.',
        )
      }

      // Lê DEPOIS: o score é calculado por trigger AFTER INSERT, ausente do RETURNING.
      const lead = await readPublicLead(ctx, id)
      // Mesmo que a UI: o INSERT com tags só dispara `lead_created` (tag_added é
      // trigger de UPDATE). Source 'api' não está em BULK_IMPORT_SOURCES do motor.
      await fireAutomationEvent('lead_created', { org_id: ctx.orgId, lead_id: id, source: 'api' })
      ctx.audit({ action: 'lead_created', entityName: body.name, metadata: { lead_id: id } })
      return created(lead)
    },
  }),

  defineRoute({
    method: 'PATCH',
    path: '/leads/:id',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Atualiza parcialmente um lead (só os campos enviados; custom_fields faz merge)',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = updateLeadSchema.parse(blankStringsToNull(await ctx.body()))
      if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')
      // Mover de etapa é uma ação de funil: a rota irmã PUT /leads/:id/stage exige
      // pipeline:write, então o PATCH não pode ser um caminho mais barato pra mesma coisa.
      if (body.status !== undefined && !ctx.scopes.has('pipeline:write')) {
        throw errors.insufficientScope('pipeline:write')
      }

      const before = await loadVisibleLead<{
        id: string
        name: string
        status: string
        tags: string[] | null
        assigned_to: string | null
      }>(ctx, id, 'id,name,status,tags,assigned_to')

      const columns: Record<string, unknown> = toLeadColumns(body)
      if (body.status !== undefined) {
        await assertStatusAllowed(ctx, body.status)
        columns.status = body.status
      }
      if (body.assigned_to !== undefined) await assertCanAssign(ctx, body.assigned_to, before.assigned_to)
      if (body.tags !== undefined) columns.tags = uniqueTagsCI(body.tags)
      // custom_fields NÃO entra em `columns`: a mescla é atômica no banco (veja abaixo).
      const customFieldChanges = await resolveCustomFieldChanges(ctx, body.custom_fields)

      if (Object.keys(columns).length > 0) {
        const updated = unwrap(
          await ctx.sb.from('leads').update(columns)
            .eq('id', id).eq('org_id', ctx.orgId).is('lgpd_erased_at', null)
            .select('id'),
        ) as Array<{ id: string }> | null
        if (!updated || updated.length === 0) throw errors.notFound('Lead')
      }
      if (customFieldChanges) await applyLeadCustomFieldChanges(ctx, id, customFieldChanges)
      if (body.is_favorite !== undefined) await setUserFavorite(ctx, id, body.is_favorite)

      // Lê DEPOIS: triggers AFTER UPDATE (score) e BEFORE UPDATE (tag 'cliente'
      // automática ao converter) mudam linhas que o RETURNING não reflete.
      const lead = await readPublicLead(ctx, id)
      const afterTags = (lead.tags as string[] | null) ?? []
      if (typeof lead.status === 'string' && lead.status !== before.status) {
        await fireStatusChangedEvent(ctx, id, before.status, lead.status)
      }
      await fireTagAddedEvents(ctx, id, tagsAdded(before.tags ?? [], afterTags))

      ctx.audit({ action: 'lead_updated', entityName: before.name, metadata: { lead_id: id, fields: Object.keys(body) } })
      return ok(lead)
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/leads/:id',
    scope: 'leads:delete',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Exclui definitivamente um lead (devolve a vaga na base do plano)',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const lead = await loadVisibleLead<{ id: string; name: string; photo_url: string | null }>(
        ctx, id, 'id,name,photo_url',
      )

      // A UI faz DELETE físico (sem lixeira): Leads.tsx / Pipeline.tsx. Os triggers
      // trg_count_leads_deleted_capacity (devolve a vaga) e trg_log_leads_deleted
      // (log) rodam aqui também; as FKs filhas cascateiam igual.
      const removed = unwrap(
        await ctx.sb.from('leads').delete().eq('id', id).eq('org_id', ctx.orgId).select('id'),
      ) as Array<{ id: string }> | null
      if (!removed || removed.length === 0) throw errors.notFound('Lead')

      await removeLeadPhoto(ctx, lead.photo_url)
      ctx.audit({ action: 'lead_deleted', entityName: lead.name, metadata: { lead_id: id } })
      return deleted(id)
    },
  }),

  ...leadActionRoutes,
]
