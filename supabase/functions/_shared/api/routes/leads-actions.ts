// Ações sobre UM lead existente: notas, score, tags e etapa do funil.
//
// Todas partem de `loadVisibleLead` (lead da org, não anonimizado por LGPD, fora
// da triagem do Radar -- senão 404) e escrevem pelas RPCs atômicas que a UI e os
// motores de automação já usam (append_lead_note_atomic, update_lead_score_atomic,
// add/remove_lead_tag_atomic -- TODAS recebem p_org_id e filtram `WHERE id AND
// org_id`, conferido nas definições vivas), nunca por leitura-e-escrita em JS.
//
// Os webhooks de saída (lead.updated / lead.status_changed) saem dos triggers de
// banco (migration 572): não são emitidos aqui. Já os eventos de AUTOMAÇÃO são
// explícitos (`fireAutomationEvent`) porque os triggers fire_* ignoram service_role.

import { ok } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { defineRoute, errors, type RouteDef } from '../types.ts'
import {
  assertStatusAllowed,
  fireStatusChangedEvent,
  fireTagAddedEvents,
  leadIdParam,
  loadVisibleLead,
  readPublicLead,
  rpcTag,
} from './leads-db.ts'
import {
  addTagsSchema,
  formatNoteEntry,
  invalidField,
  MAX_NOTES_TOTAL,
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_LEAD,
  noteSchema,
  replaceTagsSchema,
  scoreSchema,
  stageSchema,
  tagsAdded,
  tagsMissingFrom,
  tagsRemoved,
  uniqueTagsCI,
} from './leads-input.ts'

interface LeadNameTags {
  id: string
  name: string
  tags: string[] | null
}

