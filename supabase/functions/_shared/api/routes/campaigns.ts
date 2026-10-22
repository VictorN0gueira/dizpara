// Campanhas pela API pública: leitura (lista, detalhe, destinatários) e controle
// (disparar, pausar, retomar, reiniciar) de campanhas. A criação (POST /campaigns)
// vive em campaigns-create.ts -- este arquivo só monta `campaignRoutes` juntando
// as próprias rotas com `campaignCreateRoutes`. A mecânica compartilhada de ação
// (carregar com pré-condições, disparar via Edge Function) vive em
// campaigns-actions.ts, importada pelos dois (ver comentário lá sobre por que o
// split evita import circular).
//
// PRINCÍPIO: nada aqui é caminho paralelo. Disparar/retomar reusam as MESMAS Edge
// Functions que o botão da UI chama (send-whatsapp / send-email) -- é nelas que a
// cota mensal de campanhas WhatsApp é debitada (try_count_whatsapp_campaign_
// dispatch, idempotente por campanha), o aquecimento/anti-ban é aplicado e o
// limite diário é respeitado. Pausar/retomar/reiniciar usam as RPCs
// api_campaign_* da migration 573 (cópia fiel das RPCs da UI, que dependem de
// auth.uid() e não funcionam com service_role).
//
// ARMADILHA CRÍTICA (confirmada lendo send-whatsapp/index.ts:360-362 e
// send-email/index.ts:232-248): chamadas com a SERVICE KEY não filtram a campanha
// por org (`callerOrgId = null`). Por isso TODA rota que invoca uma Edge Function
// carrega a campanha com `.eq('org_id', ctx.orgId)` ANTES e devolve 404 se não for
// da org -- sem isso um token poderia disparar a campanha de outra organização.

