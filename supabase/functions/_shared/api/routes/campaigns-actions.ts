// Mecânica compartilhada de AÇÃO sobre uma campanha (carregar com pré-condições
// de estado/papel e disparar via as MESMAS Edge Functions que a UI usa). Usada
// por campaigns.ts (POST /campaigns/:id/dispatch, pause, resume, restart) E por
// campaigns-create.ts (POST /campaigns com dispatch:true -- reusa EXATAMENTE as
// mesmas checagens, nunca um atalho que pule alguma delas).
//
// Isolada num arquivo próprio pra evitar import circular: campaigns.ts e
// campaigns-create.ts dependem os dois DESTE arquivo, mas nunca um do outro
// diretamente (mesmo padrão de leads.ts/leads-actions.ts dependendo de leads-db.ts).
//
// ARMADILHA CRÍTICA (confirmada lendo send-whatsapp/index.ts:360-362 e
// send-email/index.ts:232-248): chamadas com a SERVICE KEY não filtram a campanha
// por org (`callerOrgId = null`). Por isso TODA função aqui carrega a campanha
// com `.eq('org_id', ctx.orgId)` ANTES e devolve 404 se não for da org -- sem
// isso um token poderia disparar a campanha de outra organização.

import { accepted } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { ApiError, errors, type ApiContext, type ApiResult } from '../types.ts'

export const CAMPAIGN_CHANNELS = ['email', 'whatsapp'] as const

const ADMIN_ROLES: readonly string[] = ['owner', 'admin']
// Mesmo gate do trigger enforce_sequence_plan (check_campaign_sequence_plan).
const SEQUENCE_PLANS: readonly string[] = ['pro', 'business']

/** Quanto esperar a Edge Function antes de responder 202. Os 1ºs segundos já revelam
 *  todo erro de pré-condição (cota 402, instância desconectada, assinatura); depois
 *  disso o lote roda por minutos (anti-ban) e a Edge Function CONTINUA mesmo que a
 *  gente solte a conexão -- é o mesmo padrão do scheduleNextBatch do send-whatsapp. */
const DISPATCH_WAIT_MS = 12_000

const ACTION_COLUMNS = 'id,name,channel,campaign_type,status,total_recipients,whatsapp_instance_id,email_config_id'

export interface ActionRow {
  id: string
  name: string
  channel: 'email' | 'whatsapp'
  campaign_type: 'prospecting' | 'marketing' | 'sequence'
  status: string
  total_recipients: number
  whatsapp_instance_id: string | null
  email_config_id: string | null
}

// ─── carga e pré-condições ───────────────────────────────────────────────────

export async function loadActionRow(ctx: ApiContext, id: string): Promise<ActionRow> {
  const row = unwrap(
    await ctx.sb.from('campaigns').select(ACTION_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as ActionRow | null
  if (!row) throw errors.notFound('Campanha')
  return row
}

/** Mesmo gate da UI (isAdmin): a RPC pause_campaign já exigia owner/admin; Disparar era a
 *  única ação sem gate na tela de detalhe (Fase 26.3). O escopo campaigns:send é concedido
 *  também a `member`, então o papel do DONO do token é conferido aqui (e de novo no SQL). */
export async function requireOwnerOrAdmin(ctx: ApiContext, verb: string): Promise<void> {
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
 *  depois de debitar cota (instância desconectada, sequência sem passos). Também usada ANTES
 *  de `campaigns` existir de verdade (POST /campaigns com dispatch:true), com um ActionRow
 *  sintético montado a partir dos valores já resolvidos -- `campaign.id` só é lido pelo ramo
 *  multi-instância, que nunca roda aí porque `whatsapp_instance_id` já vem sempre preenchido
 *  nesse caminho. */
export async function assertSendReady(ctx: ApiContext, campaign: ActionRow): Promise<void> {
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

export function assertDispatchable(ctx: ApiContext, campaign: ActionRow): void {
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

export type DispatchSummary =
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
export async function invokeSendFunction(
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

export async function readCurrentState(ctx: ApiContext, id: string): Promise<Record<string, unknown>> {
  const row = unwrap(
    await ctx.sb.from('campaigns').select('status,pause_reason,sent_count,failed_count,total_recipients')
      .eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Record<string, unknown> | null
  return row ?? {}
}

/** Cota do plano logo APÓS um disparo bem-sucedido -- só WhatsApp tem esse conceito
 *  (e-mail não tem teto de campanhas). Antes só aparecia {limit, used} no erro 402
 *  (mapEdgeError); um disparo que deu certo nunca dizia quanto sobrou do ciclo.
 *  Mesma RPC que o congelamento de ciclo usa (peek_whatsapp_campaign_quota, migration
 *  590) -- só leitura, não debita nada de novo. Falha aqui não pode derrubar a
 *  resposta: o disparo já aconteceu, só a visibilidade de cota fica ausente. */
async function peekWhatsappQuota(ctx: ApiContext): Promise<{ limit: number; used: number; remaining: number } | undefined> {
  const { data, error } = await ctx.sb.rpc('peek_whatsapp_campaign_quota', { p_org_id: ctx.orgId })
  if (error) {
    console.error('[api-v1] peek_whatsapp_campaign_quota falhou após disparo (só a visibilidade de cota é afetada):', error.message)
    return undefined
  }
  const q = data as { ok?: boolean; limit?: number; used?: number; remaining?: number } | null
  if (!q || q.ok !== true || typeof q.limit !== 'number' || typeof q.used !== 'number' || typeof q.remaining !== 'number') return undefined
  return { limit: q.limit, used: q.used, remaining: q.remaining }
}

// ─── trava anti-corrida + disparo ────────────────────────────────────────────

// Dois disparos simultâneos da MESMA campanha (duas execuções do N8N, um retry com
// chave nova) veem os dois 'rascunho' antes de o send-* gravar 'enviando' e ambos
// invocam a Edge Function: a cota não é cobrada em dobro (try_count_* é idempotente
// com FOR UPDATE), mas nascem DUAS cadeias de lotes e a cadência anti-ban cai pela
// metade. A trava é um contador atômico de vaga única por campanha, só pra cobrir
// essa janela; curta de propósito (um disparo que falhou, ex.: 402, pode ser
// repetido em seguida).
const DISPATCH_LOCK_WINDOW_SECONDS = 30

export async function takeDispatchLock(ctx: ApiContext, campaignId: string): Promise<void> {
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
 * -- a rota POST /campaigns/:id/dispatch e a criação com dispatch:true (POST /campaigns)
 * fazem essas checagens antes de chamar esta função; nenhuma duplica este trecho.
 * `extra`, quando presente, é mesclado no objeto de resposta final (usado pela criação
 * de campanha pra incluir skipped_at_risk; dispatchCampaign não passa nada).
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
  const quota = campaign.channel === 'whatsapp' ? await peekWhatsappQuota(ctx) : undefined
  ctx.audit({
    action: 'campaign_dispatched',
    entityName: campaign.name,
    metadata: { campaign_id: id, previous_status: campaign.status, channel: campaign.channel, campaign_type: campaign.campaign_type },
  })
  return accepted({ id, ...current, dispatch, ...(quota ? { quota } : {}), ...extra })
}
