// Criação de campanha pela API pública: POST /campaigns cria uma campanha SIMPLES
// de WhatsApp ou e-mail, como rascunho ou agendada.
//
// FORA DE ESCOPO nesta fase (não implementado -- o corpo com qualquer um destes
// campos é recusado com 400 pelo validador, que é whitelist): sequência multicanal
// (`campaign_type` fica restrito a prospecting/marketing nesta rota), `smart_list_id`
// como fonte de destinatário (só `lead_ids` ou `group_id`), mídia (`media_url`/
// `media_type`), mensagem interativa (`interactive`) e campanhas recorrentes
// (`campaign_schedules`) -- o wizard da tela continua sendo o único jeito de criar
// essas variantes mais complexas.
//
// Dispatch opcional (`dispatch:true`) reusa EXATAMENTE as mesmas checagens/função de
// POST /campaigns/:id/dispatch (campaigns-actions.ts: requireOwnerOrAdmin,
// assertDispatchable, assertSendReady, takeDispatchLock, performDispatch) -- nunca
// um atalho que pule alguma delas.
//
// SEGURANÇA (achado C1 de revisão): `api_create_campaign` é SECURITY DEFINER e
// insere `whatsapp_instance_id`/`email_config_id`/`whatsapp_template_id` sem
// validar org nenhuma por conta própria -- um id explícito de OUTRA organização
// passaria direto. Por isso todo id explícito (nunca o auto-selecionado, cuja
// própria consulta já filtra por org) é confirmado com `assertOwnedByOrg` ANTES
// de entrar no payload da RPC.