import { accepted, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import { ApiError, assertCanExportLeads, defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'
import {
  assertDispatchable,
  assertSendReady,
  CAMPAIGN_CHANNELS,
  type DispatchSummary,
  invokeSendFunction,
  loadActionRow,
  performDispatch,
  requireOwnerOrAdmin,
  takeDispatchLock,
  type ActionRow,
} from './campaigns-actions.ts'
import { campaignCreateRoutes } from './campaigns-create.ts'

const CAMPAIGN_STATUSES = ['rascunho', 'agendada', 'enviando', 'concluida', 'pausada', 'erro'] as const
const CAMPAIGN_TYPES = ['prospecting', 'marketing', 'sequence'] as const
const RECIPIENT_STATUSES = ['pendente', 'processando', 'enviado', 'falhou', 'pulado', 'abriu', 'clicou'] as const

// Regras de estado espelhadas da UI (CampaignDetail.tsx) e das RPCs vivas:
//   Disparar: só 'rascunho' (a lista da UI também mostra "Enviar" em 'erro', mas a
//             Edge Function devolve 200 "Campanha erro" sem enviar nada -- aqui
//             vira um 409 honesto apontando /restart).
//   Pausar:   'enviando' | 'agendada' (pause_campaign).
//   Retomar:  'pausada' (resume_campaign).
//   Reiniciar: 'concluida' | 'pausada' | 'erro' (botão da UI); a RPC só recusa 'enviando'.
const PAUSABLE_STATUSES: readonly string[] = ['enviando', 'agendada']
const RESTARTABLE_STATUSES: readonly string[] = ['concluida', 'pausada', 'erro']

const MAX_ERROR_MSG_CHARS = 300

// Lista: colunas EXPLÍCITAS. Fora de propósito: body_html/body_text/body_variants
// (corpo da mensagem -- só no detalhe), media_url (URL do storage interno),
// interactive, template_bindings, audience_snapshot (filtros internos da
// recorrência), notes (anotação interna), created_by/started_by (ids de
// usuários), whatsapp_quota_* e sentinel_*/sends_since_rest/rest_threshold/
// consecutive_failures/dispatch_retry_count/next_batch_* (estado interno do
// motor anti-ban), sent_today*, ab_* (teste A/B interno).
const LIST_COLUMNS = [
  'id', 'name', 'channel', 'campaign_type', 'status', 'pause_reason', 'subject',
  'total_recipients', 'sent_count', 'failed_count', 'open_count', 'click_count',
  'scheduled_at', 'started_at', 'completed_at', 'end_at', 'created_at', 'updated_at',
  'daily_limit', 'send_speed', 'work_hours_start', 'work_hours_end',
  'schedule_id', 'occurrence_number', 'whatsapp_instance_id', 'email_config_id',
  'whatsapp_template_id', 'message_mode',
].join(',')

// Detalhe = lista + conteúdo da mensagem e opções de envio. `media_url` e
// `interactive` são LIDOS só pra derivar `has_media`/`interactive_kind` e nunca
// saem (ver toDetail).
const DETAIL_COLUMNS = `${LIST_COLUMNS},body_text,body_html,body_variants,media_type,media_url,interactive,random_interval,send_optout_footer`

// Destinatários: sem claimed_at/attempted_at/retry_count/retry_after (agendamento
// interno do motor), variant_index, wa_message_id (id da mensagem no provedor) nem
// interactive_degraded_reason (diagnóstico interno).
const RECIPIENT_COLUMNS = [
  'id', 'campaign_id', 'step_id', 'lead_id', 'recipient_type', 'group_jid', 'group_name',
  'status', 'sent_at', 'delivered_at', 'read_at', 'replied_at', 'error_kind', 'error_msg',
  'message_variant', 'whatsapp_instance_id', 'interactive_degraded', 'created_at',
].join(',')

const listFilterSchema = s.object({
  status: s.enum(CAMPAIGN_STATUSES).optional(),
  channel: s.enum(CAMPAIGN_CHANNELS).optional(),
  campaign_type: s.enum(CAMPAIGN_TYPES).optional(),
})

const recipientFilterSchema = s.object({
  status: s.enum(RECIPIENT_STATUSES).optional(),
  step_id: s.uuid().optional(),
})

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

/** Só os parâmetros de filtro conhecidos (limit/cursor são do parsePage); ausente vira undefined. */
function pickParams(query: URLSearchParams, keys: readonly string[]): Record<string, string | undefined> {
  return Object.fromEntries(keys.map((key) => [key, query.get(key) ?? undefined]))
}

function truncate(text: unknown, max: number): string | null {
  if (typeof text !== 'string') return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

// ─── leitura ─────────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function interactiveKind(interactive: unknown): string | null {
  return isRecord(interactive) && typeof interactive.kind === 'string' ? interactive.kind : null
}

// body_variants[].interactive carrega o MESMO conteúdo interativo que a coluna
// `interactive` (cards de carrossel com URLs de mídia do storage interno), então
// recebe o mesmo tratamento: só o texto e o tipo saem.
function toPublicVariants(variants: unknown): unknown {
  if (!Array.isArray(variants)) return variants
  return variants.map((variant) => {
    const record = isRecord(variant) ? variant : {}
    return {
      body: typeof record.body === 'string' ? record.body : '',
      interactive_kind: interactiveKind(record.interactive),
    }
  })
}

function toDetail(row: Record<string, unknown>): Record<string, unknown> {
  const { media_url: mediaUrl, interactive, body_variants: variants, ...rest } = row
  return {
    ...rest,
    ...(variants !== undefined ? { body_variants: toPublicVariants(variants) } : {}),
    has_media: Boolean(mediaUrl),
    interactive_kind: interactiveKind(interactive),
  }
}

async function listCampaigns(ctx: ApiContext): Promise<ApiResult> {
  const page = parsePage(ctx.query)
  const filters = listFilterSchema.parse(pickParams(ctx.query, ['status', 'channel', 'campaign_type']))

  let query = ctx.sb.from('campaigns').select(LIST_COLUMNS).eq('org_id', ctx.orgId)
  if (filters.status) query = query.eq('status', filters.status)
  if (filters.channel) query = query.eq('channel', filters.channel)
  if (filters.campaign_type) query = query.eq('campaign_type', filters.campaign_type)
  query = query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = unwrap(await query) as Array<{ id: string; created_at: string }>
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items, { nextCursor })
}

async function getCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  const row = unwrap(
    await ctx.sb.from('campaigns').select(DETAIL_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Record<string, unknown> | null
  if (!row) throw errors.notFound('Campanha')
  const stats = unwrap(await ctx.sb.rpc('api_campaign_recipient_stats', { p_org_id: ctx.orgId, p_campaign_id: id }))
  return ok({ ...toDetail(row), stats })
}

async function listRecipients(ctx: ApiContext): Promise<ApiResult> {
  // `lead_id` em massa + GET /leads/:id (liberado) reconstruiriam a base inteira, e
  // `error_msg` pode carregar o telefone cru de lead com número inválido: mesma
  // trava das listagens de leads (migration 579, achado da revisão adversarial).
  assertCanExportLeads(ctx)
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  const page = parsePage(ctx.query)
  const filters = recipientFilterSchema.parse(pickParams(ctx.query, ['status', 'step_id']))

  // campaign_recipients tem org_id (preenchido por trigger), mas o pai é verificado antes
  // mesmo assim: 404 uniforme pra campanha de outra org, e a query filha filtra pelos DOIS.
  const parent = unwrap(await ctx.sb.from('campaigns').select('id').eq('id', id).eq('org_id', ctx.orgId).maybeSingle())
  if (!parent) throw errors.notFound('Campanha')

  let query = ctx.sb.from('campaign_recipients').select(RECIPIENT_COLUMNS)
    .eq('org_id', ctx.orgId).eq('campaign_id', id)
  if (filters.status) query = query.eq('status', filters.status)
  if (filters.step_id) query = query.eq('step_id', filters.step_id)
  query = query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = unwrap(await query) as Array<{ id: string; created_at: string; error_msg?: unknown }>
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items.map((r) => ({ ...r, error_msg: truncate(r.error_msg, MAX_ERROR_MSG_CHARS) })), { nextCursor })
}

// ─── controle ────────────────────────────────────────────────────────────────

async function dispatchCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  await requireOwnerOrAdmin(ctx, 'disparar')
  const campaign = await loadActionRow(ctx, id)
  assertDispatchable(ctx, campaign)
  await assertSendReady(ctx, campaign)
  await takeDispatchLock(ctx, id)
  return performDispatch(ctx, campaign)
}

