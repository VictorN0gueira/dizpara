// Campanhas pela API pública: criação, leitura (lista, detalhe, destinatários) e
// controle (disparar, pausar, retomar, reiniciar) de campanhas.
//
// POST /campaigns cria campanhas SIMPLES de WhatsApp ou e-mail, como rascunho ou
// agendada. FORA DE ESCOPO nesta fase (não implementado -- o corpo com qualquer
// um destes campos é recusado com 400 pelo validador, que é whitelist): sequência
// multicanal (`campaign_type` fica restrito a prospecting/marketing nesta rota),
// `smart_list_id` como fonte de destinatário (só `lead_ids` ou `group_id`), mídia
// (`media_url`/`media_type`), mensagem interativa (`interactive`) e campanhas
// recorrentes (`campaign_schedules`) -- o wizard da tela continua sendo o único
// jeito de criar essas variantes mais complexas.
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

import { accepted, created, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import {
  ApiError,
  assertCanExportLeads,
  defineRoute,
  errors,
  type ApiContext,
  type ApiResult,
  type RouteDef,
} from '../types.ts'
import { GROUPABLE_RADAR_STATUS } from './groups.ts'

const CAMPAIGN_STATUSES = ['rascunho', 'agendada', 'enviando', 'concluida', 'pausada', 'erro'] as const
const CAMPAIGN_CHANNELS = ['email', 'whatsapp'] as const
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
const ADMIN_ROLES: readonly string[] = ['owner', 'admin']
// Mesmo gate do trigger enforce_sequence_plan (check_campaign_sequence_plan).
const SEQUENCE_PLANS: readonly string[] = ['pro', 'business']

/** Quanto esperar a Edge Function antes de responder 202. Os 1ºs segundos já revelam
 *  todo erro de pré-condição (cota 402, instância desconectada, assinatura); depois
 *  disso o lote roda por minutos (anti-ban) e a Edge Function CONTINUA mesmo que a
 *  gente solte a conexão -- é o mesmo padrão do scheduleNextBatch do send-whatsapp. */
const DISPATCH_WAIT_MS = 12_000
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

const ACTION_COLUMNS = 'id,name,channel,campaign_type,status,total_recipients,whatsapp_instance_id,email_config_id'

interface ActionRow {
  id: string
  name: string
  channel: 'email' | 'whatsapp'
  campaign_type: 'prospecting' | 'marketing' | 'sequence'
  status: string
  total_recipients: number
  whatsapp_instance_id: string | null
  email_config_id: string | null
}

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

// ─── carga e pré-condições ───────────────────────────────────────────────────

async function loadActionRow(ctx: ApiContext, id: string): Promise<ActionRow> {
  const row = unwrap(
    await ctx.sb.from('campaigns').select(ACTION_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as ActionRow | null
  if (!row) throw errors.notFound('Campanha')
  return row
}

/** Mesmo gate da UI (isAdmin): a RPC pause_campaign já exigia owner/admin; Disparar era a
 *  única ação sem gate na tela de detalhe (Fase 26.3). O escopo campaigns:send é concedido
 *  também a `member`, então o papel do DONO do token é conferido aqui (e de novo no SQL). */
async function requireOwnerOrAdmin(ctx: ApiContext, verb: string): Promise<void> {
  const profile = unwrap(
    await ctx.sb.from('profiles').select('role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { role: string } | null
  if (!profile || !ADMIN_ROLES.includes(profile.role)) {
    throw errors.forbidden(`Apenas administradores podem ${verb} campanhas.`)
  }
}

async function assertWhatsappInstanceReady(ctx: ApiContext, campaign: ActionRow): Promise<void> {
  if (campaign.whatsapp_instance_id) {
    const instance = unwrap(
      await ctx.sb.from('whatsapp_instances').select('id,status')
        .eq('id', campaign.whatsapp_instance_id).eq('org_id', ctx.orgId).maybeSingle(),
    ) as { id: string; status: string } | null
    if (!instance) {
      throw errors.unprocessable('A instância de WhatsApp desta campanha não existe mais. Edite a campanha no app e selecione outra.')
    }
    if (instance.status !== 'connected') {
      throw errors.conflict('A instância de WhatsApp da campanha não está conectada. Reconecte-a em Conexões e tente novamente.')
    }
    return
  }
  // Campanha multi-instância guarda os chips em campaign_instance_configs (whatsapp_instance_id
  // fica NULL de propósito). A tabela não tem org_id: o pai já foi verificado como da org.
  const configs = unwrap(
    await ctx.sb.from('campaign_instance_configs').select('id').eq('campaign_id', campaign.id).is('step_id', null).limit(1),
  ) as unknown[]
  if (!configs || configs.length === 0) {
    throw errors.unprocessable('Nenhuma instância do WhatsApp selecionada. Edite a campanha no app e selecione uma instância.')
  }
}

/** Valida o que a UI exige (instância/remetente) e o que ela deixa pra Edge Function falhar
 *  depois de debitar cota (instância desconectada, sequência sem passos). */
async function assertSendReady(ctx: ApiContext, campaign: ActionRow): Promise<void> {
  if (campaign.campaign_type === 'sequence') {
    const steps = unwrap(
      await ctx.sb.from('campaign_steps').select('id').eq('campaign_id', campaign.id).eq('org_id', ctx.orgId).limit(1),
    ) as unknown[]
    if (!steps || steps.length === 0) throw errors.unprocessable('A sequência não tem passos configurados.')
    return
  }
  if (campaign.channel === 'whatsapp') {
    await assertWhatsappInstanceReady(ctx, campaign)
  } else if (!campaign.email_config_id) {
    throw errors.unprocessable('Nenhuma configuração de e-mail selecionada. Edite a campanha no app e configure o remetente.')
  }
}

const NOT_DISPATCHABLE_HINT: Record<string, string> = {
  enviando: 'A campanha já está em envio.',
  pausada: 'A campanha está pausada. Use POST /campaigns/{id}/resume para retomá-la.',
  concluida: 'A campanha já foi concluída. Use POST /campaigns/{id}/restart para reiniciá-la do zero.',
  erro: 'A campanha terminou com erro. Use POST /campaigns/{id}/restart e dispare novamente.',
  agendada: 'A campanha está agendada e será disparada sozinha no horário marcado. Use POST /campaigns/{id}/pause para cancelar o agendamento.',
}

function assertDispatchable(ctx: ApiContext, campaign: ActionRow): void {
  if (campaign.status !== 'rascunho') {
    throw errors.conflict(NOT_DISPATCHABLE_HINT[campaign.status] ?? `Só campanhas em rascunho podem ser disparadas (status atual: ${campaign.status}).`)
  }
  if (campaign.campaign_type === 'sequence' && !SEQUENCE_PLANS.includes(ctx.plan)) {
    throw errors.planLimit('Sequências multicanal requerem plano Pro ou Business.')
  }
  // A Edge Function debita a cota ANTES de descobrir que não há ninguém pra enviar e
  // então marca a campanha como concluída: dispararia 1 vaga do plano por nada.
  if (!(campaign.total_recipients > 0)) throw errors.unprocessable('A campanha não tem destinatários.')
}

// ─── invocação da Edge Function de envio ────────────────────────────────────

type DispatchSummary =
  | { state: 'in_progress' }
  | { state: 'first_batch_finished'; outcome: string | null; sent?: number; failed?: number; deduped?: number; remaining?: number; next_batch_at?: string }
  | { state: 'failed_to_start'; error: { code: string; message: string } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isAbort(e: unknown): boolean {
  const name = isRecord(e) ? e.name : undefined
  return name === 'AbortError' || name === 'TimeoutError'
}

function mapEdgeError(status: number, body: Record<string, unknown>): ApiError {
  const code = typeof body.error === 'string' ? body.error : ''
  if (status === 402 && code === 'whatsapp_campaign_quota_exceeded') {
    const limit = typeof body.limit === 'number' ? body.limit : null
    const used = typeof body.used === 'number' ? body.used : null
    return errors.quotaExceeded(
      `Você atingiu o limite de ${limit ?? 'campanhas'} campanhas de WhatsApp deste ciclo. Faça upgrade de plano ou compre campanhas extras para disparar mais.`,
      { limit, used },
    )
  }
  // O guard de assinatura devolve { error, code }; 403 sem `code` é outra coisa (ex.: remetente de outra org).
  if (status === 403 && typeof body.code === 'string') {
    return new ApiError(403, 'subscription_inactive', 'Assinatura inativa. Regularize o plano em Configurações → Planos para disparar campanhas.')
  }
  if (status === 403) return errors.forbidden()
  if (status === 404) return errors.notFound('Campanha')
  if (status === 400 && /conectad/i.test(code)) {
    return errors.conflict('A instância de WhatsApp da campanha não está conectada. Reconecte-a em Conexões e tente novamente.')
  }
  if (status === 400 && /email config/i.test(code)) {
    return errors.unprocessable('A campanha não tem remetente de e-mail configurado.')
  }
  console.error(`[api-v1] Edge Function de envio respondeu ${status}`, code)
  return errors.upstream()
}

const BODY_MESSAGE_OUTCOMES: Record<string, string> = {
  'Outside working hours': 'outside_work_hours',
  'Daily send limit reached': 'daily_limit',
  'Sequência iniciada': 'sequence_started',
  'Campaign expired (end_at reached)': 'expired',
}

function summarizeEdgeBody(body: Record<string, unknown>): DispatchSummary {
  const message = typeof body.message === 'string' ? body.message : ''
  const outcome = body.paused === true ? 'paused' : (BODY_MESSAGE_OUTCOMES[message] ?? null)
  const num = (key: string) => (typeof body[key] === 'number' ? { [key]: body[key] as number } : {})
  const nextAt = typeof body.next_batch_at === 'string' && !Number.isNaN(Date.parse(body.next_batch_at))
    ? { next_batch_at: new Date(body.next_batch_at).toISOString() }
    : {}
  return { state: 'first_batch_finished', outcome, ...num('sent'), ...num('failed'), ...num('deduped'), ...num('remaining'), ...nextAt }
}

/**
 * Chama send-whatsapp / send-email com a service key, exatamente como o botão da UI
 * (que usa o JWT do usuário). Espera só DISPATCH_WAIT_MS: erro de pré-condição chega
 * rápido e vira ApiError; se o lote ainda está rodando, devolve 'in_progress'.
 */
async function invokeSendFunction(
  channel: ActionRow['channel'],
  payload: { campaign_id: string; step_id?: string },
): Promise<DispatchSummary> {
  const baseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!baseUrl || !serviceKey) {
    console.error('[api-v1] SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY ausentes: não dá pra invocar a função de envio')
    throw errors.upstream()
  }
  const fn = channel === 'email' ? 'send-email' : 'send-whatsapp'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DISPATCH_WAIT_MS)
  try {
    const res = await fetch(`${baseUrl}/functions/v1/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const parsed: unknown = await res.json().catch(() => ({}))
    const body = isRecord(parsed) ? parsed : {}
    if (!res.ok) throw mapEdgeError(res.status, body)
    return summarizeEdgeBody(body)
  } catch (e) {
    if (e instanceof ApiError) throw e
    if (isAbort(e)) return { state: 'in_progress' }
    console.error('[api-v1] falha ao chamar a função de envio:', e instanceof Error ? e.message : e)
    throw errors.upstream()
  } finally {
    clearTimeout(timer)
  }
}

async function readCurrentState(ctx: ApiContext, id: string): Promise<Record<string, unknown>> {
  const row = unwrap(
    await ctx.sb.from('campaigns').select('status,pause_reason,sent_count,failed_count,total_recipients')
      .eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Record<string, unknown> | null
  return row ?? {}
}

// ─── leitura ─────────────────────────────────────────────────────────────────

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

// ─── resolução de destinatários (criação de campanha) ────────────────────────
// Usado por POST /campaigns (handler createCampaign, mais abaixo). Mesmo critério
// de "quem pode ser destinatário" que grupos já usam: lead "normal" (radar_status
// nulo) ou oportunidade do Radar já ACEITA (GROUPABLE_RADAR_STATUS, importada de
// groups.ts -- nunca duplicar a constante).

/** `.in('id', [...])` vira URL: mesmo teto de groups.ts (LEAD_ID_CHUNK) pra não
 *  estourar o limite de request-line do Kong/PostgREST com lead_ids grande. */
const RECIPIENT_LEAD_ID_CHUNK = 100
/** Teto de `lead_ids` na prévia de risco (só é informativo -- não precisa listar tudo). */
const AT_RISK_PREVIEW_LEAD_IDS_LIMIT = 50

function chunkIds(ids: readonly string[], size: number): string[][] {
  const parts: string[][] = []
  for (let i = 0; i < ids.length; i += size) parts.push(ids.slice(i, i + size))
  return parts
}

/**
 * `lead_ids` explícitos: existência NA ORG + não apagado por LGPD + "agrupável"
 * (GROUPABLE_RADAR_STATUS). Diferente de assertLeadsGroupable (groups.ts), NADA lança
 * por id individual aqui -- um id inexistente/de outra org/apagado/Radar-não-aceito só
 * é filtrado da lista; é resolveRecipientLeadIds quem decide o que fazer se a lista
 * final ficar vazia.
 */
async function resolveLeadIdsSource(ctx: ApiContext, rawIds: readonly string[]): Promise<string[]> {
  const ids = Array.from(new Set(rawIds.map((id) => id.toLowerCase())))
  const radarById = new Map<string, string | null>()
  for (const part of chunkIds(ids, RECIPIENT_LEAD_ID_CHUNK)) {
    const rows = unwrap(
      await ctx.sb.from('leads').select('id,radar_status').in('id', part).eq('org_id', ctx.orgId).is('lgpd_erased_at', null),
    ) as Array<{ id: string; radar_status: string | null }> | null
    for (const row of rows ?? []) radarById.set(row.id, row.radar_status ?? null)
  }
  return ids.filter((id) => radarById.has(id) && GROUPABLE_RADAR_STATUS.has(radarById.get(id) ?? null))
}

/**
 * `group_id`: o grupo precisa existir NESTA org (404 igual a inexistente). Os membros
 * vêm com o MESMO filtro de GET /groups/:id/members (groups.ts:402-409), sem paginação
 * -- todos os membros de uma vez. Não reaplica GROUPABLE_RADAR_STATUS aqui: um lead só
 * entra num grupo via POST /groups/:id/members, que já exige essa mesma condição
 * (assertLeadsGroupable) -- reaplicar seria checar a mesma coisa duas vezes.
 */
async function resolveGroupSource(ctx: ApiContext, groupId: string): Promise<string[]> {
  const group = unwrap(
    await ctx.sb.from('lead_groups').select('id').eq('id', groupId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { id: string } | null
  if (!group) throw errors.notFound('Grupo')

  const rows = unwrap(
    await ctx.sb.from('lead_group_members')
      .select('lead_id,leads!inner(id)')
      .eq('org_id', ctx.orgId).eq('group_id', groupId)
      .eq('leads.org_id', ctx.orgId)
      .is('leads.lgpd_erased_at', null),
  ) as Array<{ lead_id: string }> | null
  return (rows ?? []).map((row) => row.lead_id)
}

/**
 * Resolve os destinatários de uma campanha a partir de EXATAMENTE uma fonte: `lead_ids`
 * (seleção explícita) OU `group_id` (grupo de leads). Usada por POST /campaigns.
 */
export async function resolveRecipientLeadIds(
  ctx: ApiContext,
  body: { lead_ids?: string[]; group_id?: string },
): Promise<string[]> {
  const hasLeadIds = Array.isArray(body.lead_ids) && body.lead_ids.length > 0
  const hasGroupId = typeof body.group_id === 'string' && body.group_id.length > 0
  if (hasLeadIds === hasGroupId) {
    throw errors.invalid('Informe exatamente um destinatário: lead_ids ou group_id.')
  }
  const leadIds = hasLeadIds
    ? await resolveLeadIdsSource(ctx, body.lead_ids as string[])
    : await resolveGroupSource(ctx, body.group_id as string)
  if (leadIds.length === 0) throw errors.unprocessable('Nenhum destinatário elegível foi encontrado.')
  return leadIds
}

/**
 * Prévia de quantos dos destinatários resolvidos estão "em risco" (opt-out, pausa de
 * contato, WhatsApp inválido) via get_at_risk_recipient_ids (migration 337, mesma RPC
 * que o wizard da tela usa pros modos Grupo/Smart List). NUNCA lança -- é só
 * informativo, a criação da campanha não pode travar por causa da prévia.
 * `lead_ids` capado em AT_RISK_PREVIEW_LEAD_IDS_LIMIT (a contagem total não é capada).
 *
 * ARMADILHA: `get_at_risk_recipient_ids` é SECURITY INVOKER e filtra só por
 * `id = ANY(p_lead_ids)` -- a isolação por org vem da RLS de `leads` quando chamada
 * como `authenticated` (caso de uso original, a tela). Este gateway roda como
 * `service_role`, que IGNORA RLS inteiramente: a RPC em si não confere org nenhuma.
 * `leadIds` aqui SEMPRE tem que já ter sido confirmado como desta org ANTES de chegar
 * nesta função -- na prática, só passe o retorno de `resolveRecipientLeadIds` (que já
 * filtrou por `ctx.orgId`). Nunca repasse um `lead_ids` cru vindo do corpo da requisição.
 */
export async function previewAtRiskRecipients(
  ctx: ApiContext,
  leadIds: readonly string[],
  channel: 'whatsapp' | 'email',
): Promise<{ count: number; lead_ids: string[] }> {
  const { data, error } = await ctx.sb.rpc('get_at_risk_recipient_ids', { p_lead_ids: [...leadIds], p_channel: channel })
  if (error) {
    console.error('[api-v1] falha ao calcular prévia de destinatários em risco:', error.message)
    return { count: 0, lead_ids: [] }
  }
  const ids = (data ?? []) as string[]
  return { count: ids.length, lead_ids: ids.slice(0, AT_RISK_PREVIEW_LEAD_IDS_LIMIT) }
}

// ─── criação (POST /campaigns) ────────────────────────────────────────────────
// `campaign_type` restrito a prospecting/marketing nesta rota (sequência fica de
// fora -- ver comentário de cabeçalho do arquivo); `message_mode` restrito a
// template/free (sem 'combined', que depende de mensagem interativa).
const CAMPAIGN_CREATE_TYPES = ['prospecting', 'marketing'] as const
const MESSAGE_MODES = ['template', 'free'] as const
const SEND_SPEEDS = ['muito_lento', 'lento', 'medio', 'rapido'] as const
const WORK_HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d$/
/** Mesmo teto usado como "grande o bastante pra qualquer campanha real, pequeno o
 *  bastante pra não virar vetor de abuso" -- a resolução de verdade (resolveRecipientLeadIds)
 *  continua consultando o banco em lotes de RECIPIENT_LEAD_ID_CHUNK. */
const MAX_CREATE_LEAD_IDS = 20_000
const DEFAULT_DAILY_LIMIT = 100

const createCampaignSchema = s.object({
  name: s.string({ min: 1, max: 200 }),
  channel: s.enum(CAMPAIGN_CHANNELS),
  lead_ids: s.array(s.uuid(), { min: 1, max: MAX_CREATE_LEAD_IDS, unique: true }).optional(),
  group_id: s.uuid().optional(),
  campaign_type: s.enum(CAMPAIGN_CREATE_TYPES).optional(),
  whatsapp_instance_id: s.uuid().optional(),
  email_config_id: s.uuid().optional(),
  whatsapp_template_id: s.uuid().optional(),
  message_mode: s.enum(MESSAGE_MODES).optional(),
  template_bindings: s.json().optional(),
  subject: s.string({ max: 200 }).optional(),
  body_text: s.string({ max: 4096 }).optional(),
  send_speed: s.enum(SEND_SPEEDS).optional(),
  daily_limit: s.integer({ min: 1, max: 9999 }).nullable().optional(),
  random_interval: s.boolean().optional(),
  send_optout_footer: s.boolean().optional(),
  work_hours_start: s.string({ pattern: WORK_HOURS_RE }).nullable().optional(),
  work_hours_end: s.string({ pattern: WORK_HOURS_RE }).nullable().optional(),
  end_at: s.datetime().nullable().optional(),
  scheduled_at: s.datetime().nullable().optional(),
  dispatch: s.boolean().optional(),
})

type CreateCampaignBody = ReturnType<typeof createCampaignSchema.parse>

interface CreateCampaignResult {
  id: string
  status: string
  total_recipients: number
}

/**
 * `channel==='email'` exige subject+body_text (a tela nunca manda e-mail vazio); WhatsApp
 * SEM template exige body_text (o conteúdo vem do template quando `whatsapp_template_id`
 * está presente -- ver assertSendReady/message_mode da própria campanha).
 */
function assertMessageContentReady(body: CreateCampaignBody): void {
  if (body.channel === 'email') {
    if (!body.subject) throw errors.invalid('subject é obrigatório para campanhas de e-mail.')
    if (!body.body_text) throw errors.invalid('body_text é obrigatório para campanhas de e-mail.')
    return
  }
  if (!body.whatsapp_template_id && !body.body_text) {
    throw errors.invalid('body_text é obrigatório quando a campanha de WhatsApp não usa um template (whatsapp_template_id).')
  }
}

/**
 * work_hours_start/end: omitido e `null` explícito são tratados da MESMA forma (nota ***
 * do brief da tarefa) -- "ambos ausentes" vira NULL/NULL no banco (sem janela de horário,
 * a campanha pode enviar a qualquer hora), nunca o '08:00'/'18:00' que o wizard pré-popula
 * como valor inicial do toggle (esse é um default de UI pra um campo que começa HABILITADO
 * na tela; a API, sem toggle, trata ausência como "não quero essa restrição" -- decisão
 * documentada no relatório da Task 6, já que a tabela do brief lista '08:00'/'18:00' como
 * "default se omitido" por campo isoladamente, mas a nota *** anexada aos dois campos
 * descreve explicitamente o comportamento do PAR como NULL/NULL). Exatamente um dos dois
 * presente (o outro null/omitido) é sempre 400 -- nunca uma janela pela metade.
 */
function resolveWorkHours(body: CreateCampaignBody): { start: string | null; end: string | null } {
  const start = body.work_hours_start ?? null
  const end = body.work_hours_end ?? null
  if ((start === null) !== (end === null)) {
    throw errors.invalid('Informe work_hours_start e work_hours_end juntos, ou nenhum dos dois.')
  }
  return { start, end }
}

/** Auto-seleção só quando a org tem EXATAMENTE 1 instância conectada -- 0 ou 2+ exige o id explícito. */
async function resolveWhatsappInstanceId(ctx: ApiContext, provided?: string): Promise<string> {
  if (provided) return provided
  const rows = unwrap(
    await ctx.sb.from('whatsapp_instances').select('id').eq('org_id', ctx.orgId).eq('status', 'connected'),
  ) as Array<{ id: string }> | null
  if (!rows || rows.length !== 1) {
    throw errors.invalid('Informe whatsapp_instance_id: a organização tem mais de uma conexão de WhatsApp (ou nenhuma).')
  }
  return rows[0].id
}

/** Idem para e-mail -- sem filtro de "status" (email_configs não tem um conceito equivalente a 'connected'). */
async function resolveEmailConfigId(ctx: ApiContext, provided?: string): Promise<string> {
  if (provided) return provided
  const rows = unwrap(
    await ctx.sb.from('email_configs').select('id').eq('org_id', ctx.orgId),
  ) as Array<{ id: string }> | null
  if (!rows || rows.length !== 1) {
    throw errors.invalid('Informe email_config_id: a organização tem mais de uma configuração de e-mail (ou nenhuma).')
  }
  return rows[0].id
}

/** Só resolve/exige o remetente do canal ESCOLHIDO -- o outro campo fica sempre null. */
async function resolveChannelSender(
  ctx: ApiContext,
  body: CreateCampaignBody,
): Promise<{ whatsappInstanceId: string | null; emailConfigId: string | null }> {
  if (body.channel === 'whatsapp') {
    return { whatsappInstanceId: await resolveWhatsappInstanceId(ctx, body.whatsapp_instance_id), emailConfigId: null }
  }
  return { whatsappInstanceId: null, emailConfigId: await resolveEmailConfigId(ctx, body.email_config_id) }
}

/**
 * Sequência do handler (brief Task 6, Step 3):
 *   1. parse (whitelist);
 *   2. validações cruzadas (conteúdo por canal, janela de horário, dispatch+scheduled_at) -- 400, sem nenhuma
 *      escrita/consulta ao banco ainda;
 *   3. dispatch:true exige o escopo campaigns:send ANTES de qualquer resolução/escrita -- um token só com
 *      campaigns:write nunca chega a criar o rascunho se pediu disparo imediato sem ter o escopo;
 *   4. resolve o remetente do canal (auto-seleção se a org tem exatamente 1);
 *   5-6. resolve destinatários + prévia de risco (Task 3, nunca lança);
 *   7. RPC atômica api_create_campaign (Task 2) -- todo default já resolvido aqui no TS, o COALESCE da RPC é
 *      só rede de segurança;
 *   8. audita;
 *   9-10. sem dispatch -> 201; com dispatch -> reusa EXATAMENTE as mesmas checagens/função de
 *      POST /campaigns/:id/dispatch (requireOwnerOrAdmin, assertDispatchable, assertSendReady,
 *      takeDispatchLock, performDispatch) -- nunca um atalho que pule alguma delas.
 */
async function createCampaign(ctx: ApiContext): Promise<ApiResult> {
  const body = createCampaignSchema.parse(await ctx.body())

  assertMessageContentReady(body)
  const workHours = resolveWorkHours(body)
  if (body.dispatch && body.scheduled_at) {
    throw errors.invalid('Não é possível disparar imediatamente (dispatch=true) e agendar (scheduled_at) ao mesmo tempo.')
  }
  if (body.dispatch && !ctx.scopes.has('campaigns:send')) {
    throw errors.insufficientScope('campaigns:send')
  }

  const { whatsappInstanceId, emailConfigId } = await resolveChannelSender(ctx, body)
  const leadIds = await resolveRecipientLeadIds(ctx, body)
  const atRisk = await previewAtRiskRecipients(ctx, leadIds, body.channel)

  const campaignPayload = {
    name: body.name,
    channel: body.channel,
    campaign_type: body.campaign_type ?? 'marketing',
    subject: body.subject ?? null,
    body_text: body.body_text ?? null,
    scheduled_at: body.scheduled_at ?? null,
    whatsapp_instance_id: whatsappInstanceId,
    email_config_id: emailConfigId,
    whatsapp_template_id: body.whatsapp_template_id ?? null,
    message_mode: body.message_mode ?? (body.whatsapp_template_id ? 'template' : 'free'),
    template_bindings: body.template_bindings ?? null,
    // daily_limit é nullable+optional: omitido -> default 100 (como a tela); null EXPLÍCITO é
    // preservado (sem teto diário) -- diferente de work_hours, aqui omitido e null NÃO são a
    // mesma coisa, então o `??` (que colapsaria os dois) não serve.
    daily_limit: body.daily_limit === undefined ? DEFAULT_DAILY_LIMIT : body.daily_limit,
    send_speed: body.send_speed ?? 'medio',
    random_interval: body.random_interval ?? true,
    send_optout_footer: body.send_optout_footer ?? true,
    work_hours_start: workHours.start,
    work_hours_end: workHours.end,
    end_at: body.end_at ?? null,
  }

  const result = unwrap(
    await ctx.sb.rpc('api_create_campaign', {
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
      p_campaign: campaignPayload,
      p_lead_ids: leadIds,
    }),
  ) as CreateCampaignResult

  ctx.audit({
    action: 'campaign_created',
    entityName: body.name,
    metadata: { campaign_id: result.id, channel: body.channel, recipient_count: leadIds.length },
  })

  if (!body.dispatch) {
    return created({ ...result, skipped_at_risk: atRisk })
  }
  // Defensivo: dispatch+scheduled_at juntos já foi recusado acima, então result.status é sempre
  // 'rascunho' aqui na prática -- mas nunca assume isso sem checar (api_create_campaign é quem
  // decide o status de verdade).
  if (result.status === 'rascunho') {
    const campaign = await loadActionRow(ctx, result.id)
    await requireOwnerOrAdmin(ctx, 'disparar')
    assertDispatchable(ctx, campaign)
    await assertSendReady(ctx, campaign)
    await takeDispatchLock(ctx, result.id)
    return performDispatch(ctx, campaign, { skipped_at_risk: atRisk })
  }
  return created({ ...result, skipped_at_risk: atRisk })
}

// ─── controle ────────────────────────────────────────────────────────────────

// Dois disparos simultâneos da MESMA campanha (duas execuções do N8N, um retry com
// chave nova) veem os dois 'rascunho' antes de o send-* gravar 'enviando' e ambos
// invocam a Edge Function: a cota não é cobrada em dobro (try_count_* é idempotente
// com FOR UPDATE), mas nascem DUAS cadeias de lotes e a cadência anti-ban cai pela
// metade. A trava é um contador atômico de vaga única por campanha, só pra cobrir
// essa janela; curta de propósito (um disparo que falhou, ex.: 402, pode ser
// repetido em seguida).
const DISPATCH_LOCK_WINDOW_SECONDS = 30

async function takeDispatchLock(ctx: ApiContext, campaignId: string): Promise<void> {
  const { data, error } = await ctx.sb.rpc('check_rate_limit', {
    p_key: `api:campaign_dispatch:${campaignId}`,
    p_max: 1,
    p_window_seconds: DISPATCH_LOCK_WINDOW_SECONDS,
  })
  if (error) {
    // Fail-closed: o disparo gasta cota e inicia envios, então na dúvida não dispara.
    console.error('[api-v1] check_rate_limit (trava de dispatch) falhou:', error.message)
    throw errors.upstream()
  }
  if (data !== true) {
    throw errors.conflict('Esta campanha acabou de ser disparada. Aguarde alguns segundos e confira o estado em GET /campaigns/{id}.')
  }
}

/**
 * Mecânica do disparo em si (grava started_by, invoca a Edge Function de envio, lê o
 * estado atual e audita). Assume que TODAS as pré-condições (dono/admin, campanha
 * 'rascunho', remetente pronto, trava anti-duplo-disparo) já foram checadas pelo CALLER
 * -- dispatchCampaign (rota POST /campaigns/:id/dispatch) continua fazendo essas checagens
 * antes de chamar esta função; a criação de campanha com dispatch:true (Task 6) roda as
 * mesmas checagens ANTES de decidir se cria a campanha, não depois, então não pode
 * duplicar esse trecho. `extra`, quando presente, é mesclado no objeto de resposta final
 * (usado só pela Task 6 para incluir skipped_at_risk; dispatchCampaign não passa nada,
 * comportamento idêntico ao de hoje).
 */
export async function performDispatch(ctx: ApiContext, campaign: ActionRow, extra?: Record<string, unknown>): Promise<ApiResult> {
  const id = campaign.id

  // O JWT da UI faz o send-* gravar started_by (atribui a notificação de conclusão a quem
  // disparou); com a service key essa gravação não acontece, então é feita aqui.
  unwrap(await ctx.sb.from('campaigns').update({ started_by: ctx.userId }).eq('id', id).eq('org_id', ctx.orgId))

  let dispatch: DispatchSummary
  try {
    dispatch = await invokeSendFunction(campaign.channel, { campaign_id: id })
  } catch (e) {
    // started_by foi gravado ANTES do envio: se o disparo falhou (402 de cota, conexão caída, 5xx) e a
    // campanha continua em rascunho, a tela não pode seguir mostrando "disparada por <token>".
    if (e instanceof ApiError) {
      const { error } = await ctx.sb.from('campaigns').update({ started_by: null })
        .eq('id', id).eq('org_id', ctx.orgId).eq('status', 'rascunho')
      if (error) console.error('[api-v1] não consegui desfazer started_by após disparo falho:', error.message)
    }
    throw e
  }
  const current = await readCurrentState(ctx, id)
  ctx.audit({
    action: 'campaign_dispatched',
    entityName: campaign.name,
    metadata: { campaign_id: id, previous_status: campaign.status, channel: campaign.channel, campaign_type: campaign.campaign_type },
  })
  return accepted({ id, ...current, dispatch, ...extra })
}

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

  defineRoute({
    method: 'POST',
    path: '/campaigns',
    scope: 'campaigns:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada',
    handler: createCampaign,
  }),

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