import { created } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import { enforceRateLimit } from '../rate-limit.ts'
import { ApiError, defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'
import { GROUPABLE_RADAR_STATUS } from './groups.ts'
import {
  type ActionRow,
  assertDispatchable,
  assertSendReady,
  CAMPAIGN_CHANNELS,
  loadActionRow,
  performDispatch,
  requireOwnerOrAdmin,
  takeDispatchLock,
} from './campaigns-actions.ts'

// ─── resolução de destinatários (lead_ids | group_id) ────────────────────────
// Mesmo critério de "quem pode ser destinatário" que grupos já usam: lead "normal"
// (radar_status nulo) ou oportunidade do Radar já ACEITA (GROUPABLE_RADAR_STATUS,
// importada de groups.ts -- nunca duplicar a constante).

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

/** Lead tem o contato necessário pro canal da campanha (telefone pra WhatsApp, e-mail pra
 *  e-mail) -- mesmo filtro que a tela aplica em TODA via de seleção de destinatário
 *  (CampaignCreateModal.tsx:1335 e :1401-1404). Sem isso, um grupo/lista sem telefone passa
 *  pela checagem de "não vazio" e, com dispatch:true, gasta 1 vaga de cota de WhatsApp sem
 *  entregar nada (cada destinatário falha com `missing_phone`) -- a "campanha fantasma" que o
 *  Review Focus do plano original queria evitar (achado I-A da revisão de segurança). */
function hasChannelContact(lead: { phone: string | null; email: string | null }, channel: 'whatsapp' | 'email'): boolean {
  const value = channel === 'email' ? lead.email : lead.phone
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * `lead_ids` explícitos: existência NA ORG + não apagado por LGPD + "agrupável"
 * (GROUPABLE_RADAR_STATUS) + `status <> 'descartado'` + contato do canal escolhido
 * (achado I-A). Diferente de assertLeadsGroupable (groups.ts), NADA lança por id
 * individual aqui -- um id inexistente/de outra org/apagado/Radar-não-aceito/descartado/
 * sem contato só é filtrado da lista; é resolveRecipientLeadIds quem decide o que fazer
 * se a lista final ficar vazia.
 */
async function resolveLeadIdsSource(ctx: ApiContext, rawIds: readonly string[], channel: 'whatsapp' | 'email'): Promise<string[]> {
  const ids = Array.from(new Set(rawIds.map((id) => id.toLowerCase())))
  const byId = new Map<string, { radar_status: string | null; status: string; phone: string | null; email: string | null }>()
  for (const part of chunkIds(ids, RECIPIENT_LEAD_ID_CHUNK)) {
    const rows = unwrap(
      await ctx.sb.from('leads').select('id,radar_status,status,phone,email').in('id', part).eq('org_id', ctx.orgId).is('lgpd_erased_at', null),
    ) as Array<{ id: string; radar_status: string | null; status: string; phone: string | null; email: string | null }> | null
    for (const row of rows ?? []) byId.set(row.id, row)
  }
  return ids.filter((id) => {
    const lead = byId.get(id)
    if (!lead) return false
    if (!GROUPABLE_RADAR_STATUS.has(lead.radar_status ?? null)) return false
    if (lead.status === 'descartado') return false
    return hasChannelContact(lead, channel)
  })
}

/** PostgREST recusa mais de GROUP_MEMBER_PAGE_SIZE linhas por chamada (PGRST_DB_MAX_ROWS,
 *  1000 por padrão neste projeto -- supabase/config.toml) -- sem paginar, um grupo com mais
 *  membros que isso perderia o resto em silêncio, numa ordem nem sequer previsível (sem
 *  ORDER BY). A tela não sofre disso porque lê os membros via um join embedado (sem o cap).
 *  Mesmo padrão de paginação de billing-snapshot/index.ts:106-124 (achado I-B). */
const GROUP_MEMBER_PAGE_SIZE = 1000

/**
 * `group_id`: o grupo precisa existir NESTA org (404 igual a inexistente). Os membros vêm
 * com o MESMO filtro de GET /groups/:id/members (groups.ts), PAGINADOS (achado I-B) e
 * filtrados por `status <> 'descartado'` + contato do canal escolhido (achado I-A, igual à
 * fonte lead_ids). Não reaplica GROUPABLE_RADAR_STATUS aqui: um lead só entra num grupo via
 * POST /groups/:id/members, que já exige essa mesma condição (assertLeadsGroupable) --
 * reaplicar seria checar a mesma coisa duas vezes.
 */
async function resolveGroupSource(ctx: ApiContext, groupId: string, channel: 'whatsapp' | 'email'): Promise<string[]> {
  const group = unwrap(
    await ctx.sb.from('lead_groups').select('id').eq('id', groupId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { id: string } | null
  if (!group) throw errors.notFound('Grupo')

  const leadIds: string[] = []
  let from = 0
  while (true) {
    const rows = unwrap(
      await ctx.sb.from('lead_group_members')
        .select('lead_id,leads!inner(id,status,phone,email)')
        .eq('org_id', ctx.orgId).eq('group_id', groupId)
        .eq('leads.org_id', ctx.orgId)
        .is('leads.lgpd_erased_at', null)
        .order('lead_id', { ascending: true })
        .range(from, from + GROUP_MEMBER_PAGE_SIZE - 1),
    ) as Array<{ lead_id: string; leads: { id: string; status: string; phone: string | null; email: string | null } }> | null
    const page = rows ?? []
    for (const row of page) {
      if (row.leads && row.leads.status !== 'descartado' && hasChannelContact(row.leads, channel)) {
        leadIds.push(row.lead_id)
      }
    }
    if (page.length < GROUP_MEMBER_PAGE_SIZE) break
    from += GROUP_MEMBER_PAGE_SIZE
  }
  return leadIds
}

/**
 * Resolve os destinatários de uma campanha a partir de EXATAMENTE uma fonte: `lead_ids`
 * (seleção explícita) OU `group_id` (grupo de leads). Usada por POST /campaigns. `channel`
 * decide qual contato (telefone/e-mail) é exigido de cada candidato (achado I-A).
 */
export async function resolveRecipientLeadIds(
  ctx: ApiContext,
  body: { lead_ids?: string[]; group_id?: string; channel: 'whatsapp' | 'email' },
): Promise<string[]> {
  const hasLeadIds = Array.isArray(body.lead_ids) && body.lead_ids.length > 0
  const hasGroupId = typeof body.group_id === 'string' && body.group_id.length > 0
  if (hasLeadIds === hasGroupId) {
    throw errors.invalid('Informe exatamente um destinatário: lead_ids ou group_id.')
  }
  const leadIds = hasLeadIds
    ? await resolveLeadIdsSource(ctx, body.lead_ids as string[], body.channel)
    : await resolveGroupSource(ctx, body.group_id as string, body.channel)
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

// ─── schema do corpo ──────────────────────────────────────────────────────────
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
// I-C (ruling do revisor): o default é 'prospecting', igual ao da tela (CampaignCreateModal.tsx:343),
// NUNCA 'marketing' -- campanhas 'marketing' desligam toda automação e processamento de IA na
// resposta (whatsapp-webhook/index.ts, meta-whatsapp-webhook); um agente que omite o campo (o caso
// comum) não pode criar sem querer uma campanha cujas respostas nunca disparam nada.
const DEFAULT_CAMPAIGN_TYPE = 'prospecting'
// Mesma janela 08:00-18:00 que o wizard pré-popula (toggle ligado por padrão numa
// campanha nova) -- ver resolveWorkHours.
const DEFAULT_WORK_HOURS_START = '08:00'
const DEFAULT_WORK_HOURS_END = '18:00'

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

// ─── validação de conteúdo e janela de horário ───────────────────────────────

/** `message_mode` só existe pra WhatsApp (M3: nulo pra e-mail). Resolvido ANTES das
 *  validações de conteúdo (achado I5b) pra validar o modo EFETIVO, não só a presença
 *  do template -- é o MESMO valor que entra no payload da RPC. */
function effectiveMessageMode(body: Pick<CreateCampaignBody, 'message_mode' | 'whatsapp_template_id'>): 'template' | 'free' {
  return body.message_mode ?? (body.whatsapp_template_id ? 'template' : 'free')
}

/**
 * `channel==='email'` exige subject+body_text (a tela nunca manda e-mail vazio).
 * WhatsApp valida pelo MODO EFETIVO (achado I5b), não só pela presença do template:
 * antes, `message_mode:'free'` com um `whatsapp_template_id` setado e sem body_text
 * passava (campanha "livre" com corpo nulo), e `message_mode:'template'` sem nenhum
 * template também passava.
 */
function assertMessageContentReady(body: CreateCampaignBody): void {
  if (body.channel === 'email') {
    if (!body.subject) throw errors.invalid('subject é obrigatório para campanhas de e-mail.')
    if (!body.body_text) throw errors.invalid('body_text é obrigatório para campanhas de e-mail.')
    return
  }
  const mode = effectiveMessageMode(body)
  if (mode === 'template' && !body.whatsapp_template_id) {
    throw errors.invalid('whatsapp_template_id é obrigatório quando message_mode é "template".')
  }
  if (mode === 'free' && !body.body_text) {
    throw errors.invalid('body_text é obrigatório quando message_mode é "free" (ou quando a campanha de WhatsApp não usa um template).')
  }
}

/**
 * work_hours_start/work_hours_end (ruling do revisor de segurança, achados I1+I5a):
 *   - NENHUM dos dois mencionado (omitido) -> aplica o default '08:00'/'18:00' (janela
 *     LIGADA) -- mesmo padrão já usado em daily_limit (omitido -> default 100).
 *   - os DOIS mencionados como `null` explícito -> sem janela (NULL/NULL no banco) --
 *     "desliguei de propósito", equivalente ao toggle desmarcado na tela.
 *   - os DOIS mencionados com horário válido -> usa como veio, desde que start < end
 *     (I5a: start >= end deixava `isWithinWorkHours`, em send-whatsapp, nunca true --
 *     a campanha ficaria presa reagendando pra sempre, nunca enviando).
 *   - exatamente UM mencionado (presente, null ou omitido) e o outro não -> 400, nunca
 *     uma janela pela metade.
 */
function resolveWorkHours(body: CreateCampaignBody): { start: string | null; end: string | null } {
  const rawStart = body.work_hours_start
  const rawEnd = body.work_hours_end
  const startMentioned = rawStart !== undefined
  const endMentioned = rawEnd !== undefined

  if (!startMentioned && !endMentioned) {
    return { start: DEFAULT_WORK_HOURS_START, end: DEFAULT_WORK_HOURS_END }
  }
  if (startMentioned !== endMentioned || (rawStart === null) !== (rawEnd === null)) {
    throw errors.invalid('Informe work_hours_start e work_hours_end juntos, ou nenhum dos dois.')
  }
  if (rawStart === null || rawEnd === null) {
    return { start: null, end: null }
  }
  // Invariante garantida pelas duas checagens acima: os dois são a mesma coisa (o caso
  // null/null já foi tratado) -- a partir daqui, os dois são string válida.
  const start = rawStart as string
  const end = rawEnd as string
  if (start >= end) {
    throw errors.invalid('work_hours_end deve ser depois de work_hours_start.')
  }
  return { start, end }
}

// ─── resolução de remetente (com checagem de org -- achado C1) ──────────────

/** Confere que um id explícito (nunca o auto-selecionado, cuja própria consulta já
 *  filtra por org) pertence a esta org antes de usá-lo -- `api_create_campaign` é
 *  SECURITY DEFINER e não valida org nenhuma sozinha: sem isso um token conseguiria
 *  apontar a campanha pra conexão/config/template de OUTRA org (achado C1 da revisão
 *  de segurança). 404, mesmo tratamento de "não existe" que group_id já usa aqui. */
async function assertOwnedByOrg(ctx: ApiContext, table: string, id: string, what: string): Promise<void> {
  const row = unwrap(
    await ctx.sb.from(table).select('id').eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { id: string } | null
  if (!row) throw errors.notFound(what)
}

/** Auto-seleção só quando a org tem EXATAMENTE 1 instância conectada -- 0 ou 2+ exige o id explícito. */
async function resolveWhatsappInstanceId(ctx: ApiContext, provided?: string): Promise<string> {
  if (provided) {
    await assertOwnedByOrg(ctx, 'whatsapp_instances', provided, 'Instância de WhatsApp')
    return provided
  }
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
  if (provided) {
    await assertOwnedByOrg(ctx, 'email_configs', provided, 'Configuração de e-mail')
    return provided
  }
  const rows = unwrap(
    await ctx.sb.from('email_configs').select('id').eq('org_id', ctx.orgId),
  ) as Array<{ id: string }> | null
  if (!rows || rows.length !== 1) {
    throw errors.invalid('Informe email_config_id: a organização tem mais de uma configuração de e-mail (ou nenhuma).')
  }
  return rows[0].id
}

/** Só resolve/exige o remetente do canal ESCOLHIDO -- o outro campo fica sempre null.
 *  Pra WhatsApp, confere também que um whatsapp_template_id explícito é desta org (C1). */
async function resolveChannelSender(
  ctx: ApiContext,
  body: CreateCampaignBody,
): Promise<{ whatsappInstanceId: string | null; emailConfigId: string | null }> {
  if (body.channel === 'whatsapp') {
    if (body.whatsapp_template_id) {
      await assertOwnedByOrg(ctx, 'whatsapp_templates', body.whatsapp_template_id, 'Template de WhatsApp')
    }
    return { whatsappInstanceId: await resolveWhatsappInstanceId(ctx, body.whatsapp_instance_id), emailConfigId: null }
  }
  return { whatsappInstanceId: null, emailConfigId: await resolveEmailConfigId(ctx, body.email_config_id) }
}

// ─── handler ──────────────────────────────────────────────────────────────────

/**
 * Sequência do handler:
 *   1. parse (whitelist);
 *   2. validações cruzadas (conteúdo por modo efetivo, janela de horário incl. invertida,
 *      dispatch+scheduled_at) -- 400, sem nenhuma escrita/consulta ao banco ainda;
 *   3. `dispatch:true` OU `scheduled_at` preenchido exigem o escopo campaigns:send ANTES de
 *      qualquer resolução/escrita (achado I4: agendar é, na prática, pedir pro cron
 *      auto-resume-campaigns disparar depois -- o mesmo poder de dispatch:true, só adiado);
 *   4. `dispatch:true` exige também Idempotency-Key (achado I3: o envio acontece nesta MESMA
 *      chamada -- sem a chave, um retry depois de um 5xx/timeout cria+dispara em dobro);
 *   5. resolve o remetente do canal, com checagem de org em todo id explícito (achado C1);
 *   6. se `dispatch:true`: confere papel (owner/admin) e remetente pronto ANTES de criar
 *      qualquer coisa (achado I2: falha rápida, nada fica órfão);
 *   7-8. resolve destinatários + prévia de risco (nunca lança);
 *   9. RPC atômica api_create_campaign -- todo default já resolvido aqui no TS, o COALESCE
 *      da RPC é só rede de segurança;
 *   10. audita;
 *   11-12. sem dispatch -> 201; com dispatch -> reusa EXATAMENTE as mesmas checagens/função de
 *      POST /campaigns/:id/dispatch; uma falha DEPOIS da criação (trava anti-corrida, Edge
 *      Function) nunca vira exceção que esconde o id recém-criado (achado I2) -- vira
 *      `dispatch: {state: 'failed_to_start', ...}` no mesmo 201, igual ao padrão que
 *      resumeCampaign já usa pro envio pós-RPC.
 */
async function createCampaign(ctx: ApiContext): Promise<ApiResult> {
  const body = createCampaignSchema.parse(await ctx.body())

  assertMessageContentReady(body)
  const workHours = resolveWorkHours(body)
  const schedulesLater = body.scheduled_at !== undefined && body.scheduled_at !== null
  // I-D: auto-resume-campaigns (cron de ~5 min) reivindica qualquer 'agendada' com
  // scheduled_at <= now() na próxima varredura -- um scheduled_at passado ou "agora" É, na
  // prática, um disparo imediato que contorna TANTO a checagem de papel owner/admin QUANTO a
  // exigência de Idempotency-Key que dispatch:true tem (um retry de timeout criaria duas
  // campanhas agendadas, ambas disparando). Mesma regra da tela (CampaignCreateModal.tsx:1709-1714).
  if (schedulesLater && Date.parse(body.scheduled_at as string) <= Date.now()) {
    throw errors.invalid('scheduled_at deve ser uma data no futuro.')
  }
  if (body.dispatch && schedulesLater) {
    throw errors.invalid('Não é possível disparar imediatamente (dispatch=true) e agendar (scheduled_at) ao mesmo tempo.')
  }
  // I4: agendar um envio futuro é, na prática, pedir pro cron auto-resume-campaigns disparar
  // depois -- o mesmo poder de dispatch:true, só adiado. Exige o MESMO escopo. Não exige papel
  // owner/admin aqui: a tela não gateia agendar por papel (só disparar/pausar/retomar/reiniciar).
  if ((body.dispatch || schedulesLater) && !ctx.scopes.has('campaigns:send')) {
    throw errors.insufficientScope('campaigns:send')
  }
  // I3: dispatch:true manda um envio de verdade nesta própria chamada -- sem Idempotency-Key,
  // um retry (gateway só cacheia 2xx; timeout/5xx libera a chave) cria+dispara uma SEGUNDA
  // campanha pros mesmos leads.
  if (body.dispatch && !ctx.idempotencyKey) {
    throw new ApiError(
      400,
      'idempotency_key_required',
      'Esta rota exige o header Idempotency-Key quando dispatch=true (evita criar e disparar a campanha em dobro se a requisição for repetida).',
    )
  }
  // I-E: a classe da ROTA é 'write' (a maior parte do tráfego -- criar rascunho/agendar --
  // não envia nada), mas dispatch:true manda de verdade NESTA chamada. 'write' permite ~3x
  // mais req/min que 'send', e e-mail não tem cota de campanhas nenhuma -- pra e-mail, o
  // orçamento de 'send' é o ÚNICO freio de throughput de envio que existe. Sem isto,
  // dispatch:true contornava esse freio por inteiro.
  if (body.dispatch) {
    await enforceRateLimit(ctx.sb, { tokenId: ctx.tokenId, orgId: ctx.orgId, plan: ctx.plan, routeClass: 'send' })
  }

  const { whatsappInstanceId, emailConfigId } = await resolveChannelSender(ctx, body)

  // I2: falha rápida ANTES de criar nada. Um dispatch:true que ia falhar por papel ou por
  // remetente não pronto não pode deixar uma campanha órfã (criada, nunca disparada, com a
  // Idempotency-Key já consumida apontando pra ela).
  if (body.dispatch) {
    await requireOwnerOrAdmin(ctx, 'disparar')
    const syntheticRow: ActionRow = {
      id: '', name: body.name, channel: body.channel, campaign_type: body.campaign_type ?? DEFAULT_CAMPAIGN_TYPE,
      status: 'rascunho', total_recipients: 0, whatsapp_instance_id: whatsappInstanceId, email_config_id: emailConfigId,
    }
    await assertSendReady(ctx, syntheticRow)
  }

  const leadIds = await resolveRecipientLeadIds(ctx, body)
  const atRisk = await previewAtRiskRecipients(ctx, leadIds, body.channel)

  const isWhatsapp = body.channel === 'whatsapp'
  const campaignPayload = {
    name: body.name,
    channel: body.channel,
    campaign_type: body.campaign_type ?? DEFAULT_CAMPAIGN_TYPE,
    subject: body.subject ?? null,
    body_text: body.body_text ?? null,
    scheduled_at: body.scheduled_at ?? null,
    whatsapp_instance_id: whatsappInstanceId,
    email_config_id: emailConfigId,
    // M3: campos específicos de WhatsApp nunca entram numa campanha de e-mail.
    whatsapp_template_id: isWhatsapp ? (body.whatsapp_template_id ?? null) : null,
    message_mode: isWhatsapp ? effectiveMessageMode(body) : null,
    template_bindings: isWhatsapp ? (body.template_bindings ?? null) : null,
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
  if (result.status !== 'rascunho') {
    // Defensivo (M2): dispatch+scheduled_at juntos já foi recusado acima, então isto é
    // inalcançável na prática -- mas nunca assume sem checar (api_create_campaign é quem
    // decide o status de verdade). Sinaliza explicitamente em vez de silenciar o pedido de disparo.
    return created({
      ...result,
      skipped_at_risk: atRisk,
      dispatch: { state: 'not_dispatched', reason: `A campanha foi criada com status '${result.status}' (não rascunho); dispatch não foi executado.` },
    })
  }

  const campaign = await loadActionRow(ctx, result.id)
  assertDispatchable(ctx, campaign)
  // I2: a campanha JÁ FOI criada (commitada) a partir daqui -- uma falha de agora em diante
  // (trava anti-corrida, Edge Function de envio) NUNCA pode virar uma exceção que esconde o id
  // recém-criado, senão um retry (idempotency key já liberada por não ter sido um 2xx) criaria
  // uma SEGUNDA campanha pros mesmos leads. Mesmo princípio que resumeCampaign já aplica.
  try {
    await takeDispatchLock(ctx, result.id)
    return await performDispatch(ctx, campaign, { skipped_at_risk: atRisk })
  } catch (e) {
    if (!(e instanceof ApiError)) throw e
    return created({
      ...result,
      skipped_at_risk: atRisk,
      dispatch: { state: 'failed_to_start', error: { code: e.code, message: e.message } },
    })
  }
}

export const campaignCreateRoutes: RouteDef[] = [
  defineRoute({
    method: 'POST',
    path: '/campaigns',
    scope: 'campaigns:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria uma campanha de WhatsApp ou e-mail como rascunho ou agendada',
    handler: createCampaign,
  }),
]