async function pauseCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  await requireOwnerOrAdmin(ctx, 'pausar')
  const campaign = await loadActionRow(ctx, id)
  if (!PAUSABLE_STATUSES.includes(campaign.status)) {
    throw errors.conflict(`Só é possível pausar campanhas em envio ou agendadas (status atual: ${campaign.status}).`)
  }
  unwrap(await ctx.sb.rpc('api_campaign_pause', { p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_campaign_id: id }))
  ctx.audit({
    action: 'campaign_paused',
    entityName: campaign.name,
    metadata: { campaign_id: id, previous_status: campaign.status },
  })
  return ok({ id, status: 'pausada', pause_reason: 'user' })
}

/** Como a UI: no pós-resume de uma sequência passa o step_id do próximo passo pendente (sem
 *  ele o send-* só marca 'enviando' e espera o cron de 30 min). */
async function nextPendingStepId(ctx: ApiContext, campaign: ActionRow): Promise<string | undefined> {
  if (campaign.campaign_type !== 'sequence') return undefined
  const step = unwrap(
    await ctx.sb.from('campaign_steps').select('id')
      .eq('campaign_id', campaign.id).eq('org_id', ctx.orgId).eq('status', 'pending')
      .order('step_order', { ascending: true }).limit(1).maybeSingle(),
  ) as { id: string } | null
  return step?.id
}

