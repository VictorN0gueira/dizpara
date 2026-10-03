// Webhooks de saída pela API: o integrador registra o próprio endpoint,
// escolhe os eventos e acompanha as entregas. Toda regra de negócio (limite do
// plano, HTTPS obrigatório, segredo no Vault, auditoria) mora nas RPCs núcleo
// da migration 569 -- aqui só se valida a entrada e se chama a RPC com a org e
// o ator do TOKEN (nunca algo que o cliente enviou).

import { accepted, created, deleted, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import { classifyWebhookHost } from '../url-guard.ts'
import { type ApiContext, defineRoute, errors, type RouteDef } from '../types.ts'

/** Deve bater com `api_webhook_event_types()` (migration 568) -- há teste de paridade. */
export const WEBHOOK_EVENTS = [
  'lead.created',
  'lead.updated',
  'lead.status_changed',
  'message.received',
  'campaign.completed',
  'form.submitted',
] as const

const createSchema = s.object({
  name: s.string({ min: 1, max: 100 }),
  url: s.url({ httpsOnly: true, publicHostOnly: true }),
  events: s.array(s.enum(WEBHOOK_EVENTS), { min: 1, unique: true }),
})

const updateSchema = s.object({
  name: s.string({ min: 1, max: 100 }).optional(),
  url: s.url({ httpsOnly: true, publicHostOnly: true }).optional(),
  events: s.array(s.enum(WEBHOOK_EVENTS), { min: 1, unique: true }).optional(),
  status: s.enum(['active', 'paused'] as const).optional(),
})

const DELIVERY_FIELDS = [
  'id', 'endpoint_id', 'event_type', 'status', 'attempts', 'max_attempts', 'next_retry_at',
  'last_attempt_at', 'response_code', 'response_snippet', 'last_error', 'created_at', 'delivered_at',
] as const
const DELIVERY_COLUMNS = DELIVERY_FIELDS.join(',')

/** Eventos que só levam contagens/teste: o payload e o eco do receptor não têm dados de pessoas. */
const NON_PII_EVENTS: readonly string[] = ['campaign.completed', 'webhook.ping']

/**
 * Menor privilégio (revisão independente 2026-10-03): `webhooks:manage` sozinho não pode virar um canal de exportação de leads.
 * Assinar evento com dados de pessoas, mudar o destino de um endpoint, ler o payload de uma entrega e reenviá-la exigem TAMBÉM
 * `leads:read` no token; `campaign.completed` (só contagens) e pausar/renomear continuam só com `webhooks:manage`.
 */
const carriesPeople = (event: string): boolean => !NON_PII_EVENTS.includes(event)

function assertTokenReadsLeads(ctx: Pick<ApiContext, 'scopes'>): void {
  if (!ctx.scopes.has('leads:read')) throw errors.insufficientScope('leads:read')
}

/** Quem pode ver dados de pessoas nas entregas: o DONO exporta leads E o TOKEN lê leads. */
const canSeePeople = (ctx: Pick<ApiContext, 'canExportLeads' | 'scopes'>): boolean =>
  ctx.canExportLeads && ctx.scopes.has('leads:read')

/**
 * O payload guarda o lead, a mensagem ou a resposta de formulário COMPLETOS (até 30 dias) e o
 * `response_snippet` pode ecoar o corpo enviado: quem não pode exportar leads (migrations
 * 579/580) vê só os metadados da entrega -- mesma regra do wrapper SQL da tela.
 */
export function redactDeliveryForNonExporter(
  delivery: Record<string, unknown>,
  canExportLeads: boolean,
): Record<string, unknown> {
  if (canExportLeads || NON_PII_EVENTS.includes(String(delivery.event_type))) return delivery
  const redacted: Record<string, unknown> = { ...delivery, response_snippet: null }
  if ('payload' in delivery) {
    redacted.payload = { redacted: true, reason: 'Exige a permissão de exportar leads.' }
  }
  return redacted
}

// A RPC devolve a linha INTEIRA (to_jsonb). Allow-list explícita: org_id/claimed_at
// e qualquer coluna interna futura da tabela nunca saem pela API.
function toPublicDelivery(row: unknown, canExportLeads: boolean): Record<string, unknown> {
  const source = (row ?? {}) as Record<string, unknown>
  const picked: Record<string, unknown> = {}
  for (const key of [...DELIVERY_FIELDS, 'payload']) {
    if (key in source) picked[key] = source[key]
  }
  return redactDeliveryForNonExporter(picked, canExportLeads)
}

/**
 * LGPD: apagar ou anonimizar um lead não limpa as entregas de webhook que o citam (ficam 7/30 dias no
 * histórico) e o detalhe devolvia nome, e-mail e telefone de quem já foi excluído (QA 2026-10-03).
 * QUALQUER evento cujo payload cite um lead (`data.lead.id`: lead.*, message.received e form.submitted levam
 * nome/e-mail/telefone/mensagem/respostas) e cujo lead não existe mais (ou foi anonimizado) sai com payload e
 * eco redigidos. Só vira filtro o id que for UUID válido, em lotes pequenos (a URL do PostgREST tem limite).
 */
const LEAD_LOOKUP_CHUNK = 50

function leadIdOf(payload: unknown): string | null {
  const id = (payload as { data?: { lead?: { id?: unknown } } } | null | undefined)?.data?.lead?.id
  return typeof id === 'string' && isUuid(id) ? id : null
}

/** Dos ids pedidos, os que ainda são leads vivos (da org do token e não anonimizados). */
async function liveLeadIds(ctx: ApiContext, ids: readonly string[]): Promise<Set<string>> {
  const live = new Set<string>()
  for (let i = 0; i < ids.length; i += LEAD_LOOKUP_CHUNK) {
    const rows = unwrap(
      await ctx.sb.from('leads').select('id').in('id', ids.slice(i, i + LEAD_LOOKUP_CHUNK))
        .eq('org_id', ctx.orgId).is('lgpd_erased_at', null),
    ) as Array<{ id: string }> | null
    for (const row of rows ?? []) live.add(row.id)
  }
  return live
}

const DELETED_LEAD_PAYLOAD = { redacted: true, reason: 'O lead deste evento foi excluído.' }

async function redactDeletedLead(
  ctx: ApiContext,
  delivery: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const leadId = leadIdOf(delivery.payload)
  if (!leadId) return delivery
  if ((await liveLeadIds(ctx, [leadId])).has(leadId)) return delivery
  return { ...delivery, response_snippet: null, payload: DELETED_LEAD_PAYLOAD }
}

/**
 * Listagem: o `payload` não vem na seleção (só `lead_ref`, o id do lead extraído no banco), mas o eco do receptor
 * (`response_snippet`) pode repetir o corpo enviado. Entrega de lead que não existe mais perde o eco.
 */
async function redactDeletedLeadEchoes(
  ctx: ApiContext,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const refs = rows.map((row) => (typeof row.lead_ref === 'string' && isUuid(row.lead_ref) ? row.lead_ref : null))
  const live = await liveLeadIds(ctx, [...new Set(refs.filter((ref): ref is string => ref !== null))])
  return rows.map(({ lead_ref: _ref, ...row }, i) => {
    const ref = refs[i]
    return ref !== null && !live.has(ref) ? { ...row, response_snippet: null } : row
  })
}

/**
 * Recusa já no cadastro o domínio que RESOLVE para IP interno/reservado (ex.: 127.0.0.1.nip.io): o despacho o
 * recusaria em toda entrega e o endpoint nasceria morto, sem aviso (QA 2026-10-03). Mesma regra do despacho
 * (classifyWebhookHost). Domínio sem registro DNS ainda é aceito: pode ser configurado depois, e o despacho
 * confere de novo a cada entrega (rebinding).
 */
async function assertUrlResolvesPublic(url: string): Promise<void> {
  if ((await classifyWebhookHost(url)) === 'blocked') {
    throw errors.invalid(
      'O endereço do webhook resolve para um IP privado, interno ou reservado: use um domínio público acessível pela internet.',
    )
  }
}

/**
 * Contexto do token para a auditoria que as RPCs de gestão gravam (api_webhook_create/update/
 * rotate_secret/delete). O log é feito DENTRO delas porque a tela usa as mesmas funções; sem estes dois
 * parâmetros o evento saía sem `via='api'`, `token_id` e `request_id` (QA ao vivo 2026-10-03).
 */
function auditContext(ctx: { tokenId: string; requestId: string }): { p_token_id: string; p_request_id: string } {
  return { p_token_id: ctx.tokenId, p_request_id: ctx.requestId }
}

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

export const webhookRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/webhooks/endpoints',
    scope: 'webhooks:manage',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista os endpoints de webhook da organização',
    handler: async (ctx) => {
      const rows = unwrap(await ctx.sb.rpc('api_webhook_list', { p_org_id: ctx.orgId })) as unknown[]
      return ok(rows)
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/webhooks/endpoints',
    scope: 'webhooks:manage',
    rateClass: 'write',
    // Sem Idempotency-Key DE PROPÓSITO: a resposta carrega o segredo whsec_ em claro
    // e o gateway guardaria essa resposta por 24 h em api_idempotency_keys (fora do
    // Vault, e nos backups), além de devolvê-la a quem repetisse a chave. O mesmo
    // vale pra rotate-secret.
    idempotency: 'none',
    summary: 'Registra um endpoint de webhook (o segredo de assinatura é mostrado UMA vez)',
    handler: async (ctx) => {
      const body = createSchema.parse(await ctx.body())
      if (body.events.some(carriesPeople)) assertTokenReadsLeads(ctx)
      await assertUrlResolvesPublic(body.url)
      const result = unwrap(await ctx.sb.rpc('api_webhook_create', {
        p_org_id: ctx.orgId,
        p_actor_id: ctx.userId,
        p_name: body.name,
        p_url: body.url,
        p_events: body.events,
        ...auditContext(ctx),
      })) as { id: string; name: string }
      // A RPC já registra 'api_webhook_registered' em org_activity_log (com via/token_id/request_id).
      return created(result)
    },
  }),

  defineRoute({
    method: 'PATCH',
    path: '/webhooks/endpoints/:id',
    scope: 'webhooks:manage',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Altera nome, URL, eventos ou pausa/reativa um endpoint',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do endpoint')
      const body = updateSchema.parse(await ctx.body())
      if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')
      // trocar o destino (a URL) de um endpoint que pode ter eventos de pessoas, ou assinar um desses eventos, exige leads:read
      if (body.url !== undefined || (body.events?.some(carriesPeople) ?? false)) assertTokenReadsLeads(ctx)
      if (body.url !== undefined) await assertUrlResolvesPublic(body.url)
      unwrap(await ctx.sb.rpc('api_webhook_update', {
        p_org_id: ctx.orgId,
        p_actor_id: ctx.userId,
        p_endpoint_id: id,
        p_name: body.name ?? null,
        p_url: body.url ?? null,
        p_events: body.events ?? null,
        p_status: body.status ?? null,
        ...auditContext(ctx),
      }))
      const rows = unwrap(await ctx.sb.rpc('api_webhook_list', { p_org_id: ctx.orgId })) as Array<{ id: string }>
      return ok(rows.find((r) => r.id === id) ?? { id })
    },
  }),

  defineRoute({
    method: 'DELETE',
    path: '/webhooks/endpoints/:id',
    scope: 'webhooks:manage',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Remove um endpoint (e apaga o segredo e o histórico de entregas)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do endpoint')
      unwrap(await ctx.sb.rpc('api_webhook_delete', {
        p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_endpoint_id: id, ...auditContext(ctx),
      }))
      return deleted(id)
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/webhooks/endpoints/:id/rotate-secret',
    scope: 'webhooks:manage',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Gera um novo segredo de assinatura (o anterior deixa de valer; o novo aparece UMA vez)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do endpoint')
      const result = unwrap(await ctx.sb.rpc('api_webhook_rotate_secret', {
        p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_endpoint_id: id, ...auditContext(ctx),
      }))
      return ok(result)
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/webhooks/endpoints/:id/ping',
    scope: 'webhooks:manage',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Envia um evento de teste (webhook.ping) para o endpoint',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do endpoint')
      const deliveryId = unwrap(await ctx.sb.rpc('api_webhook_ping', {
        p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_endpoint_id: id,
      })) as string
      return accepted({ delivery_id: deliveryId })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/webhooks/endpoints/:id/deliveries',
    scope: 'webhooks:manage',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Histórico de entregas de um endpoint (mais recentes primeiro)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID do endpoint')
      const page = parsePage(ctx.query)

      const endpoint = unwrap(await ctx.sb.from('api_webhook_endpoints').select('id').eq('id', id).eq('org_id', ctx.orgId).maybeSingle())
      if (!endpoint) throw errors.notFound('Endpoint')

      let query = ctx.sb.from('api_webhook_deliveries').select(`${DELIVERY_COLUMNS},lead_ref:payload->data->lead->>id`)
        .eq('org_id', ctx.orgId).eq('endpoint_id', id)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(page.limit + 1)
      if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

      const rows = unwrap(await query) as Array<{ id: string; created_at: string; event_type: string }>
      const { items, nextCursor } = pageResult(rows, page.limit)
      const withoutDeletedEchoes = await redactDeletedLeadEchoes(ctx, items)
      return list(withoutDeletedEchoes.map((item) => redactDeliveryForNonExporter(item, canSeePeople(ctx))), { nextCursor })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/webhooks/deliveries/:id',
    scope: 'webhooks:manage',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma entrega, incluindo o payload enviado',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID da entrega')
      const row = unwrap(await ctx.sb.rpc('api_webhook_get_delivery', { p_org_id: ctx.orgId, p_delivery_id: id }))
      const delivery = toPublicDelivery(row, canSeePeople(ctx))
      return ok(await redactDeletedLead(ctx, delivery))
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/webhooks/deliveries/:id/redeliver',
    scope: 'webhooks:manage',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Reenvia uma entrega já concluída ou esgotada (mesmo evento, nova tentativa)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID da entrega')
      // reenviar um evento com dados de pessoas exige leads:read no token (a RPC checa a permissão do DONO e a do criador)
      if (!ctx.scopes.has('leads:read')) {
        const row = unwrap(
          await ctx.sb.from('api_webhook_deliveries').select('event_type').eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
        ) as { event_type?: string } | null
        if (row && carriesPeople(String(row.event_type))) throw errors.insufficientScope('leads:read')
      }
      const newId = unwrap(await ctx.sb.rpc('api_webhook_redeliver', {
        p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_delivery_id: id,
      })) as string
      return accepted({ delivery_id: newId })
    },
  }),
]