export const leadActionRoutes: RouteDef[] = [
  defineRoute({
    method: 'POST',
    path: '/leads/:id/notes',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Acrescenta uma nota (com data e hora) ao lead, sem apagar as anteriores',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = noteSchema.parse(await ctx.body())
      const lead = await loadVisibleLead<{ id: string; name: string; notes: string | null }>(ctx, id, 'id,name,notes')

      // Mesmo formato que a automação "adicionar nota" grava ("[02/10/2026, 14:30] texto").
      const entry = formatNoteEntry(body.text)
      // A UI limita o campo a 2000 caracteres; automações e a API acrescentam sem
      // esse freio, então a API impõe um teto TOTAL (o campo é devolvido em todo GET /leads).
      if ((lead.notes?.length ?? 0) + entry.length + 1 > MAX_NOTES_TOTAL) {
        throw errors.unprocessable(`As notas deste lead atingiram o limite de ${MAX_NOTES_TOTAL} caracteres.`)
      }

      const notes = unwrap(await ctx.sb.rpc('append_lead_note_atomic', {
        p_lead_id: id, p_org_id: ctx.orgId, p_entry: entry,
      })) as string | null
      if (notes === null) throw errors.notFound('Lead') // sumiu entre a leitura e a escrita

      ctx.audit({ action: 'lead_note_added', entityName: lead.name, metadata: { lead_id: id } })
      return ok(await readPublicLead(ctx, id))
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/leads/:id/score',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Ajusta o score do lead: define um valor, aumenta ou diminui (sempre entre 0 e 100)',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = scoreSchema.parse(await ctx.body())
      const lead = await loadVisibleLead<{ id: string; name: string; lead_score: number | null }>(
        ctx, id, 'id,name,lead_score',
      )

      // update_lead_score_atomic (viva): CASE por operação + clamp 0..100 + WHERE id AND org_id.
      // É a mesma RPC da automação "atualizar score" nos dois motores.
      unwrap(await ctx.sb.rpc('update_lead_score_atomic', {
        p_lead_id: id, p_org_id: ctx.orgId, p_operation: body.operation, p_delta: body.delta,
      }))

      const updated = await readPublicLead(ctx, id)
      ctx.audit({
        action: 'lead_score_changed',
        entityName: lead.name,
        metadata: {
          lead_id: id,
          operation: body.operation,
          delta: body.delta,
          previous_score: lead.lead_score,
          score: updated.lead_score,
        },
      })
      return ok(updated)
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/leads/:id/tags',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Adiciona uma tag ({ "tag": "..." }) ou várias ({ "tags": [...] }) ao lead',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = addTagsSchema.parse(await ctx.body())
      const requested = [...(body.tag !== undefined ? [body.tag] : []), ...(body.tags ?? [])]
      if (requested.length === 0) throw invalidField('tag', 'envie "tag" ou "tags".')

      const lead = await loadVisibleLead<LeadNameTags>(ctx, id, 'id,name,tags')
      const current = lead.tags ?? []
      // Case-insensitive, como o TagPicker da UI: "VIP" não entra ao lado de "vip".
      const missing = tagsMissingFrom(current, requested)
      if (current.length + missing.length > MAX_TAGS_PER_LEAD) {
        throw errors.unprocessable(`Um lead pode ter no máximo ${MAX_TAGS_PER_LEAD} tags.`)
      }

      const added: string[] = []
      for (const tag of missing) {
        if (await rpcTag(ctx, 'add_lead_tag_atomic', id, tag)) added.push(tag)
      }
      if (added.length > 0) {
        ctx.audit({ action: 'lead_tag_added', entityName: lead.name, metadata: { lead_id: id, tags: added } })
        await fireTagAddedEvents(ctx, id, added)
      }
      return ok(await readPublicLead(ctx, id))
    },
  }),

  defineRoute({
    method: 'PUT',
    path: '/leads/:id/tags',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Substitui TODAS as tags do lead pela lista enviada ({ "tags": [...] })',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = replaceTagsSchema.parse(await ctx.body())
      const lead = await loadVisibleLead<LeadNameTags>(ctx, id, 'id,name,tags')

      // Diferença EXATA (é o que o banco enxerga: "vip" -> "VIP" remove uma e
      // adiciona outra). Entrada deduplicada sem diferenciar maiúsculas.
      const before = lead.tags ?? []
      const wanted = uniqueTagsCI(body.tags)
      const added: string[] = []
      const removed: string[] = []
      for (const tag of tagsRemoved(before, wanted)) {
        if (await rpcTag(ctx, 'remove_lead_tag_atomic', id, tag)) removed.push(tag)
      }
      for (const tag of tagsAdded(before, wanted)) {
        if (await rpcTag(ctx, 'add_lead_tag_atomic', id, tag)) added.push(tag)
      }

      if (added.length > 0 || removed.length > 0) {
        ctx.audit({
          action: 'lead_tags_replaced',
          entityName: lead.name,
          metadata: { lead_id: id, added, removed },
        })
        await fireTagAddedEvents(ctx, id, added)
      }
      return ok(await readPublicLead(ctx, id))
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/leads/:id/tags/:tag',
    scope: 'leads:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Remove uma tag do lead',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const wanted = ctx.params.tag
      if (wanted.length > MAX_TAG_LENGTH) throw errors.invalid('Tag inválida.')

      const lead = await loadVisibleLead<LeadNameTags>(ctx, id, 'id,name,tags')
      const current = lead.tags ?? []
      // Grafia exata primeiro; senão tolera diferença de maiúsculas/minúsculas.
      const stored = current.find((t) => t === wanted) ??
        current.find((t) => t.toLowerCase() === wanted.toLowerCase())
      if (stored === undefined) throw errors.notFound('Tag')

      if (!(await rpcTag(ctx, 'remove_lead_tag_atomic', id, stored))) throw errors.notFound('Tag')
      ctx.audit({ action: 'lead_tag_removed', entityName: lead.name, metadata: { lead_id: id, tag: stored } })
      return ok(await readPublicLead(ctx, id))
    },
  }),

  defineRoute({
    method: 'PUT',
    path: '/leads/:id/stage',
    scope: 'pipeline:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Move o lead para outra etapa do funil ({ "status": "..." }), como arrastar no Kanban',
    handler: async (ctx) => {
      const id = leadIdParam(ctx)
      const body = stageSchema.parse(await ctx.body())
      const lead = await loadVisibleLead<{ id: string; name: string; status: string }>(ctx, id, 'id,name,status')
      await assertStatusAllowed(ctx, body.status)

      // Já está na etapa: 200 sem escrever e sem disparar evento (idempotente).
      if (lead.status === body.status) return ok(await readPublicLead(ctx, id))

      // Compare-and-swap, igual ao Kanban (KanbanBoard.tsx): só move se a etapa no
      // banco ainda é a que lemos -- dois movimentos simultâneos não se sobrescrevem em silêncio.
      const moved = unwrap(
        await ctx.sb.from('leads').update({ status: body.status })
          .eq('id', id).eq('org_id', ctx.orgId).eq('status', lead.status)
          .is('lgpd_erased_at', null)
          .select('id'),
      ) as Array<{ id: string }> | null
      if (!moved || moved.length === 0) {
        throw errors.conflict('O lead mudou de etapa enquanto a requisição era processada. Consulte o lead e tente novamente.')
      }

      await fireStatusChangedEvent(ctx, id, lead.status, body.status)
      ctx.audit({
        action: 'lead_stage_changed',
        entityName: lead.name,
        metadata: { lead_id: id, from: lead.status, to: body.status },
      })
      return ok(await readPublicLead(ctx, id))
    },
  }),
]