async function resumeCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  await requireOwnerOrAdmin(ctx, 'retomar')
  const campaign = await loadActionRow(ctx, id)
  if (campaign.status !== 'pausada') {
    throw errors.conflict(`Campanha não está pausada (status atual: ${campaign.status}).`)
  }
  // Pré-checagem: a UI deixa a Edge Function falhar DEPOIS do RPC (campanha fica 'enviando'
  // sem ninguém enviando). Aqui o erro vem antes de qualquer mudança de estado.
  await assertSendReady(ctx, campaign)

  unwrap(await ctx.sb.rpc('api_campaign_resume', { p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_campaign_id: id }))
  ctx.audit({
    action: 'campaign_resumed',
    entityName: campaign.name,
    metadata: { campaign_id: id, previous_status: campaign.status },
  })

  // O estado JÁ mudou (RPC commitada): se o envio não pôde ser acionado agora, o cliente
  // precisa saber (202 + dispatch.failed_to_start), não receber um erro que esconde a retomada.
  const stepId = await nextPendingStepId(ctx, campaign)
  let dispatch: DispatchSummary
  try {
    dispatch = await invokeSendFunction(campaign.channel, stepId ? { campaign_id: id, step_id: stepId } : { campaign_id: id })
  } catch (e) {
    if (!(e instanceof ApiError)) throw e
    dispatch = { state: 'failed_to_start', error: { code: e.code, message: e.message } }
  }
  return accepted({ id, status: 'enviando', pause_reason: null, dispatch })
}

async function restartCampaign(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da campanha')
  await requireOwnerOrAdmin(ctx, 'reiniciar')
  const campaign = await loadActionRow(ctx, id)
  if (!RESTARTABLE_STATUSES.includes(campaign.status)) {
    throw errors.conflict(
      campaign.status === 'enviando'
        ? 'Pause a campanha antes de reiniciar.'
        : `Só campanhas concluídas, pausadas ou com erro podem ser reiniciadas (status atual: ${campaign.status}).`,
    )
  }
  const resetCount = unwrap(
    await ctx.sb.rpc('api_campaign_restart', { p_org_id: ctx.orgId, p_actor_id: ctx.userId, p_campaign_id: id }),
  ) as number
  ctx.audit({
    action: 'campaign_restarted',
    entityName: campaign.name,
    metadata: { campaign_id: id, previous_status: campaign.status, reset_recipients: resetCount },
  })
  return ok({ id, status: 'rascunho', reset_recipients: resetCount })
}

export const campaignRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/campaigns',
    scope: 'campaigns:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as campanhas da organização (filtros: status, channel, campaign_type)',
    handler: listCampaigns,
  }),

  ...campaignCreateRoutes,

  defineRoute({
    method: 'GET',
    path: '/campaigns/:id',
    scope: 'campaigns:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma campanha, com conteúdo da mensagem e estatísticas de destinatários',
    handler: getCampaign,
  }),

  defineRoute({
    method: 'GET',
    path: '/campaigns/:id/recipients',
    scope: 'campaigns:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Destinatários de uma campanha, paginados (filtros: status, step_id). Exige que o dono do token possa exportar leads',
    handler: listRecipients,
  }),

  defineRoute({
    method: 'POST',
    path: '/campaigns/:id/dispatch',
    scope: 'campaigns:send',
    rateClass: 'send',
    idempotency: 'required',
    summary: 'Dispara uma campanha em rascunho (consome a cota de campanhas do plano, como no app)',
    handler: dispatchCampaign,
  }),

  defineRoute({
    method: 'POST',
    path: '/campaigns/:id/pause',
    scope: 'campaigns:send',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Pausa uma campanha em envio ou agendada',
    handler: pauseCampaign,
  }),

  defineRoute({
    method: 'POST',
    path: '/campaigns/:id/resume',
    scope: 'campaigns:send',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Retoma uma campanha pausada de onde parou',
    handler: resumeCampaign,
  }),

  defineRoute({
    method: 'POST',
    path: '/campaigns/:id/restart',
    scope: 'campaigns:send',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Reinicia do zero uma campanha concluída, pausada ou com erro (volta a rascunho; irreversível)',
    handler: restartCampaign,
  }),
]
