import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { classifyWhatsAppError, ERROR_KIND_LABEL, type ClassifiedError } from '../_shared/send-errors.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
// Bloco 6a (Fase 3): religa o pipeline de envio com os módulos puros do
// Bloco 2a/2b (template-send.ts, template-bindings.ts) e a coluna
// message_mode (migration 531) -- ver docs/superpowers/plans/2026-09-25-
// whatsapp-oficial-fase3-bloco6a-pipeline-backend.md. sendViaMetaOfficial/
// buildNamedParameters/buildPositionalParameters/isWithin24hWindow/
// MetaTemplateParams deixaram de ser usados diretamente aqui -- agora vivem
// dentro de dispatchMetaMessage (_shared/whatsapp/meta-dispatch.ts).
import { resolveMessageMode, type MessageMode } from '../_shared/whatsapp/message-mode.ts'
import { validateBindings, type TemplateBindings } from '../_shared/whatsapp/template-bindings.ts'
import { parseTemplateComponents } from '../_shared/whatsapp/template-parse.ts'
import { dispatchMetaMessage, type OfficialTemplateRow } from '../_shared/whatsapp/meta-dispatch.ts'
import { resolveMetaInteractive } from '../_shared/whatsapp/meta-interactive-resolve.ts'
import { recordOutbound } from '../_shared/whatsapp/record-outbound.ts'
import { resolveBsuidFallback, type BsuidRecipient } from '../_shared/whatsapp/recipient-resolve.ts'
import { getWarmupState, clampSpeed, stepDownSpeed, applyVolumeRange } from '../_shared/warmup.ts'
import { isRiskProfile, isUnrestricted, getHealthThrottle, DEFAULT_RISK_PROFILE, type RiskProfile } from '../_shared/risk-profile.ts'
import { chipPersona } from '../_shared/chip-persona.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { isRetryEligible, calcRetryAfter } from '../_shared/retry-policy.ts'
import { checkOfficialWhatsAppEligibility, type OfficialWhatsAppEligibility } from '../_shared/whatsapp/eligibility.ts'
import { resolveSpintax } from '../_shared/spintax.ts'
import { interpolateMessageBody, appendOptOutFooter, truncateCaption } from '../_shared/message-vars.ts'
import { jitterDailyCap } from '../_shared/cap-jitter.ts'
import { logCampaignEvent, logCampaignEventOnce, logBatchSent } from '../_shared/campaign-events.ts'
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
import { MIME_MAP, composingDelayMs } from '../_shared/whatsapp-media.ts'
import { parseStoredInteractive } from '../_shared/interactive-normalize.ts'
import { interpolateInteractive } from '../_shared/interactive-interpolate.ts'
import { evaluateInteractiveGate, campaignTypeAllowsInteractive } from '../_shared/interactive-gate.ts'
import { deliverInteractive } from '../_shared/whatsapp-deliver.ts'
import { buildFallbackText } from '../_shared/interactive-fallback.ts'
import { extractWaMessageId } from '../_shared/evolution.ts'
import { allowedMediaUrl } from '../_shared/media-url-guard.ts'
import { loadMediaForEvolution, describeMediaFailure, safeMediaFileName, type LoadedMedia } from '../_shared/media-fetch.ts'
import { linkPreviewAllowed } from '../_shared/link-preview-guard.ts'
import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'
import { sendEvolutionWithDigitFallback } from '../_shared/whatsapp/evolution-send-with-fallback.ts'
import { logError } from '../_shared/log-error.ts'
import type { InteractiveMessage } from '../_shared/interactive-types.ts'
import { getTierDailyCap } from '../_shared/whatsapp/tier-cap.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// ─── Configuração por velocidade ──────────────────────────────────────────────
// Delays longos (> 90s) usam next_batch_at: a função salva o próximo horário
// no banco e retorna imediatamente. O cron 'dizpara-resume-next-batch' (1/min)
// chama auto-resume-campaigns que retoma o lote quando next_batch_at chegar.
//
// muito_lento (~30 min/msg): máxima proteção anti-ban (recomendado para números novos ou após restrição)
// lento       (~20 min/msg): base 20 min
// medio       (~10 min/msg): base 10 min
// rapido      (~4 min/msg):  base 3 min + jitter → 3-5 min
// Warmup (10 dias): dia1=15,dia2=25,dia3-4=50,dia5-6=80,dia7-8=150,dia9-10=250,dia11+=livre
const SPEED_CONFIG = {
  muito_lento: { baseMs: 30 * 60_000, batchSize: 1 },  // 30 min
  lento:       { baseMs: 20 * 60_000, batchSize: 1 },  // 20 min
  medio:       { baseMs: 10 * 60_000, batchSize: 1 },  // 10 min
  rapido:      { baseMs:  3 * 60_000, batchSize: 1 },  // 3 min base (3-5 min c/ jitter)
} as const
type SendSpeed = keyof typeof SPEED_CONFIG

// Threshold: se delay > 90s, usa next_batch_at (agendar) em vez de esperar
const LONG_DELAY_THRESHOLD_MS = 90_000

// Circuit-breaker de saúde do número: nº de falhas REAIS de envio consecutivas
// (não desconexão/rate-limit, que já têm tratamento próprio) que pausam a campanha.
// Sinal de chip com problema (throttling/shadow-ban) ou sequência de contatos ruins —
// continuar disparando só piora. Reseta a cada envio bem-sucedido.
const CIRCUIT_BREAKER_THRESHOLD = 5

// Circuit breaker de DEGRADAÇÃO de interativa (Fase 7 da feature de
// interativas) — distinto do CIRCUIT_BREAKER_THRESHOLD acima (que é sobre
// falha REAL de envio). Degradação não é falha — a mensagem chegou, só como
// texto — mas 3 degradações consecutivas na mesma instância/lote sinalizam
// que a Evolution mudou de contrato ou algo está sistematicamente errado no
// payload; continuar tentando em cada destinatário só soma round-trips
// inúteis. Reseta a cada envio interativo bem-sucedido (não-degradado).
const INTERACTIVE_DEGRADE_CIRCUIT_THRESHOLD = 3

// Teto diário de mensagens interativas por chip — v1 sem UI de configuração
// (nenhum campo no composer ainda expõe isso; Fase 10+ pode tornar
// configurável). Valor conservador: bem abaixo do teto de warm-up maduro
// (MATURE_DAILY_CAP em warmup.ts) para deixar margem pro restante do volume
// da campanha ser texto puro, já que só marketing/sequence usam interativa.
const INTERACTIVE_DAILY_CAP_DEFAULT = 200

// Intervalo de verificação cooperativa de pausa: a cada N mensagens o loop
// relê o status da campanha para detectar pausa manual do admin.
const PAUSE_CHECK_INTERVAL = 5


function antibanDelay(baseMs: number, addRandom: boolean): Promise<void> {
  // Intervalo aleatório ativo: +0 a 33% do base (parece mais humano).
  // Caso contrário: jitter ±15% do base.
  // Para rapido (3 min base): 33% = +60s → range 3-4 min efetivo
  // Para medio (10 min):      33% = +200s → range 10-13 min
  // Para lento (20 min):      33% = +400s → range 20-27 min
  const jitter = addRandom
    ? Math.floor(Math.random() * (baseMs * 0.33))
    : Math.floor(Math.random() * (baseMs * 0.15))
  return new Promise(r => setTimeout(r, baseMs + jitter))
}

// Calcula next_batch_at somando o delay ao momento atual
function calcNextBatchAt(baseMs: number, addRandom: boolean): Date {
  const jitter = addRandom
    ? Math.floor(Math.random() * (baseMs * 0.33))
    : Math.floor(Math.random() * (baseMs * 0.15))
  return new Date(Date.now() + baseMs + jitter)
}

// Pausa de descanso: a cada 20-30 envios (threshold rolado por campanha na
// primeira vez que é usado), agenda um descanso de 15-30min via
// next_batch_at. Simula um padrão de uso mais humano do que um fluxo
// contínuo e ininterrupto de mensagens o dia inteiro.
// Retorna true se agendou um descanso (o chamador deve parar de processar
// mais lotes nesta invocação).
async function maybeScheduleRest(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  campaignId: string,
  stepId: string | null,
  sendsSinceRest: number,
  restThreshold: number | null,
  // Fase 6.3.2 do plano Anti-ban v3: quando ainda não há threshold persistido
  // pra esta campanha, usa o limiar da PERSONA do chip (18-32, fixo por
  // instância) em vez de um sorteio genérico igual pra qualquer chip da
  // plataforma — sem isso todo chip converge pra distribuição idêntica
  // (20-30 uniforme), o que é exatamente o padrão que denuncia automação.
  personaRestThreshold?: number,
): Promise<boolean> {
  const threshold = restThreshold ?? personaRestThreshold ?? (20 + Math.floor(Math.random() * 11)) // 20-30
  if (sendsSinceRest < threshold) {
    if (restThreshold === null) {
      // Primeira vez: persiste o threshold rolado para não recalcular diferente a cada invocação
      await supabase.from('campaigns').update({ rest_threshold: threshold }).eq('id', campaignId)
    }
    return false
  }
  const restMs = (15 + Math.floor(Math.random() * 16)) * 60_000 // 15-30 min
  const nextAt = new Date(Date.now() + restMs)
  await supabase.from('campaigns').update({
    next_batch_at: nextAt.toISOString(),
    next_batch_step_id: stepId,
    sends_since_rest: 0,
    rest_threshold: null, // re-rola no próximo ciclo
  }).eq('id', campaignId)
  return true
}

// Calcula o próximo início de horário comercial em UTC para agendamento via next_batch_at.
// BRT é UTC-3, então sh:sm BRT = (sh+3):sm UTC no mesmo dia BRT.
// Jitter de 0-20min determinístico por (chave, dia): a campanha não começa
// todo santo dia exatamente no minuto 0 do horário comercial — outro padrão
// redondo e facilmente detectável.
function calcNextWorkStart(start: string, jitterSeedKey?: string): Date {
  const [sh, sm] = start.split(':').map(Number)
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const startMinutes = sh * 60 + (sm || 0)
  // Se já passou do início do trabalho hoje (ou é exatamente durante), agenda pra amanhã
  const dayOffset = currentMinutes < startMinutes ? 0 : 1
  const dateKey = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset))
    .toISOString().slice(0, 10)
  const jitterMinutes = jitterSeedKey ? jitterMinutesForDay(jitterSeedKey, dateKey) : 0
  const totalMinutes = (sm || 0) + jitterMinutes
  return new Date(Date.UTC(
    brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset,
    sh + 3, totalMinutes, 0, 0,
  ))
}

// Offset determinístico de 0-20min por (chave, dia) — mesma técnica de hash
// do cap-jitter, mas mapeando para minutos em vez de fração de teto.
function jitterMinutesForDay(seedKey: string, dateKey: string): number {
  let hash = 0x811c9dc5
  const input = `worktime:${seedKey}:${dateKey}`
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const unit = (hash >>> 0) / 0x100000000 // [0, 1) — evita unit===1.0 quando hash===0xffffffff
  return Math.floor(unit * 21) // 0-20
}

// ─── Horário de funcionamento (UTC-3, Brasília) ───────────────────────────────
// Horário comercial padrão quando a campanha não define janela.
const DEFAULT_WORK_START = '08:00'
const DEFAULT_WORK_END = '18:00'

function isWithinWorkHours(start: string | null, end: string | null): boolean {
  // null/null = horário comercial desativado pelo usuário → enviar a qualquer hora
  if (start === null && end === null) return true
  const s = start || DEFAULT_WORK_START
  const e = end || DEFAULT_WORK_END
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const [sh, sm] = s.split(':').map(Number)
  const [eh, em] = e.split(':').map(Number)
  return currentMinutes >= sh * 60 + (sm || 0) && currentMinutes < eh * 60 + (em || 0)
}

// Piso de madrugada (Fase 6.1 do plano Anti-ban v3): 00h-06h BRT, o único
// horário que nenhum perfil (exceto 'livre') pode ultrapassar, mesmo com a
// janela de horário desligada ou configurada pra cobrir esse período.
function isMadrugadaFloorActive(): boolean {
  const brtHour = new Date(Date.now() - 3 * 60 * 60 * 1000).getUTCHours()
  return brtHour >= 0 && brtHour < 6
}

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// Retorna a data atual no fuso BRT (UTC-3) como string 'YYYY-MM-DD'
function todayBRT(): string {
  const brt = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return brt.toISOString().slice(0, 10)
}

// Meia-noite BRT do dia SEGUINTE a `today` (formato 'YYYY-MM-DD'), em UTC ISO.
// O cooldown de lead_instance_contacted expira exatamente nesse instante
// (dedup é por contact_date = today, uma data de calendário BRT, não uma
// janela rolante de 24h) — usado como retry_after pra reenfileirar recipients
// pulados por dedup em vez de descartá-los (Fase 2.5 da auditoria).
function tomorrowBrtMidnightUtc(today: string): string {
  const todayBrtMidnightUtc = new Date(`${today}T03:00:00.000Z`).getTime()
  return new Date(todayBrtMidnightUtc + 24 * 60 * 60 * 1000).toISOString()
}

// ─── Notificação de conclusão ─────────────────────────────────────────────────
async function insertCompletionNotification(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  campaign: { id: string; org_id: string; name: string; total_recipients: number; started_at: string | null },
  sent: number,
  failed: number,
  dispatcherName = '',
) {
  const type = failed > 0 ? 'warning' : 'success'
  const total = campaign.total_recipients ?? sent + failed

  await supabase.from('notifications').insert({
    org_id: campaign.org_id,
    title: `Campanha "${campaign.name}" finalizada`,
    body: buildCompletionMessageBody({
      sent, total, failed,
      startedAt: campaign.started_at,
      dispatcherName,
      unit: 'mensagens enviadas',
    }),
    type,
    link: `/campaigns/${campaign.id}`,
  })
}

// ─── Self-invocation para próximo lote ────────────────────────────────────────
// MUST be awaited before returning the HTTP response — Supabase tears down the
// isolate immediately after the response is sent, so fire-and-forget fetch()
// calls are never guaranteed to complete.
async function scheduleNextBatch(campaign_id: string, step_id?: string): Promise<void> {
  try {
    const batchBody = step_id ? { campaign_id, step_id } : { campaign_id }
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-whatsapp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SERVICE_KEY}`,
      },
      body: JSON.stringify(batchBody),
      signal: AbortSignal.timeout(20_000),
    })
    // Cancel body to avoid holding the connection open — we only need the
    // response headers to confirm the next invocation was accepted.
    res.body?.cancel().catch(() => {})
  } catch (err) {
    console.error('[send-whatsapp] scheduleNextBatch failed — campanha pode não avançar automaticamente:', err)
  }
}

// ─── Handler principal ────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {

  // ─── Autenticação: aceita SERVICE_KEY (interno) ou JWT de usuário ─────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const token = authHeader.replace('Bearer ', '')
  let callerOrgId: string | null = null
  let callerUserId: string | null = null

  if (token !== SERVICE_KEY) {
    const anonClient = createClient(SUPABASE_URL, ANON_KEY)
    const { data: { user }, error: authErr } = await anonClient.auth.getUser(token)
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    const { data: callerProfile } = await supabase
      .from('profiles').select('org_id, role').eq('id', user.id).single()
    if (!callerProfile) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    callerOrgId = callerProfile.org_id
    callerUserId = user.id
  }

  let campaign_id: string | undefined
  let step_id: string | undefined
  try {
    const body = await req.json()
    campaign_id = body?.campaign_id
    step_id = body?.step_id
  } catch {
    return new Response(JSON.stringify({ error: 'JSON inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (!campaign_id) {
    return new Response(JSON.stringify({ error: 'campaign_id required' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!UUID_RE.test(campaign_id)) {
    return new Response(JSON.stringify({ error: 'campaign_id inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (step_id && !UUID_RE.test(step_id)) {
    return new Response(JSON.stringify({ error: 'step_id inválido' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Buscar campanha + instância WhatsApp.
  // Quando a chamada vem de um usuário (não service_role), filtramos por org_id
  // para evitar IDOR: sem o filtro, um usuário poderia fornecer o campaign_id de
  // outra org e descobrir se ele existe antes do check de ownership abaixo.
  const { data: campaign } = callerOrgId !== null
    ? await supabase.from('campaigns').select('*, whatsapp_instances(*)').eq('id', campaign_id).eq('org_id', callerOrgId).single()
    : await supabase.from('campaigns').select('*, whatsapp_instances(*)').eq('id', campaign_id).single()

  if (!campaign || (campaign.campaign_type !== 'sequence' && campaign.channel !== 'whatsapp')) {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada ou não é WhatsApp' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Fase 2, Bloco 2: se a campanha tem um template vinculado, busca a linha
  // uma única vez (fora do loop por destinatário -- o template é o mesmo
  // pra todos). Só usa se status='approved' E pertence à mesma org: um
  // template pausado/rejeitado/de outra org depois de a campanha já estar
  // configurada não deveria voltar a ser usado silenciosamente -- cai no
  // fallback de texto livre (e a checagem de janela de 24h volta a valer).
  // `instance_id` também é trazido aqui (não filtrado na query, checado no
  // loop) porque whatsapp_templates.instance_id é NOT NULL (migration 516)
  // -- todo template pertence a exatamente 1 número/instância, e em modo
  // multi-instância o chip que vai enviar pode não ser o dono do template
  // (achado HIGH da revisão de qualidade, já previsto na Task 5 do plano).
  // Bloco 6a (Fase 3): components/media_assets são o que faltava pra montar
  // header/footer/botões de verdade (buildTemplateSendComponents) em vez do
  // hardcode `[{type:'body', parameters}]` de sempre -- sem esses 2 campos o
  // pipeline era estruturalmente incapaz de montar um template rico.
  // whatsapp_instances(waba_id) é um join aninhado pela FK instance_id, só
  // pra saber a WABA dona do template (Sub-tarefa 5.3 -- comparação correta
  // é por waba_id, não por instance_id: o template pertence à WABA inteira,
  // não a um número específico).
  // Interface NOMEADA em vez de inline: achado ao vivo rodando `deno check`
  // (Sub-tarefa 5.6) -- um cast `valor as typeof officialTemplate` dentro do
  // próprio bloco que atribui `officialTemplate` faz o TypeScript resolver o
  // tipo da variável como `never` em todo o resto da função (mesmo quirk
  // documentado abaixo em SequenceStepRow). Um tipo nomeado, sem
  // autorreferência circular via `typeof`, evita o problema.
  interface OfficialTemplateRowLocal {
    name: string
    language: string
    parameter_format: 'NAMED' | 'POSITIONAL'
    variable_map: string[]
    instance_id: string
    components: unknown[]
    media_assets: { header?: string; cards?: string[] } | null
    whatsapp_instances: { waba_id: string | null } | null
  }
  // Bloco 6a (Fase 3): components/media_assets são o que faltava pra montar
  // header/footer/botões de verdade (buildTemplateSendComponents) em vez do
  // hardcode `[{type:'body', parameters}]` de sempre -- sem esses 2 campos o
  // pipeline era estruturalmente incapaz de montar um template rico.
  // whatsapp_instances(waba_id) é um join aninhado pela FK instance_id, só
  // pra saber a WABA dona do template (Sub-tarefa 5.3 -- comparação correta
  // é por waba_id, não por instance_id: o template pertence à WABA inteira,
  // não a um número específico).
  // Resolvida mais abaixo, depois de `linkedTemplateId` -- em campanha de
  // sequência o template mora em `campaign_steps.whatsapp_template_id`, não
  // em `campaign.whatsapp_template_id` (ver comentário na resolução real).
  let officialTemplate: OfficialTemplateRowLocal | null = null

  // Feature flag por org (Fase 7 da feature de interativas) — kill switch de
  // rollout: false trata a campanha como se `interactive` fosse sempre null,
  // sem precisar mexer em nenhuma outra condição abaixo.
  const { data: orgFlagRow } = await supabase
    .from('organizations')
    .select('interactive_messages_enabled')
    .eq('id', campaign.org_id)
    .maybeSingle()
  const orgInteractiveEnabled = orgFlagRow?.interactive_messages_enabled === true

  const batchStartedAt = Date.now()

  // Para campanhas de sequência: buscar dados específicos do step
  // (body_text, media_url, media_type e a instância WA do step)
  // Bloco 6a (Fase 3): whatsapp_template_id/message_mode/template_bindings
  // também podem viver no STEP (campanha de sequência), não só na campanha
  // -- migration 531 adicionou as 3 colunas nos dois lugares.
  //
  // Interface NOMEADA em vez de inline (divergência do plano, achado ao vivo
  // rodando `deno check`, Sub-tarefa 5.6): a baseline já usava um cast
  // `stepRow as typeof sequenceStep` que era frágil (o shape inferido da
  // select string do supabase-js, com whatsapp_instances(*) virando array em
  // vez de objeto único sem tipos de schema gerados, nunca "overlapa" o
  // suficiente com o tipo declarado) -- mas o problema real vai além do erro
  // de overlap: um cast `valor as typeof X` DENTRO do próprio bloco que
  // atribui `X` faz o TypeScript resolver o tipo de `X` como `never` em todo
  // o resto da função (autorreferência circular via `typeof` no meio de uma
  // atribuição). Um tipo nomeado sem essa autorreferência resolve os dois
  // problemas de uma vez -- confirmado ao vivo: `deno check` zerou os 7
  // erros em cascata "does not exist on type never" que a baseline já tinha
  // pra sequenceStep, sem precisar tocar em nenhum call-site further abaixo.
  interface SequenceStepRow {
    body_text: string | null
    media_url: string | null
    media_type: string | null
    interactive: unknown
    whatsapp_template_id: string | null
    message_mode: string | null
    template_bindings: Record<string, unknown> | null
    // deno-lint-ignore no-explicit-any
    whatsapp_instances: any
  }
  let sequenceStep: SequenceStepRow | null = null
  if (step_id) {
    const { data: stepRow } = await supabase
      .from('campaign_steps')
      .select('body_text, media_url, media_type, interactive, whatsapp_template_id, message_mode, template_bindings, whatsapp_instances(*)')
      .eq('id', step_id)
      .eq('campaign_id', campaign_id)
      .single()
    if (!stepRow) {
      return new Response(JSON.stringify({ error: 'Step não encontrado' }), {
        status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
    sequenceStep = stepRow as unknown as SequenceStepRow
  }

  // Interativa da campanha/step (Fase 7) — null em qualquer um destes casos
  // faz o restante do código se comportar EXATAMENTE como antes desta feature
  // existir: flag da org desligada, tipo de campanha fora de marketing/sequence
  // (defesa em profundidade — o composer, Fase 10, já deveria ter impedido isto
  // na origem), ou o jsonb salvo não é uma interativa reconhecida. Calculado
  // AQUI (antes da seção de warm-up abaixo) porque o gate por chip do modo
  // single-instance/legado precisa dele já resolvido.
  // deno-lint-ignore no-explicit-any
  const campaignType = (campaign as any).campaign_type as string
  const rawInteractive = step_id ? sequenceStep?.interactive : (campaign as Record<string, unknown>).interactive
  const campaignInteractive: InteractiveMessage | null =
    orgInteractiveEnabled && campaignTypeAllowsInteractive(campaignType)
      ? parseStoredInteractive(rawInteractive)
      : null

  // Ultimate Code Review 5.2: este gate rodava só "para chamadas de usuário
  // (não para cron/auto-resume)" — mas é exatamente o caminho dos crons
  // (auto-resume-campaigns, advance-sequence) que continua despachando
  // mensagens de uma org suspensa/inadimplente no meio de uma campanha já
  // em andamento. check_subscription_active() é só por org_id (já resolvido
  // aqui, de `campaign.org_id`) — não depende de quem está chamando, então
  // não há razão pra pular esta checagem quando o caller é service_role.
  const subGuard = await requireActiveSubscription(supabase, campaign.org_id)
  if (subGuard) return subGuard

  // Verificar que a campanha pertence ao org do chamador (para chamadas via JWT de usuário)
  if (callerOrgId !== null && campaign.org_id !== callerOrgId) {
    return new Response(JSON.stringify({ error: 'Campanha não encontrada' }), {
      status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Bloco 6a (Fase 3): gate de disponibilidade do template Meta ANTES de
  // debitar a cota de disparo da campanha (chamada logo abaixo) -- antes
  // deste bloco a cota era descontada mesmo com template pendente/rejeitado,
  // e o envio caía num fallback de texto livre que falhava fora da janela
  // de 24h. message_mode/whatsapp_template_id/template_bindings podem vir
  // do STEP (sequência) quando a campanha em si não os tem -- por isso
  // dependem de sequenceStep já resolvido acima.
  const linkedTemplateId: string | null = campaign.whatsapp_template_id ?? sequenceStep?.whatsapp_template_id ?? null
  const resolvedMessageMode: MessageMode = resolveMessageMode(
    (campaign.message_mode ?? sequenceStep?.message_mode ?? null) as MessageMode | null,
    !!linkedTemplateId,
  )
  const templateBindingsForGate = (campaign.template_bindings ?? sequenceStep?.template_bindings ?? null) as TemplateBindings | null

  // Bug real achado ao vivo (2026-09-30, teste de sequência com template de
  // carrossel): esta resolução antes lia só `campaign.whatsapp_template_id`
  // (sempre null em campanha de sequência, já que o template mora em
  // `campaign_steps.whatsapp_template_id`) -- `officialTemplate` nunca
  // resolvia pra sequência nenhuma, mesmo com template aprovado, e a
  // campanha pausava incondicionalmente com `template_unavailable` (gate
  // logo abaixo). Usa `linkedTemplateId`, que já faz o fallback correto pro
  // template do STEP.
  if (linkedTemplateId) {
    const { data: templateRow } = await supabase
      .from('whatsapp_templates')
      .select('name, language, parameter_format, variable_map, instance_id, components, media_assets, whatsapp_instances(waba_id)')
      .eq('id', linkedTemplateId)
      .eq('status', 'approved')
      .eq('org_id', campaign.org_id)
      .maybeSingle()
    // whatsapp_instances(waba_id) infere como array sem tipos de schema
    // gerados, nunca objeto único -- cast via `unknown` pro tipo NOMEADO
    // (não `typeof officialTemplate`, ver comentário na declaração acima).
    officialTemplate = (templateRow as unknown as OfficialTemplateRowLocal) ?? null
  }

  if ((resolvedMessageMode === 'template' || resolvedMessageMode === 'combined') && linkedTemplateId && !officialTemplate) {
    // officialTemplate só é resolvido acima quando status='approved' -- se
    // chegou aqui com um template vinculado mas sem resolução, o motivo é
    // status pendente/rejeitado/pausado/desativado/rascunho (ou org
    // diferente, o que não deveria acontecer). Segunda leitura, sem o
    // filtro de status, só pra decidir a mensagem certa pro usuário.
    const { data: templateStatusRow } = await supabase
      .from('whatsapp_templates')
      .select('status')
      .eq('id', linkedTemplateId)
      .eq('org_id', campaign.org_id)
      .maybeSingle()
    const templateStatus = templateStatusRow?.status as string | undefined
    // 'pending' é o único status que se resolve sozinho (aprovação da Meta,
    // ver auto-resume-campaigns/template-status-update.ts) -- enum real
    // (src/shared/types/database.ts: WhatsAppTemplateStatus) não tem
    // 'in_appeal'; draft/rejected/paused/disabled (e qualquer status
    // inesperado) exigem ação humana, então caem todos em
    // 'template_unavailable'.
    const pauseReason: 'template_pending' | 'template_unavailable' = templateStatus === 'pending' ? 'template_pending' : 'template_unavailable'
    await supabase.from('campaigns').update({ status: 'pausada', pause_reason: pauseReason, next_batch_step_id: step_id ?? null }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id,
      eventType: pauseReason === 'template_pending' ? 'paused_template_pending' : 'paused_template_unavailable',
      severity: 'warning',
      metadata: { template_id: linkedTemplateId, template_status: templateStatus ?? null },
    })
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: pauseReason === 'template_pending'
        ? `Campanha "${campaign.name}" pausada — aguardando aprovação do template`
        : `Campanha "${campaign.name}" pausada — template indisponível`,
      body: pauseReason === 'template_pending'
        ? 'O template vinculado a esta campanha ainda está em análise pela Meta. Retoma sozinha assim que for aprovado.'
        : 'O template vinculado a esta campanha não está disponível (rejeitado, pausado, desativado ou nunca enviado pra aprovação). Corrija o template ou desvincule-o da campanha antes de usar "Retomar".',
      type: 'warning',
      link: `/campaigns/${campaign_id}`,
    })
    return new Response(JSON.stringify({ sent: 0, paused: true, pause_reason: pauseReason }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Bindings mal configurados são um problema de CONFIGURAÇÃO da campanha,
  // não de disponibilidade do template -- não pausa a campanha inteira
  // (diferente do gate acima). Calculado 1x aqui e aplicado a CADA
  // destinatário nos dois loops abaixo (multi e legado), mesmo padrão já
  // usado por metaOfficialBlockedLegacy/metaOfficialBlockedInst (Bloco E,
  // mais abaixo): marca 'falhou' + `continue`, sem tentar nenhum envio de
  // rede pra este destinatário.
  let templateBindingIssuesMsg: string | null = null
  if (templateBindingsForGate && officialTemplate) {
    const parsedForBindingsCheck = parseTemplateComponents(officialTemplate.components)
    const bindingIssues = validateBindings(parsedForBindingsCheck, templateBindingsForGate, campaign.org_id)
    if (bindingIssues.length > 0) {
      templateBindingIssuesMsg = bindingIssues.map(i => i.message).join('; ')
    }
  }

  // ── Cota mensal de CAMPANHAS de WhatsApp por plano (migration 279) ─────────
  // Conta 1 por campanha DISPARADA (não por mensagem). RPC é idempotente por
  // campanha (whatsapp_quota_counted_at) — chamadas de batch/retomada
  // subsequentes retornam already_counted=true sem reconter ou bloquear.
  // O limite nunca vem de parâmetro externo — a RPC lê organizations.plan.
  const { data: quotaData, error: quotaErr } = await supabase.rpc('try_count_whatsapp_campaign_dispatch', {
    p_campaign_id: campaign_id,
  })
  if (quotaErr) {
    console.error(`[send-whatsapp] quota RPC erro — abortando disparo: ${quotaErr.message}`)
    return new Response(JSON.stringify({ error: 'Erro ao verificar cota de campanhas' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const quota = quotaData as {
    ok: boolean; reason?: string; limit?: number; used?: number; extra?: number
    already_counted?: boolean; not_whatsapp?: boolean; notify_80?: boolean; notify_100?: boolean
  } | null

  if (quota && !quota.ok && quota.reason === 'quota_exceeded') {
    console.warn(`[send-whatsapp] cota de campanhas WhatsApp esgotada — org=${campaign.org_id} used=${quota.used}/${quota.limit}`)

    if (quota.notify_100) {
      const { error: notifErr } = await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: '🚫 Limite de campanhas de WhatsApp esgotado',
        body: `Você atingiu o limite de ${quota.limit} campanhas de WhatsApp deste ciclo. A campanha "${campaign.name}" não foi disparada. Faça upgrade de plano para disparar mais campanhas.`,
        type: 'warning',
        link: '/billing',
      })
      if (notifErr) console.warn('[send-whatsapp] notif cota 100% falhou:', notifErr.message)

      fetch(`${SUPABASE_URL}/functions/v1/send-transactional-email`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${SERVICE_KEY}`,
          'X-Internal-Token': INTERNAL_FUNCTION_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'whatsapp_campaign_quota_exhausted',
          org_id: campaign.org_id,
          monthly_limit: quota.limit,
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: unknown) => console.error('[send-whatsapp] email whatsapp_campaign_quota_exhausted erro:', e))
    }

    return new Response(JSON.stringify({
      error: 'whatsapp_campaign_quota_exceeded',
      limit: quota.limit,
      used: quota.used,
    }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  if (quota?.notify_80) {
    const remaining = (quota.limit ?? 0) - (quota.used ?? 0)
    const { error: notif80Err } = await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: '⚠️ Campanhas de WhatsApp em 80%',
      body: `Você disparou ${quota.used} de ${quota.limit} campanhas de WhatsApp permitidas neste ciclo. Restam ${remaining}.`,
      type: 'info',
      link: '/billing',
    })
    if (notif80Err) console.warn('[send-whatsapp] notif cota 80% falhou:', notif80Err.message)
  }

  // Busca nome de quem disparou para atribuição nas notificações de conclusão.
  const campaignRec = campaign as Record<string, unknown>
  const dispatcherId = (campaignRec.started_by ?? campaignRec.created_by) as string | null
  let dispatcherName = ''
  if (dispatcherId) {
    const { data: dp } = await supabase.from('profiles').select('name').eq('id', dispatcherId).single()
    if (dp?.name) dispatcherName = dp.name
  }

  // Para sequências disparadas pelo frontend (sem step_id), apenas mudar status para 'enviando'
  // e deixar o advance-sequence cron processar os steps via get_ready_sequence_steps().
  if ((campaign as Record<string, unknown>).campaign_type === 'sequence' && !step_id) {
    await supabase.from('campaigns').update({
      status: 'enviando',
      ...(callerUserId ? { started_by: callerUserId } : {}),
    }).eq('id', campaign_id)
    return new Response(JSON.stringify({ ok: true, message: 'Sequência iniciada' }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ── Detecção de modo multi-instância ──────────────────────────────────────────
  // Deve rodar ANTES do guard de instância — campanhas multi-instância
  // têm whatsapp_instance_id = null intencionalmente.
  const instanceConfigsQuery = supabase
    .from('campaign_instance_configs')
    .select('id, instance_id, split_pct, on_limit_action, status, next_batch_at')
    .eq('campaign_id', campaign_id)

  if (step_id) {
    instanceConfigsQuery.eq('step_id', step_id)
  } else {
    instanceConfigsQuery.is('step_id', null)
  }

  const { data: instanceConfigs } = await instanceConfigsQuery
  const isMultiInstanceMode = !!instanceConfigs && instanceConfigs.length > 0

  // Para steps de sequência, usa a instância do step (cada step pode ter sua própria instância)
  const instance = (sequenceStep?.whatsapp_instances ?? campaign.whatsapp_instances) as { id: string; instance_name: string; status: string; connected_at: string | null; interactive_consec_degradations: number | null; risk_profile: string | null; throttle_reason: string | null; provider: string | null; phone_number_id: string | null; display_phone_number: string | null; quality_rating: string | null; messaging_limit_tier: string | null; waba_id: string | null; billing_status: string | null } | null
  if (!isMultiInstanceMode && (!instance || instance.status !== 'connected')) {
    // Ultimate Code Review 5.6: try_count_whatsapp_campaign_dispatch (acima)
    // já debitou a cota mensal do ciclo antes deste check — sem isto, uma
    // campanha que nunca chega a enviar 1 mensagem (chip nunca ficou online)
    // perdia a vaga até o fim do ciclo, sem "restart_campaign" ajudar (exige
    // a campanha já ter rodado). A RPC só estorna se realmente nada foi
    // enviado ainda (sent_count=0, nenhum recipient saiu de 'pendente').
    //
    // SÓ estorna o que ESTA chamada cobrou (achado da revisão de 2026-10-02): a RPC decide
    // "nunca progrediu" por `sent_count` e pelos status de `campaign_recipients`, dados que
    // um membro consegue reescrever -- estornar também no `already_counted` deixava uma
    // campanha JÁ concluída e cobrada voltar a ser "grátis" (volta destinatários a
    // 'pendente', tira a instância, dispara, devolve a vaga, restaura, repete).
    if (quota?.ok && !quota.already_counted && !quota.not_whatsapp) {
      const { error: releaseErr } = await supabase.rpc('release_whatsapp_campaign_quota', { p_campaign_id: campaign_id })
      if (releaseErr) console.error('[send-whatsapp] falha ao estornar cota de campanha:', releaseErr.message)
    }
    return new Response(JSON.stringify({ error: 'Instância WhatsApp não está conectada' }), {
      status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Declared here so it's available throughout the handler (including daily-limit notification)
  const instanceName = instance?.instance_name ?? ''
  // WhatsApp API Oficial (Bloco B): mesmo papel de isMetaOfficialInst no modo
  // multi-instância — aqui calculada uma única vez pra função inteira, já
  // que o modo legado usa uma instância fixa (não por chip).
  const isMetaOfficialLegacy = instance?.provider === 'meta_official'
  // Fase 2, Bloco 3: aquecimento/saude/jitter (cadeia toda abaixo) e piso de
  // madrugada sao protecoes especificas de WhatsApp Web/Baileys -- nao se
  // aplicam a Cloud API. O teto de volume que substitui isso pra Meta e o
  // messaging_limit_tier (getTierDailyCap), aplicado mais abaixo.
  const skipWarmupForMeta = isMetaOfficialLegacy

  // Bloco E (Task 6): freio de qualidade RED + elegibilidade (kill-switch
  // administrativo/gate de plano) pro canal oficial. send-whatsapp NUNCA
  // chamou _shared/whatsapp-send-guard.ts (aquele guard é modelado em torno
  // de "1 envio avulso" de trigger/fluxo, este motor é modelado em torno de
  // campaign_id/campaign_recipients) — em vez de forçar os dois a
  // convergir (fora de escopo desta task), reusa só o helper de
  // elegibilidade aqui. Calculado 1x pro modo legado inteiro (instância/org
  // não mudam durante o handler, só o destinatário) e aplicado a CADA
  // destinatário do lote no loop de envio abaixo, mesmo padrão do bloqueio
  // de grupo que já existe logo abaixo (marca 'falhou' + `continue`).
  let metaOfficialBlockedLegacy: { errorKind: string; errorMsg: string } | null = null
  if (isMetaOfficialLegacy && instance) {
    if (instance.quality_rating === 'RED') {
      metaOfficialBlockedLegacy = { errorKind: 'meta_quality_red', errorMsg: ERROR_KIND_LABEL.meta_quality_red }
    } else {
      // Task C2 (2026-09-30) tinha um bloqueio duro aqui em
      // billing_status==='blocked' -- removido: esse campo é POLLED (cron
      // diário/on-demand), não em tempo real, e já foi confirmado AO VIVO
      // (migration 532, linhas 10-15) ficando preso em 'blocked' por quase
      // 24h depois do pagamento real já estar corrigido. Bloquear aqui
      // marcaria recipients reais como 'falhou' (pagamento bloqueado) com
      // base num dado que pode estar desatualizado, em vez de deixar a
      // PRÓPRIA chamada à Meta (mais abaixo) reportar o erro real e atual
      // via classifyMetaError. billing_status continua só informativo
      // (Connections, admin_waba_health).
      const eligibilityLegacy = await checkOfficialWhatsAppEligibility(supabase, campaign.org_id)
      if (!eligibilityLegacy.eligible) {
        metaOfficialBlockedLegacy = eligibilityLegacy.reason === 'org_blocked'
          ? { errorKind: 'meta_org_blocked', errorMsg: ERROR_KIND_LABEL.meta_org_blocked }
          : { errorKind: 'meta_plan_ineligible', errorMsg: ERROR_KIND_LABEL.meta_plan_ineligible }
      }
    }
  }

  // Mensagem interativa LIVRE pro canal Meta (ver comentário completo
  // equivalente no modo multi-instância, metaInteractiveResolvedInst) --
  // calculado 1x pra função inteira porque o modo legado usa instância/
  // template fixos (não por chip). Reusa a MESMA `campaignInteractive` já
  // resolvida acima pro canal Evolution.
  const templateBelongsToWabaForInteractiveGateLegacy = !!(officialTemplate?.whatsapp_instances?.waba_id && officialTemplate.whatsapp_instances.waba_id === instance?.waba_id)
  const effectiveModeForInteractiveGateLegacy: MessageMode = templateBelongsToWabaForInteractiveGateLegacy ? resolvedMessageMode : 'free'
  const metaInteractiveResolvedLegacy = isMetaOfficialLegacy
    ? resolveMetaInteractive(effectiveModeForInteractiveGateLegacy, campaignInteractive)
    : { interactive: null, issues: [] }
  const metaInteractiveIssuesMsgLegacy = metaInteractiveResolvedLegacy.issues.length > 0
    ? metaInteractiveResolvedLegacy.issues.map(i => i.message).join('; ')
    : null

  // ─── Ler configurações anti-ban da campanha ───────────────────────────────
  const requestedSpeed: SendSpeed = (campaign.send_speed ?? 'medio') as SendSpeed
  const randomInterval: boolean = campaign.random_interval ?? false
  const campaignDailyLimit: number | null = campaign.daily_limit ?? null
  const workStart: string | null = campaign.work_hours_start ?? null
  const workEnd: string | null = campaign.work_hours_end ?? null
  const endAt: string | null = campaign.end_at ?? null

  // ─── Day-reset: zera sent_today automaticamente quando o dia vira ─────────
  const rawSentToday: number = campaign.sent_today ?? 0
  const rawSentTodayDate: string | null = (campaign as Record<string, unknown>).sent_today_date as string | null ?? null
  const today = todayBRT()
  let sentToday = rawSentToday
  if (rawSentTodayDate !== today) {
    sentToday = 0
    await supabase.from('campaigns').update({
      sent_today: 0,
      sent_today_date: today,
    }).eq('id', campaign_id)
  }

  // ─── Aquecimento (warm-up) — proteção anti-ban pra número novo ─────────────
  // Número recém-conectado tem teto de mensagens/dia e velocidade limitada.
  // O cronograma sobe ao longo de ~2 semanas (ver _shared/warmup.ts).
  const warmup = getWarmupState(instance?.connected_at ?? null)
  // Fase 3.4 do plano Anti-ban v3 — Modo Livre desliga TAMBÉM o teto/
  // velocidade BASE do aquecimento, não só os freios das Fases 4-5. Achado
  // real em produção (2026-07-31): só o freio por saúde e a faixa de volume
  // estavam sendo pulados aqui; o clamp de velocidade e o teto diário do
  // warm-up abaixo continuavam ativos mesmo com risk_profile='livre',
  // travando o número em "Dia 1/10" pra sempre (connected_at não muda).
  const riskProfile: RiskProfile = instance && isRiskProfile(instance.risk_profile) ? instance.risk_profile : DEFAULT_RISK_PROFILE
  const unrestricted = instance != null && isUnrestricted(riskProfile)
  // Sinal agregado pra gates que são da CAMPANHA inteira, não de um chip só
  // (sentinela de engajamento, pausa de descanso multi-instância) — Fase 3.4
  // do plano Anti-ban v3 (achado real, 2026-07-31). Em modo multi-instância
  // `unrestricted` sozinho é sempre false (instance é null por design), então
  // só isenta esses gates quando TODOS os chips ativos da campanha são Livre
  // — misturar perfis continua protegido pelo chip não-Livre.
  let campaignFullyUnrestricted = unrestricted
  if (isMultiInstanceMode && instanceConfigs && instanceConfigs.length > 0) {
    const { data: configInstancesForUnrestrictedCheck } = await supabase
      .from('whatsapp_instances')
      .select('risk_profile')
      .in('id', instanceConfigs.map((c) => c.instance_id))
    campaignFullyUnrestricted = !!configInstancesForUnrestrictedCheck && configInstancesForUnrestrictedCheck.length > 0 &&
      configInstancesForUnrestrictedCheck.every((i) => i.risk_profile === 'livre')
  }
  // Velocidade efetiva: nunca mais rápida que o teto do warm-up — exceto em Modo Livre.
  let sendSpeed: SendSpeed = (unrestricted || skipWarmupForMeta) ? requestedSpeed : (clampSpeed(requestedSpeed, warmup.maxSpeed) as SendSpeed)
  let speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
  let volumeAdjustedMaxPerDay = (unrestricted || skipWarmupForMeta) ? Infinity : warmup.maxPerDay
  // Personalidade persistente do chip (Fase 6.3 do plano Anti-ban v3) —
  // descorrelaciona cadência, limiar de descanso e digitação entre chips.
  const personaLegacy = instance ? chipPersona(instance.id) : null
  let healthThrottleCapMultiplier = 1

  // ─── Sinais de saúde — Fases 4 e 5 do plano Anti-ban v3 ────────────────────
  // Uma chamada só de get_instance_health por envio (compartilhada pelas duas
  // fases — batchSize=1 já significa 1 RPC extra por mensagem, não duplicar).
  // 'livre' pula tudo (Fase 3.4): nem o teto vira faixa, nem o freio age.
  if (instance && !unrestricted && !skipWarmupForMeta) {
    const { data: healthRaw } = await supabase.rpc('get_instance_health', {
      p_instance_id: instance.id,
      p_org_id: campaign.org_id,
    })
    const health = healthRaw as {
      score?: number
      reply_rate_pct?: number | null
      days_since_last_send?: number | null
      active_days_7d?: number
    } | null

    // Fase 5: o teto do warm-up vira faixa (piso/teto) pela resposta real +
    // decaimento por inatividade — nunca aumenta acima do teto de hoje.
    if (health && Number.isFinite(warmup.maxPerDay)) {
      volumeAdjustedMaxPerDay = applyVolumeRange({
        ceiling: warmup.maxPerDay,
        replyRatePct: health.reply_rate_pct ?? null,
        daysSinceLastSend: health.days_since_last_send ?? null,
        activeDays7d: health.active_days_7d ?? 0,
      })
    }

    // Fase 4: freio automático pela nota de saúde — reduz, NUNCA pausa.
    // throttle_reason/until só existem pro painel (Fase 8) explicar — não
    // são lidos de volta aqui, o freio é recalculado a cada envio.
    const score = health?.score
    const throttle = typeof score === 'number' ? getHealthThrottle(riskProfile, score) : null
    if (throttle) {
      sendSpeed = stepDownSpeed(sendSpeed, throttle.speedStepDown) as SendSpeed
      speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
      healthThrottleCapMultiplier = throttle.capMultiplier
    }
    const newThrottleReason = throttle?.label ?? null
    if (instance.throttle_reason !== newThrottleReason) {
      await supabase.from('whatsapp_instances').update({
        throttle_reason: newThrottleReason,
        throttle_until: throttle ? new Date(Date.now() + 7 * 86_400_000).toISOString() : null,
      }).eq('id', instance.id)
      // Fase 7 do plano Anti-ban v3 — linha do tempo do chip.
      supabase.rpc('log_wa_instance_event', {
        p_org_id: campaign.org_id, p_instance_id: instance.id,
        p_event_type: newThrottleReason ? 'health_throttle_applied' : 'health_throttle_cleared',
        p_detail: { reason: newThrottleReason },
      }).then(() => {}, (e: unknown) => console.error('[antiban] log_wa_instance_event falhou:', e))
    }
  }

  // Jitter ±10%: aplicado sobre o teto JÁ ajustado pela Fase 5 (5.3 do plano
  // — "jitterDailyCap continua aplicado por cima do teto já ajustado, não
  // substituir"). O freio de saúde (Fase 4) continua multiplicando por cima
  // do valor jitterado, como já era antes da Fase 5 existir.
  let jitteredMaxPerDay = skipWarmupForMeta
    ? getTierDailyCap(instance?.messaging_limit_tier ?? null)
    : (Number.isFinite(volumeAdjustedMaxPerDay)
        ? jitterDailyCap(volumeAdjustedMaxPerDay, instance?.id ?? campaign_id, today)
        : volumeAdjustedMaxPerDay)
  if (!skipWarmupForMeta && Number.isFinite(jitteredMaxPerDay) && healthThrottleCapMultiplier !== 1) {
    jitteredMaxPerDay = Math.max(1, Math.floor(jitteredMaxPerDay * healthThrottleCapMultiplier))
  }

  // Gate de interativa POR CHIP (Fase 7), modo single-instance/legado. Em modo
  // multi-instância `instance` é null por design (achado #5 do plano) — este
  // gate avalia null → allowed:false, o que é inofensivo aqui porque o loop
  // multi-instância (mais abaixo) tem seu PRÓPRIO gate por config, recalculado
  // com o connected_at real de cada chip, e nunca lê esta constante.
  const chipInteractiveGateLegacy = campaignInteractive
    ? evaluateInteractiveGate(instance?.connected_at ?? null, new Date(), unrestricted)
    : null
  // Fase 6.1 do plano original: mesma correção do modo multi-instância acima —
  // inicializa do valor persistido (migration 338) em vez de sempre 0.
  let legacyConsecDegradations = instance?.interactive_consec_degradations ?? 0

  // ─── Check de warmup por instância (multi-campanha) ──────────────────────
  // Se warmup ativo, soma o sent_today de todas as outras campanhas ativas na
  // mesma instância hoje para evitar que múltiplas campanhas coletivamente
  // ultrapassem o limite diário de aquecimento do número.
  let instanceSentToday = sentToday
  // Soma o total da instância sempre que há teto finito — warmup OU teto de segurança
  // maduro (1000/dia). Assim o limite é por NÚMERO, não só por campanha: várias
  // campanhas no mesmo chip somam contra o teto (antes só somava durante o warmup).
  //
  // Nota (achado de revisão, Fase 2/Bloco 3): Number.isFinite(warmup.maxPerDay) era
  // sempre verdadeiro pra Evolution EXCETO quando unrestricted=true (Modo Livre),
  // onde warmup.maxPerDay continua finito mas jitteredMaxPerDay vira Infinity. O
  // resultado final aqui não muda porque este bloco e o instanceCapHit logo abaixo
  // já são precedidos/combinados com !unrestricted -- mas essa proteção vem desse
  // acoplamento acidental entre gates, não desta condição isolada. Se um novo
  // consumo de instanceSentToday/jitteredMaxPerDay for adicionado no futuro SEM
  // repetir !unrestricted, ele vai contar errado pra instâncias em Modo Livre. Não
  // há teste automatizado travando isso hoje (send-whatsapp/index.ts não tem suíte
  // de testes).
  if (instance && Number.isFinite(jitteredMaxPerDay)) {
    const { data: instanceTotal } = await supabase
      .rpc('get_instance_sent_today', {
        p_instance_id: instance.id,
        p_exclude_campaign: campaign_id,
        p_today: today,
      })
    if (typeof instanceTotal === 'number') {
      instanceSentToday = sentToday + instanceTotal
    }
  }

  // Limite diário efetivo: o MENOR entre o da campanha e o teto do warm-up/maduro.
  // Usa instanceSentToday (total da instância), não só desta campanha.
  // Mesma nuance do !unrestricted vs. Number.isFinite documentada no comentário
  // do bloco acima (Check de warmup por instância) — vale igual aqui.
  //
  // Achado LOW (2026-09-22, "chip Meta + Modo Livre"): `!unrestricted` aqui
  // também zera este gate pra um chip meta_official em risk_profile='livre'
  // -- mesmo com jitteredMaxPerDay corretamente vindo do tier da Meta
  // (skipWarmupForMeta), a PAUSA/notificação de "limite atingido" nunca
  // dispararia, deixando leads reservados presos sem processar. Corrigido
  // NA ORIGEM (migration 529_wa_unrestricted_meta_gate.sql): o trigger
  // enforce_wa_unrestricted_mode_gate agora rejeita incondicionalmente
  // risk_profile='livre' pra provider='meta_official', então `unrestricted`
  // e `isMetaOfficialLegacy`/`skipWarmupForMeta` nunca são true ao mesmo
  // tempo -- não precisou duplicar `|| skipWarmupForMeta` neste gate (e no
  // gate irmão do modo multi-instância, instCapHit, mais abaixo) porque a
  // combinação que causava o bug ficou estruturalmente impossível.
  const instanceCapHit = !unrestricted && Number.isFinite(jitteredMaxPerDay) && instanceSentToday >= jitteredMaxPerDay
  const campaignLimitHit = campaignDailyLimit !== null && sentToday >= campaignDailyLimit
  const dailyLimit: number | null = (() => {
    const campLimit = campaignDailyLimit ?? Infinity
    const eff = Math.min(campLimit, jitteredMaxPerDay)
    return Number.isFinite(eff) ? eff : null
  })()
  // Distingue: o limite que vai bater é o do warm-up? (pra notificação certa)
  // Em modo multi-instância `warmup` vem de getWarmupState(null) — sempre
  // "dia 1 de aquecimento" (achado #5 do plano) — então isso nunca é sobre
  // warm-up de verdade ali; o gate abaixo usa só campaignLimitHit nesse modo.
  const limitIsWarmup = !isMultiInstanceMode && !unrestricted && !skipWarmupForMeta && warmup.isWarmup &&
    jitteredMaxPerDay <= (campaignDailyLimit ?? Infinity)

  // Pausa cooperativa: se o admin pausou a campanha, interrompemos sem
  // mexer em status. As próximas re-invocações (manual ou self-recurse)
  // ficam bloqueadas até alguém retomar via UI/RPC.
  if (campaign.status === 'pausada') {
    return new Response(JSON.stringify({ sent: 0, paused: true, message: 'Campanha pausada' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  if (campaign.status === 'concluida' || campaign.status === 'erro') {
    return new Response(JSON.stringify({ sent: 0, message: `Campanha ${campaign.status}` }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Verificar encerramento automático por data/hora
  if (endAt && new Date() > new Date(endAt)) {
    const { data: finalCampaign } = await supabase
      .from('campaigns')
      .select('sent_count, failed_count, total_recipients')
      .eq('id', campaign_id)
      .single()
    await supabase.from('campaigns').update({
      status: 'concluida',
      completed_at: new Date().toISOString(),
    }).eq('id', campaign_id)
    await insertCompletionNotification(supabase, campaign, finalCampaign?.sent_count ?? 0, finalCampaign?.failed_count ?? 0, dispatcherName)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
    })
    return new Response(JSON.stringify({ sent: 0, message: 'Campaign expired (end_at reached)' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Verificar horário de funcionamento + piso de madrugada (Fase 6.1 do plano
  // Anti-ban v3). O piso só entra em jogo quando a janela configurada JÁ
  // permitiria enviar nesse horário (desligada, ou configurada cobrindo a
  // madrugada) — se a janela normal já bloqueia, comportamento idêntico a
  // antes. Só o perfil 'livre' ultrapassa o piso (Fase 3.4/3.5). Em modo
  // multi-instância `instance` é null (achado #5 do plano) — o piso vale pra
  // campanha inteira até a Fase 8/9 dar ao Modo Livre uma seleção real de
  // chip; hoje nenhum chip fica em 'livre' de fato (a UI ainda não existe
  // nesta fase), então isto não regride nada em produção.
  const withinConfiguredWindow = isWithinWorkHours(workStart, workEnd)
  const riskProfileForFloor: RiskProfile = isRiskProfile(instance?.risk_profile) ? instance.risk_profile : DEFAULT_RISK_PROFILE
  const blockedByMadrugadaFloor = !skipWarmupForMeta && withinConfiguredWindow && isMadrugadaFloorActive() && !isUnrestricted(riskProfileForFloor)
  if (!withinConfiguredWindow || blockedByMadrugadaFloor) {
    // Fora do horário — agenda next_batch_at para o início do próximo período comercial.
    // Sem isso, uma campanha disparada fora do horário ficaria presa em 'rascunho':
    // o cron next_batch só retoma status='enviando' com next_batch_at definido.
    const nextWorkAt = calcNextWorkStart(
      blockedByMadrugadaFloor ? '06:00' : (workStart ?? DEFAULT_WORK_START),
      campaign_id,
    )
    if (campaign.status !== 'enviando') {
      await supabase.from('campaigns').update({
        status: 'enviando',
        started_at: campaign.started_at ?? new Date().toISOString(),
        next_batch_at: nextWorkAt.toISOString(),
        ...(callerUserId ? { started_by: callerUserId } : {}),
      }).eq('id', campaign_id)
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
      })
    } else {
      await supabase.from('campaigns').update({
        next_batch_at: nextWorkAt.toISOString(),
      }).eq('id', campaign_id)
    }
    return new Response(JSON.stringify({ sent: 0, message: 'Outside working hours', next_batch_at: nextWorkAt.toISOString() }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Verificar limite diário (campanha OU warm-up — o que for menor)
  // Para warmup: checa instanceSentToday (todos as campanhas na mesma instância hoje)
  //
  // Em modo multi-instância, instanceCapHit/dailyLimit vêm de warmup=getWarmupState(null)
  // (achado #5 do plano) — o teto de warm-up de verdade já é aplicado POR CHIP
  // dentro do loop abaixo (instCapHit, recalculado com o connected_at real de
  // cada instância). O que faltava aqui era o teto CONFIGURADO NA CAMPANHA
  // (campaign.daily_limit, achado 1.2): sem isso, N chips maduros somavam N×
  // o limite diário que o usuário pediu pra essa campanha especificamente.
  const dailyLimitHit = isMultiInstanceMode
    ? campaignLimitHit
    : (instanceCapHit || campaignLimitHit || (dailyLimit !== null && sentToday >= dailyLimit))
  if (dailyLimitHit) {
    // Pausar até o reset diário de sent_today
    // next_batch_step_id preserva qual passo de sequência estava rodando —
    // sem isso, o passo fica preso em 'running' pra sempre e o watchdog
    // reabre a mesma pausa a cada ciclo, sem nunca conseguir retomar o certo.
    await supabase.from('campaigns').update({ status: 'pausada', pause_reason: 'daily_limit', next_batch_step_id: step_id ?? null }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
    })
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: limitIsWarmup
        ? `Campanha "${campaign.name}" pausada — limite de aquecimento atingido`
        : `Campanha "${campaign.name}" pausada — limite diário atingido`,
      body: limitIsWarmup
        ? `"${instanceName}" em aquecimento — dia ${warmup.dayNumber}/10, limite de ${warmup.maxPerDay} msgs/dia atingido. Retoma amanhã automaticamente ou use "Retomar".`
        // Em multi-instância, dailyLimit vem do warmup bugado (getWarmupState(null))
        // — o valor real que bateu foi campaignDailyLimit (só ele é checado nesse modo).
        : `Limite de ${isMultiInstanceMode ? campaignDailyLimit : dailyLimit} msgs/dia atingido. Retoma amanhã ou use "Retomar".`,
      type: 'info',
      link: `/campaigns/${campaign_id}`,
    })
    return new Response(JSON.stringify({
      sent: 0, message: 'Daily send limit reached', warmup: limitIsWarmup,
    }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Sentinela de engajamento (A5): se a campanha já enviou 30+ mensagens desde
  // a última vez que a janela foi armada e nenhuma teve resposta DENTRO dessa
  // janela, isso é um sinal forte de shadow-ban — pausa em vez de continuar
  // queimando o número. Respostas anteriores à janela atual não contam —
  // senão uma campanha que recebeu respostas antigas nunca mais dispararia
  // o sentinela mesmo ficando totalmente fria depois.
  //
  // Só conta recipients 'lead' (não 'wa_group'): grupo nunca recebe replied_at
  // (whatsapp-webhook casa respostas só por lead_id, e grupo tem lead_id NULL
  // por design — não pode virar lead/Kanban/IA). Se o sentinela usasse o
  // sent_count global da campanha (que inclui grupo), qualquer campanha com
  // 30+ envios a grupo seria pausada como falso shadow-ban, mesmo com leads
  // respondendo normalmente — por isso a contagem aqui é sempre uma query
  // direta em campaign_recipients filtrada por recipient_type='lead', nunca
  // o sent_count cacheado da campanha.
  // Sentinela anti-shadow-ban — janela deslizante sobre os SENTINEL_WINDOW
  // envios mais recentes a leads (recipient_type='lead' — grupo nunca recebe
  // replied_at por design, ver migration 271). Zero respostas dentro da
  // janela é o sinal de restrição silenciosa da Meta.
  //
  // Redesenho da Fase 2.4 (achado real do desenho anterior, por baseline
  // cumulativo desde sentinel_baseline_at): (1) estatisticamente instável —
  // a 30 envios/3% de taxa de resposta real, P(zero respostas) = 0.97^30 ≈
  // 40% de falso positivo; com janela de 100, 0.97^100 ≈ 5%. (2) era
  // one-shot: UMA resposta desarmava a sentinela pra sempre (replyCount
  // contava TODAS as respostas desde o baseline, nunca reset) — se a
  // campanha parasse de engajar depois dessa única resposta, nada mais
  // pausava. A janela deslizante resolve os dois: sem estado persistido
  // (sempre reavalia do zero a cada invocação, sempre re-armável) e com
  // amostra maior (mais estável estatisticamente).
  const SENTINEL_WINDOW = 100
  // Fase 3.4 do plano Anti-ban v3 — sentinela de engajamento desligada em
  // Modo Livre (achado real, 2026-07-31). `campaignFullyUnrestricted` já
  // trata o caso multi-instância (só isenta quando todos os chips são Livre).
  const { data: recentLeadSends } = campaignFullyUnrestricted
    ? { data: [] as { replied_at: string | null }[] }
    : await supabase
      .from('campaign_recipients')
      .select('replied_at')
      .eq('campaign_id', campaign_id)
      .eq('recipient_type', 'lead')
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(SENTINEL_WINDOW)

  if (!campaignFullyUnrestricted && (recentLeadSends?.length ?? 0) >= SENTINEL_WINDOW) {
    const repliesInWindow = (recentLeadSends ?? []).filter(r => r.replied_at).length
    if (repliesInWindow === 0) {
      await supabase.from('campaigns').update({ status: 'pausada', pause_reason: 'no_engagement', next_batch_step_id: step_id ?? null }).eq('id', campaign_id)
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_no_engagement', severity: 'warning',
        metadata: { sentinel_window: SENTINEL_WINDOW },
      })
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Campanha "${campaign.name}" pausada — nenhuma resposta nos últimos ${SENTINEL_WINDOW} envios`,
        body: `Taxa de resposta zero é um sinal forte de restrição silenciosa (shadow-ban) pelo WhatsApp/Meta. Revise a mensagem e a lista de leads antes de usar "Retomar".`,
        type: 'warning',
        link: `/campaigns/${campaign_id}`,
      })
      return new Response(JSON.stringify({ sent: 0, message: 'Paused — no engagement detected', paused: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
  }

  // Tamanho do lote: respeita velocidade e saldo diário restante
  const remainingToday = dailyLimit !== null ? dailyLimit - sentToday : Infinity
  const batchSize = Math.min(speedCfg.batchSize, remainingToday === Infinity ? speedCfg.batchSize : remainingToday)

  // Marcar como "enviando" + limpar next_batch_at/step_id (lote está sendo processado)
  if (campaign.status !== 'enviando') {
    await supabase.from('campaigns').update({
      status: 'enviando',
      started_at: campaign.started_at ?? new Date().toISOString(),
      next_batch_at: null,
      next_batch_step_id: null,
      ...(callerUserId ? { started_by: callerUserId } : {}),
    }).eq('id', campaign_id)
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
    })
  } else {
    // Já estava enviando: limpa next_batch_at/step para evitar re-trigger duplicado
    await supabase.from('campaigns').update({ next_batch_at: null, next_batch_step_id: null }).eq('id', campaign_id)
  }

  // Para steps de sequência: usa dados do step (body, media); variantes A/B não se aplicam a steps.
  // Para campanhas regulares: usa dados da campanha como antes.
  // deno-lint-ignore no-explicit-any
  const rawMediaUrl = step_id ? (sequenceStep?.media_url ?? null) : ((campaign as any).media_url as string | null ?? null)
  // deno-lint-ignore no-explicit-any
  const mediaType = step_id ? (sequenceStep?.media_type ?? null) : ((campaign as any).media_type as string | null ?? null)

  // SSRF guard, 1ª barreira (o carregador abaixo a reaplica a cada salto de redirecionamento): a Evolution busca URL FORA do
  // filtro de egress da VPS e sem validar host nem IP, então quem baixa a mídia é o nosso processo. A versão síncrona
  // (isPublicHttpUrl) não enxerga um domínio que aponta para a rede interna (ex.: 127.0.0.1.nip.io), então usa a que
  // RESOLVE o DNS (allowedMediaUrl: mesma regra do cadastro da API/MCP e dos motores de automação). Roda uma vez por
  // invocação (com batchSize 1 isso é, na prática, uma por destinatário; um "DNS sem resposta" fica lembrado por 30 s no
  // guard, então uma URL que não resolve não repete a espera). Mídia recusada é descartada e a campanha segue só com o texto; o log traz o motivo
  // e NUNCA a URL (pode carregar token em query/path).
  const media = await allowedMediaUrl(rawMediaUrl ?? '')
  if (media.blocked) {
    console.warn(`[send-whatsapp] mediaUrl descartada (${media.reason}) — campanha ${campaign_id}${step_id ? ` passo ${step_id}` : ''} segue só com o texto`)
    // Rastro persistido na linha do tempo da campanha (antes só havia o console.warn acima): sem isso o dono vê
    // "enviado" e nunca descobre que o anexo caiu. Os motores de automação gravam o equivalente em transactional_send_log.
    // Uma linha só por campanha/passo/motivo: com batchSize 1, uma por destinatário empurraria os eventos importantes
    // (pausas, circuit breaker) para fora da janela de 200 que a tela e a nota de saúde leem.
    await logCampaignEventOnce(supabase, {
      campaignId: campaign_id,
      orgId: campaign.org_id,
      stepId: step_id ?? undefined,
      eventType: 'media_dropped',
      severity: 'warning',
      message: describeMediaFailure(media.reason ?? 'blocked'),
      metadata: { reason: media.reason },
    })
  }
  const mediaUrl: string | null = media.url || null
  // A Evolution NÃO pode buscar a URL do tenant: ela segue redirecionamento a partir de uma rede fora do filtro de
  // egress (provado ao vivo, 2026-11-08). O conteúdo vai em base64, ou a URL do NOSSO Storage. Baixado uma vez por
  // invocação e só quando um ramo Evolution vai de fato mandar mídia (a Meta baixa o link por conta própria).
  let evoMediaPromise: Promise<LoadedMedia> | null = null
  const getEvoMedia = (): Promise<LoadedMedia> => {
    evoMediaPromise ??= (async () => {
      const carregada = await loadMediaForEvolution(mediaUrl ?? '', { kind: mediaType ?? undefined })
      if (carregada.blocked) {
        console.warn(`[send-whatsapp] mídia não entregue à Evolution (${carregada.reason}) — campanha ${campaign_id}${step_id ? ` passo ${step_id}` : ''} segue só com o texto`)
        await logCampaignEventOnce(supabase, {
          campaignId: campaign_id,
          orgId: campaign.org_id,
          stepId: step_id ?? undefined,
          eventType: 'media_dropped',
          severity: 'warning',
          message: describeMediaFailure(carregada.reason ?? 'blocked'),
          metadata: { reason: carregada.reason },
        })
      }
      return carregada
    })()
    return evoMediaPromise
  }
  // deno-lint-ignore no-explicit-any
  const bodyVariants = step_id ? null : ((campaign as any).body_variants as { body: string }[] | null)

  if (isMultiInstanceMode) {
    // Distribuir leads pendentes entre instâncias (idempotente — só toca pendentes sem instância atribuída).
    // Necessário na primeira chamada e após redistribuições.
    const { error: assignErr } = await supabase.rpc('assign_recipients_to_instances', {
      p_campaign_id: campaign_id,
      p_step_id: step_id ?? null,
    })
    if (assignErr) {
      console.error('[multi-instance] assign_recipients_to_instances falhou:', assignErr.message)
      // Não aborta — leads já atribuídos em chamadas anteriores continuam válidos.
      // Próxima invocação retentar a atribuição (função é idempotente).
    }

    let totalSentMulti = 0
    let totalDedupedMulti = 0
    let totalFailedMulti = 0
    // Fase 8.8 (ALTO): rastreia a velocidade REAL por chip usada neste lote —
    // o agendamento do próximo lote (abaixo, fora deste loop) usava o
    // `speedCfg` calculado no topo do handler com `getWarmupState(null)`, que
    // trata todo chip como dia 1 e força 'lento' (20min) SEMPRE em modo
    // multi-instância, ignorando a velocidade pedida e a saúde real de cada
    // chip (`speedCfgInst`, calculado dentro deste loop). Usa o MENOR baseMs
    // entre os chips processados — o mais rápido decide quando reagendar.
    let fastestSpeedBaseMsMulti = Infinity
    // Fase 8.9 (MÉDIO): `maybeScheduleRest` no modo multi não passava
    // `personaRestThreshold`, caindo sempre no sorteio genérico (20-30) em
    // vez do limiar fixo por chip (18-32) que o modo legado já usa — todo
    // chip de campanha multi convergia pra distribuição idêntica, o padrão
    // que a persona por chip existe justamente pra evitar. Guarda a persona
    // do último chip ativo processado neste lote pra usar no agendamento.
    let lastPersonaRestThresholdMulti: number | undefined
    // Bloco E (Task 6): cache da elegibilidade (kill-switch/plano) — é uma
    // propriedade da ORG, não do chip, então não muda entre configs desta
    // mesma invocação. Evita 1 RPC/query extra por instância meta_official
    // no lote quando há mais de uma. quality_rating já é lido de instData
    // (select * já traz a coluna, sem custo extra) e é checado por config
    // logo abaixo, pois PODE variar entre chips.
    let officialEligibilityCacheMulti: OfficialWhatsAppEligibility | null = null

    for (const config of instanceConfigs!) {
      if (config.status !== 'active') continue
      if (config.next_batch_at && new Date(config.next_batch_at) > new Date()) continue

      // Buscar dados desta instância específica
      const { data: instData } = await supabase
        .from('whatsapp_instances')
        .select('*')
        .eq('id', config.instance_id)
        .single()

      if (!instData) continue

      // WhatsApp API Oficial (Bloco B): calculada uma vez por chip — usada
      // abaixo pra bloquear grupo, desviar o envio pra sendViaMetaOfficial
      // em vez da Evolution, e escolher o classificador de erro certo no catch.
      const isMetaOfficialInst = instData.provider === 'meta_official'

      // Fase 2, Bloco 3: ver comentario equivalente no modo legado acima.
      const skipWarmupForMetaInst = isMetaOfficialInst

      // Bloco E (Task 6): mesmo freio de qualidade RED + elegibilidade do
      // modo legado acima (metaOfficialBlockedLegacy) — ver comentário
      // completo ali. Aqui recalculado por CONFIG (não 1x pra função
      // inteira) porque em modo multi-instância cada chip pode ter
      // quality_rating diferente; a parte de elegibilidade (kill-switch/
      // plano) é da org, então usa o cache declarado antes deste loop.
      let metaOfficialBlockedInst: { errorKind: string; errorMsg: string } | null = null
      if (isMetaOfficialInst) {
        if (instData.quality_rating === 'RED') {
          metaOfficialBlockedInst = { errorKind: 'meta_quality_red', errorMsg: ERROR_KIND_LABEL.meta_quality_red }
        } else {
          // Task C2 (2026-09-30) tinha um bloqueio duro aqui em
          // billing_status==='blocked' -- removido pelo mesmo motivo do modo
          // legado (metaOfficialBlockedLegacy acima): o campo é POLLED, já
          // confirmado ao vivo ficando stale por até 24h (migration 532),
          // e bloquear aqui marcaria recipients reais como falhos com base
          // em dado desatualizado em vez de deixar a chamada real à Meta
          // reportar o erro atual via classifyMetaError.
          if (officialEligibilityCacheMulti === null) {
            officialEligibilityCacheMulti = await checkOfficialWhatsAppEligibility(supabase, campaign.org_id)
          }
          if (!officialEligibilityCacheMulti.eligible) {
            metaOfficialBlockedInst = officialEligibilityCacheMulti.reason === 'org_blocked'
              ? { errorKind: 'meta_org_blocked', errorMsg: ERROR_KIND_LABEL.meta_org_blocked }
              : { errorKind: 'meta_plan_ineligible', errorMsg: ERROR_KIND_LABEL.meta_plan_ineligible }
          }
        }
      }

      // Mensagem interativa LIVRE pro canal Meta (fiação da Frente 1 desta
      // task -- a camada de baixo, dispatchMetaMessage/sendFree em
      // meta-dispatch.ts, já sabia montar o payload via
      // buildMetaInteractiveMessage, só nunca recebia o campo). Reusa a
      // MESMA `campaignInteractive` já resolvida acima (linha ~485) pro
      // canal Evolution -- mesmo dado, dois destinos. Calculado 1x por
      // CONFIG (chip), não por destinatário: effectiveMode pode variar
      // entre chips porque o template pode não pertencer à WABA de um chip
      // específico (mesma checagem de waba_id usada mais abaixo pra decidir
      // o modo efetivo de ENVIO -- resolveMetaInteractive em si não usa
      // waba_id, só o modo). Validado ANTES do loop de destinatários
      // (resolveMetaInteractive -> validateInteractiveForMeta) pelo mesmo
      // motivo de templateBindingIssuesMsg acima: se a interativa salva não
      // é válida pra Meta, TODO destinatário deste chip falharia do mesmo
      // jeito -- defesa em profundidade, já que o composer (frontend) já
      // deveria ter barrado isso na edição.
      const templateBelongsToWabaForInteractiveGateInst = !!(officialTemplate?.whatsapp_instances?.waba_id && officialTemplate.whatsapp_instances.waba_id === instData.waba_id)
      const effectiveModeForInteractiveGateInst: MessageMode = templateBelongsToWabaForInteractiveGateInst ? resolvedMessageMode : 'free'
      const metaInteractiveResolvedInst = isMetaOfficialInst
        ? resolveMetaInteractive(effectiveModeForInteractiveGateInst, campaignInteractive)
        : { interactive: null, issues: [] }
      const metaInteractiveIssuesMsgInst = metaInteractiveResolvedInst.issues.length > 0
        ? metaInteractiveResolvedInst.issues.map(i => i.message).join('; ')
        : null

      // Verificar warmup desta instância (mesmo contrato que modo legado)
      const warmupInst = getWarmupState(instData.connected_at)
      // Personalidade persistente do chip (Fase 6.3 do plano Anti-ban v3) —
      // descorrelaciona cadência, limiar de descanso e digitação entre chips.
      const personaInst = chipPersona(config.instance_id)
      lastPersonaRestThresholdMulti = personaInst.restThreshold
      // Fase 3.4 do plano Anti-ban v3 — mesma correção do modo legado: Modo
      // Livre desliga TAMBÉM o teto/velocidade BASE do aquecimento, não só os
      // freios das Fases 4-5 (achado real em produção, 2026-07-31).
      const riskProfileInst: RiskProfile = isRiskProfile(instData.risk_profile) ? instData.risk_profile : DEFAULT_RISK_PROFILE
      const unrestrictedInst = isUnrestricted(riskProfileInst)
      let volumeAdjustedInstMaxPerDay = (unrestrictedInst || skipWarmupForMetaInst) ? Infinity : warmupInst.maxPerDay
      let healthThrottleCapMultiplierInst = 1

      // Velocidade de anti-ban POR CHIP (Fase 1.3) — mesmo motivo do gate de
      // interativa acima: `speedCfg`/`sendSpeed` calculados fora do loop usam
      // getWarmupState(null) (achado #5 do plano — instance é sempre null em
      // modo multi), que trata TODO chip como dia 1 de aquecimento e força
      // 'lento' sempre. Recalculado aqui com o connected_at real desta
      // instância, igual já é feito para o teto diário (jitteredInstMaxPerDay).
      let sendSpeedInst: SendSpeed = (unrestrictedInst || skipWarmupForMetaInst) ? requestedSpeed : (clampSpeed(requestedSpeed, warmupInst.maxSpeed) as SendSpeed)
      let speedCfgInst = SPEED_CONFIG[sendSpeedInst] ?? SPEED_CONFIG.medio

      // Sinais de saúde — Fases 4 e 5 do plano Anti-ban v3, por chip. 'livre'
      // desliga ambas (Fase 3.4). Mesma lógica do modo legado acima.
      if (!unrestrictedInst && !skipWarmupForMetaInst) {
        const { data: healthRawInst } = await supabase.rpc('get_instance_health', {
          p_instance_id: config.instance_id,
          p_org_id: campaign.org_id,
        })
        const healthInst = healthRawInst as {
          score?: number
          reply_rate_pct?: number | null
          days_since_last_send?: number | null
          active_days_7d?: number
        } | null

        // Fase 5: teto vira faixa (piso/teto) pela resposta + decaimento por inatividade.
        if (healthInst && Number.isFinite(warmupInst.maxPerDay)) {
          volumeAdjustedInstMaxPerDay = applyVolumeRange({
            ceiling: warmupInst.maxPerDay,
            replyRatePct: healthInst.reply_rate_pct ?? null,
            daysSinceLastSend: healthInst.days_since_last_send ?? null,
            activeDays7d: healthInst.active_days_7d ?? 0,
          })
        }

        // Fase 4: freio automático pela nota de saúde — reduz, NUNCA pausa.
        const scoreInst = healthInst?.score
        const throttleInst = typeof scoreInst === 'number' ? getHealthThrottle(riskProfileInst, scoreInst) : null
        if (throttleInst) {
          sendSpeedInst = stepDownSpeed(sendSpeedInst, throttleInst.speedStepDown) as SendSpeed
          speedCfgInst = SPEED_CONFIG[sendSpeedInst] ?? SPEED_CONFIG.medio
          healthThrottleCapMultiplierInst = throttleInst.capMultiplier
        }
        const newThrottleReasonInst = throttleInst?.label ?? null
        if ((instData.throttle_reason ?? null) !== newThrottleReasonInst) {
          await supabase.from('whatsapp_instances').update({
            throttle_reason: newThrottleReasonInst,
            throttle_until: throttleInst ? new Date(Date.now() + 7 * 86_400_000).toISOString() : null,
          }).eq('id', config.instance_id)
          // Fase 7 do plano Anti-ban v3 — linha do tempo do chip.
          supabase.rpc('log_wa_instance_event', {
            p_org_id: campaign.org_id, p_instance_id: config.instance_id,
            p_event_type: newThrottleReasonInst ? 'health_throttle_applied' : 'health_throttle_cleared',
            p_detail: { reason: newThrottleReasonInst },
          }).then(() => {}, (e: unknown) => console.error('[antiban] log_wa_instance_event falhou:', e))
        }
      }
      // Fase 8.8: registra a velocidade real deste chip pra decidir o
      // reagendamento do lote depois do loop (ver comentário na declaração).
      fastestSpeedBaseMsMulti = Math.min(fastestSpeedBaseMsMulti, speedCfgInst.baseMs)

      // Jitter ±10%: sobre o teto JÁ ajustado pela Fase 5 (5.3 do plano), com
      // o freio de saúde (Fase 4) multiplicando por cima do valor jitterado.
      let jitteredInstMaxPerDay = skipWarmupForMetaInst
        ? getTierDailyCap(instData.messaging_limit_tier ?? null)
        : (Number.isFinite(volumeAdjustedInstMaxPerDay)
            ? jitterDailyCap(volumeAdjustedInstMaxPerDay, config.instance_id, today)
            : volumeAdjustedInstMaxPerDay)
      if (!skipWarmupForMetaInst && Number.isFinite(jitteredInstMaxPerDay) && healthThrottleCapMultiplierInst !== 1) {
        jitteredInstMaxPerDay = Math.max(1, Math.floor(jitteredInstMaxPerDay * healthThrottleCapMultiplierInst))
      }

      // Gate de interativa POR CHIP (Fase 7) — nunca usa o `warmup` calculado
      // fora do loop (getWarmupState(null) no modo multi-instância, achado #5
      // do plano); sempre re-avaliado aqui, por instância, lendo o
      // connected_at REAL desta instância específica.
      const chipInteractiveGate = campaignInteractive
        ? evaluateInteractiveGate(instData.connected_at, new Date(), unrestrictedInst)
        : null
      // Fase 6.1 do plano original: com batchSize=1 (todo tier), esta variável
      // zerada a cada invocação nunca ultrapassava 1 (o loop abaixo só roda 1x
      // por invocação) — o circuit-breaker de 3 degradações consecutivas era
      // estruturalmente inatingível. Inicializa do valor persistido
      // (whatsapp_instances.interactive_consec_degradations, migration 338)
      // em vez de sempre 0, e é regravado após cada tentativa (abaixo).
      let instConsecDegradations = (instData.interactive_consec_degradations as number | null) ?? 0

      // Verificar sent_today desta instância em outras campanhas
      const { data: instSentOthers } = await supabase.rpc('get_instance_sent_today', {
        p_instance_id: config.instance_id,
        p_exclude_campaign: campaign_id,
        p_today: today,
      })
      // Contar envios de HOJE desta campanha nesta instância específica (não campaign.sent_today global)
      // BRT midnight em UTC: today está no formato 'YYYY-MM-DD' em BRT (UTC-3)
      const brtMidnightUtc = new Date(`${today}T03:00:00.000Z`).toISOString()
      const instCountQuery = supabase
        .from('campaign_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .eq('whatsapp_instance_id', config.instance_id)
        .in('status', ['enviado', 'abriu', 'clicou'])
        .gte('sent_at', brtMidnightUtc)
      if (step_id) {
        instCountQuery.eq('step_id', step_id)
      } else {
        instCountQuery.is('step_id', null)
      }
      const { count: instSentThisCampaign } = await instCountQuery
      const instTotalToday = (instSentThisCampaign ?? 0) + (typeof instSentOthers === 'number' ? instSentOthers : 0)
      // Nota (mesma nuance documentada no modo legado acima, "Check de warmup
      // por instância"): Number.isFinite(warmupInst.maxPerDay) era sempre
      // verdadeiro pra Evolution EXCETO quando unrestrictedInst=true (Modo
      // Livre), onde warmupInst.maxPerDay continua finito mas
      // jitteredInstMaxPerDay vira Infinity. Trocado por
      // Number.isFinite(jitteredInstMaxPerDay) aqui pra refletir corretamente
      // o teto do tier da Meta (Fase 2, Bloco 3) — que também pode ser
      // Infinity quando TIER_UNLIMITED, mesmo com unrestrictedInst=false. O
      // resultado final não muda pra Evolution (mesmo acoplamento acidental
      // com !unrestrictedInst de antes) mas passa a valer de verdade pra
      // Meta. Se um novo consumo de instTotalToday/jitteredInstMaxPerDay for
      // adicionado no futuro SEM repetir !unrestrictedInst, ele conta errado
      // pra chips em Modo Livre — não há teste automatizado travando isso.
      //
      // Achado LOW (2026-09-22, "chip Meta + Modo Livre") + fix (migration
      // 529_wa_unrestricted_meta_gate.sql): ver comentário gêmeo em
      // instanceCapHit, no modo legado acima -- mesmo raciocínio aqui.
      // `!unrestrictedInst` sozinho é seguro porque o trigger de banco agora
      // impede estruturalmente `provider='meta_official' AND
      // risk_profile='livre'` coexistirem na mesma linha.
      const instCapHit = !unrestrictedInst && Number.isFinite(jitteredInstMaxPerDay) && instTotalToday >= jitteredInstMaxPerDay

      if (instCapHit) {
        // Achado 2026-09-04 (auditoria de campanhas multi-chip): quando o
        // chip que bateu o teto era o ÚLTIMO ativo restante, não sobra
        // nenhum destino com split_pct > 0 e a RPC não move nenhuma linha
        // (retorna 0) -- mas a notificação abaixo dizia "redistribuído com
        // sucesso" incondicionalmente, mentindo pro usuário exatamente no
        // caso em que os leads ficaram parados de verdade.
        let redistributedCount = 0
        if (config.on_limit_action === 'redistribute') {
          const { data: redistData, error: redistErr } = await supabase.rpc('redistribute_instance_recipients', {
            p_campaign_id: campaign_id,
            p_from_instance_id: config.instance_id,
            p_step_id: step_id ?? null,
          })
          if (redistErr) {
            console.error('[multi-instance] redistribute_instance_recipients falhou:', redistErr.message)
          } else {
            redistributedCount = typeof redistData === 'number' ? redistData : 0
          }
        }

        await supabase
          .from('campaign_instance_configs')
          .update({ status: 'paused_limit' })
          .eq('id', config.id)

        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Instância "${instData.instance_name}" atingiu o limite diário`,
          body: redistributedCount > 0
            ? `Os leads pendentes foram redistribuídos para outras conexões.`
            : `A instância pausou. As outras conexões continuam enviando.`,
          type: 'info',
          link: `/campaigns/${campaign_id}`,
        })

        continue
      }

      // Claim de recipients para esta instância específica
      const instDailyLimit = Number.isFinite(jitteredInstMaxPerDay) ? jitteredInstMaxPerDay : null
      const { data: claimedRowsMulti } = await supabase.rpc('claim_campaign_recipients', {
        p_campaign_id: campaign_id,
        p_batch_size: batchSize,
        p_step_id: step_id ?? null,
        p_instance_id: config.instance_id,
        p_daily_limit: instDailyLimit,
        p_today: today as unknown as string,
      })

      if (!claimedRowsMulti || claimedRowsMulti.length === 0) continue

      const claimedIdsMulti = (claimedRowsMulti as { id: string }[]).map(r => r.id)
      // Quantos desses slots reservados (instance_daily_quotas.reserved, só
      // incrementado quando instDailyLimit não é null) viram envio de fato —
      // usado pra devolver o que sobrar via release_campaign_quota, nos
      // pontos onde este chip termina sua parte do lote (achado 1.6 do plano:
      // reserved só crescia, nunca era devolvido, e travava a campanha em
      // stall silencioso pro resto do dia assim que a cota "enchia" de slots
      // reservados e nunca gastos).
      let sentCountThisConfig = 0
      const { data: recipientsMulti } = await supabase
        .from('campaign_recipients')
        .select('id, lead_id, recipient_type, group_jid, group_name, retry_count, sent_at, attempted_at, leads(name, phone, email, city, category, unsubscribed_whatsapp, status, whatsapp_valid, whatsapp_validated_at)')
        .in('id', claimedIdsMulti)

      if (!recipientsMulti || recipientsMulti.length === 0) {
        await supabase.rpc('release_campaign_quota', {
          p_instance_id: config.instance_id, p_today: today, p_slots: claimedIdsMulti.length,
        })
        continue
      }

      // Pré-check de conexão desta instância antes de enviar
      const instName = instData.instance_name as string
      // WhatsApp API Oficial (Bloco B): pré-check é 100% específico da
      // Evolution — uma instância meta_official nunca existe nesse servidor,
      // então a chamada abaixo sempre desperdiçaria até 8s de timeout à toa
      // (o `if (stateRes.ok)` já protege contra abortar por engano, mas o
      // custo da chamada em si não faz sentido pra Meta). Ver comentário
      // equivalente no modo legado (isMetaOfficialLegacy), achado no mesmo
      // teste funcional ao vivo da Task 6.
      if (!isMetaOfficialInst) {
      try {
        const ctrl = new AbortController()
        const tid = setTimeout(() => ctrl.abort(), 8000)
        const stateRes = await fetch(`${EVO_URL}/instance/connectionState/${encodeURIComponent(instName)}`, {
          headers: { 'apikey': EVO_KEY },
          signal: ctrl.signal,
        })
        clearTimeout(tid)
        if (stateRes.ok) {
          const stateJson = await stateRes.json().catch(() => null)
          const state = stateJson?.instance?.state ?? stateJson?.state ?? null
          if (state && state !== 'open') {
            await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', config.instance_id)
            await supabase.from('campaign_instance_configs').update({ status: 'paused_error' }).eq('id', config.id)
            await supabase.from('notifications').insert({
              org_id: campaign.org_id,
              title: `WhatsApp "${instName}" não está conectado — chip ignorado neste lote`,
              body: `A instância "${instName}" está com sessão "${state}". Reconecte em "Conexões".`,
              type: 'error',
              link: `/campaigns/${campaign_id}`,
            })
            // Fase 9 da auditoria: este `continue` pula ANTES do loop de
            // recipients — o release pós-loop (mais abaixo, linha ~1417) nunca
            // roda pra este caminho, então os slots reservados via
            // claim_campaign_recipients ficavam presos até virarem stall.
            await supabase.rpc('release_campaign_quota', {
              p_instance_id: config.instance_id, p_today: today, p_slots: claimedIdsMulti.length,
            })
            continue
          }
        }
      } catch {
        // Pré-check falhou (timeout/rede) — segue, o catch do envio pega se precisar
      }
      }

      // ── Deduplicação cross-campanha ──────────────────────────────────────────
      // Recipients de grupo (recipient_type='wa_group') têm lead_id NULL — a
      // deduplicação por lead é um conceito de contato individual e não se
      // aplica a grupos, que ficam de fora do filtro e nunca são marcados 'pulado'.
      const claimedWithLeads = (claimedRowsMulti as { id: string; lead_id: string | null }[])
      const dedupeLeadIds = claimedWithLeads
        .map(r => r.lead_id)
        .filter((id): id is string => id !== null)
      let filteredRecipientsMulti = recipientsMulti

      // Fase 3.4 do plano Anti-ban v3 — cooldown de 1 contato/lead/dia entre
      // chips desligado em Modo Livre (achado real, 2026-07-31).
      if (dedupeLeadIds.length > 0 && !unrestrictedInst) {
        // Cooldown global: um lead contatado hoje por QUALQUER chip da empresa é
        // pulado — reduz o volume total de contatos "novos" por dia por lead,
        // sinal que pesa no anti-spam do WhatsApp. Exceção: follow-up de
        // sequência (step_id presente) mantém o filtro por instância, pois a
        // sequência já escolheu deliberadamente qual chip usar em cada etapa.
        const dedupQueryMulti = supabase
          .from('lead_instance_contacted')
          .select('lead_id')
          .eq('contact_date', today)
          .in('lead_id', dedupeLeadIds)
        if (step_id) {
          dedupQueryMulti.eq('instance_id', config.instance_id)
        }
        const { data: alreadyContacted } = await dedupQueryMulti

        const contactedSet = new Set(
          (alreadyContacted ?? []).map(r => r.lead_id as string)
        )

        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeads
            .filter(r => r.lead_id !== null && contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            // Adiamento, não descarte — volta pra 'pendente' com retry_after
            // pra meia-noite BRT (quando o cooldown expira), reenfileirando
            // pro dia seguinte em vez de perder o lead da campanha pra sempre.
            await supabase.from('campaign_recipients')
              .update({
                status: 'pendente',
                claimed_at: null,
                retry_after: tomorrowBrtMidnightUtc(today),
                error_msg: step_id
                  ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha) — reagendado pra amanhã.'
                  : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban) — reagendado pra amanhã.',
                error_kind: 'deduped_today',
              })
              .in('id', skipIds)
            totalDedupedMulti += skipIds.length
          }

          const keepIds = new Set(
            claimedWithLeads.filter(r => r.lead_id === null || !contactedSet.has(r.lead_id)).map(r => r.id)
          )
          filteredRecipientsMulti = (recipientsMulti ?? []).filter(r => keepIds.has(r.id))
        }
      }

      if (filteredRecipientsMulti.length === 0) {
        // Todos os slots reservados foram pulados por dedup — nada foi enviado,
        // devolve a cota inteira (ver comentário em sentCountThisConfig, acima).
        await supabase.rpc('release_campaign_quota', {
          p_instance_id: config.instance_id, p_today: today, p_slots: claimedIdsMulti.length,
        })
        continue
      }
      // ── Fim da deduplicação ──────────────────────────────────────────────────

      // Loop de envio para esta instância (mesmo código do modo legado, com instData)
      // Fase 1.1 do plano Anti-ban v3: com batchSize=1 (todo tier), esta
      // variável zerada a cada invocação nunca ultrapassava 1 — o
      // circuit-breaker de CIRCUIT_BREAKER_THRESHOLD falhas consecutivas era
      // estruturalmente inatingível (mesma classe de bug corrigida pela
      // migration 338 para interactive_consec_degradations). Inicializa do
      // valor persistido (whatsapp_instances.consec_send_failures, migration
      // 346) em vez de sempre 0, e é regravado após cada tentativa (abaixo).
      let instConsecFailures = (instData.consec_send_failures as number | null) ?? 0
      let instMsgsSinceLastCheck = 0
      const sentLeadIdsMulti: string[] = []
      for (let i = 0; i < filteredRecipientsMulti.length; i++) {
        const recipient = filteredRecipientsMulti[i]
        // Bloco E (Task 6): qualidade RED ou elegibilidade negativa deste
        // chip/org — calculado 1x por config acima (metaOfficialBlockedInst),
        // aplicado a TODO destinatário deste chip (grupo ou individual),
        // mesmo padrão de marcar 'falhou' + `continue` do bloqueio de grupo
        // logo abaixo.
        if (metaOfficialBlockedInst) {
          await supabase.from('campaign_recipients').update({
            status: 'falhou',
            error_msg: metaOfficialBlockedInst.errorMsg,
            error_kind: metaOfficialBlockedInst.errorKind,
          }).eq('id', recipient.id)
          totalFailedMulti++
          continue
        }
        // Bloco 6a (Fase 3): template_bindings mal configurado é um erro de
        // CONFIGURAÇÃO da campanha (não de disponibilidade do template) --
        // calculado 1x acima (templateBindingIssuesMsg), aplicado a TODO
        // destinatário deste chip, mesmo padrão de marcar 'falhou' +
        // `continue` do bloqueio de qualidade/elegibilidade logo acima.
        if (templateBindingIssuesMsg) {
          await supabase.from('campaign_recipients').update({
            status: 'falhou',
            error_msg: templateBindingIssuesMsg,
            error_kind: 'template_invalid',
          }).eq('id', recipient.id)
          totalFailedMulti++
          continue
        }
        // Mensagem interativa LIVRE inválida pra Meta -- calculada 1x por
        // chip acima (metaInteractiveIssuesMsgInst), mesmo padrão de marcar
        // 'falhou' + `continue` do bloqueio de bindings logo acima. Reusa
        // 'unsupported_by_provider' (não existe error_kind dedicado pra
        // "config de interativa inválida" -- mesma categoria já usada pro
        // bloqueio de grupo no canal Meta, logo abaixo: um problema
        // PERMANENTE de configuração, não uma falha transitória de envio).
        if (metaInteractiveIssuesMsgInst) {
          await supabase.from('campaign_recipients').update({
            status: 'falhou',
            error_msg: metaInteractiveIssuesMsgInst,
            error_kind: 'unsupported_by_provider',
          }).eq('id', recipient.id)
          totalFailedMulti++
          continue
        }
        // Grupo de WhatsApp (recipient_type='wa_group'): destinatário sem lead_id,
        // identificado por group_jid (formato "...@g.us"). Nunca deve tocar leads/
        // Kanban/qualificação por IA — grupo é só para campanhas de marketing.
        const isGroupMulti = recipient.recipient_type === 'wa_group'
        const lead = recipient.leads as {
          name: string; phone: string | null; email?: string | null
          city?: string | null; category?: string | null
          unsubscribed_whatsapp?: boolean; status?: string
          whatsapp_valid?: boolean | null; whatsapp_validated_at?: string | null
        } | null

        let phone: string
        // BSUID (Task 24): destinatário por identificador oculto -- só preenchido
        // para instância Meta, sem telefone válido e com BSUID_SUPPORT ligado.
        let bsuidRecipientMulti: BsuidRecipient | null = null
        if (isGroupMulti) {
          // WhatsApp API Oficial (Bloco B): grupos nunca existiram na
          // plataforma da Meta — bloqueia ANTES de checar o JID, mesmo
          // padrão de trigger-processor/flow-processor (actionSendWhatsApp).
          if (isMetaOfficialInst) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'API oficial do WhatsApp (Meta) não suporta envio para grupos.',
              error_kind: 'unsupported_by_provider',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          // Grupos não passam pelas guardas de contato individual (opt-out,
          // lead descartado, whatsapp_valid, normalização de dígitos+DDI) —
          // são conceitos de lead que não existem para um JID de grupo.
          if (!recipient.group_jid) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Grupo sem JID registrado.',
              error_kind: 'missing_phone',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          phone = recipient.group_jid as string
        } else {
          if (!lead) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Lead foi removido do sistema antes do envio.',
              error_kind: 'lead_deleted',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          if (lead.status === 'descartado') {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Lead descartado — não receberá envios.',
              error_kind: 'lead_discarded',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          // pode_contatar() é a fonte única pra opt-out + pausa de contato (Fase 7.2) —
          // nunca reimplementar a regra aqui, senão volta a divergir como o filtro
          // de export que já mordeu este projeto uma vez.
          const { data: podeContatarMulti } = await supabase.rpc('pode_contatar', { p_lead_id: recipient.lead_id, p_canal: 'whatsapp' })
          if (podeContatarMulti === false) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Lead descadastrado ou com envio pausado — pediu pra parar via WhatsApp.',
              error_kind: 'recipient_blocked',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          // BSUID (Task 24 do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md):
          // só instância Meta, só com BSUID_SUPPORT ligado e só quando o lead NÃO tem
          // telefone válido -- aí o destinatário vai por identificador oculto em vez
          // de falhar com missing_phone/invalid_phone. Telefone válido ou interruptor
          // desligado: `null` com ZERO consultas, e as 3 guardas abaixo ficam como sempre.
          if (isMetaOfficialInst) {
            bsuidRecipientMulti = await resolveBsuidFallback(supabase, campaign.org_id, recipient.lead_id as string, lead, instData.waba_id)
          }
          if (!lead.phone && !bsuidRecipientMulti) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Lead não tem telefone cadastrado.',
              error_kind: 'missing_phone',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          const thirtyDaysAgoMulti = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
          if (!bsuidRecipientMulti &&
              lead.whatsapp_valid === false &&
              lead.whatsapp_validated_at &&
              lead.whatsapp_validated_at > thirtyDaysAgoMulti) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: 'Número não encontrado no WhatsApp (verificado recentemente).',
              error_kind: 'invalid_number',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          // Destinatário por BSUID: sem telefone nesta mensagem (`phone` fica '' e NÃO é
          // usado no ramo Meta, que manda `recipientBsuid` em vez de `to`).
          const normalizedPhoneMulti = bsuidRecipientMulti ? '' : normalizeBrazilianPhone(lead.phone as string)
          if (normalizedPhoneMulti === null) {
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: `Telefone inválido após normalização: "${lead.phone}".`,
              error_kind: 'invalid_phone',
            }).eq('id', recipient.id)
            totalFailedMulti++
            continue
          }
          phone = normalizedPhoneMulti
        }

        // Idempotência: se sent_at já está preenchido, a mensagem foi entregue mas o
        // update de status falhou na invocação anterior. Marca como enviado sem reenviar.
        const recipientRecord = recipient as Record<string, unknown>
        if (recipientRecord.sent_at) {
          await supabase.from('campaign_recipients').update({
            status: 'enviado',
          }).eq('id', recipient.id)
          if (!isGroupMulti) sentLeadIdsMulti.push(recipient.lead_id as string)
          totalSentMulti++
          sentCountThisConfig++
          instConsecFailures = 0
          continue
        }

        // Gravar attempted_at antes de chamar a API — reduz janela de duplicação em crash/timeout.
        //
        // Nota (Fase 1.1 da feature de interativas): attempted_at continua sendo
        // write-only aqui — não virou gate de leitura. Motivo: o risco que motivou essa
        // tarefa (fallback de interativa duplicando mensagem após timeout) já é fechado
        // só pela classificação `send_timeout` em _shared/send-errors.ts, que tira o
        // timeout do próprio AbortSignal de TRANSIENT_ERRORS — ele para de ser
        // reenviado automaticamente e nunca aciona o fallback texto (Fase 7). O gap
        // que resta (processo morto ENTRE este write e o catch, sem nem lançar
        // exceção — não coberto pelo AbortSignal) é uma janela mais estreita ainda,
        // que só se resolve mexendo em claim_campaign_recipients (SQL) pra checar
        // attempted_at no reset de claim parado — mudança de escopo maior, adiada
        // deliberadamente pra não arriscar o caminho de envio em produção sem mais
        // tempo de teste dedicado.
        await supabase.from('campaign_recipients').update({
          attempted_at: new Date().toISOString(),
        }).eq('id', recipient.id)

        try {
          const now = new Date()
          // deno-lint-ignore no-explicit-any
          const winnerVariantIdx = (campaign as Record<string, unknown>).ab_winner_variant as number | null
          let variantIdx: number | null = null
          let rawBody = step_id ? (sequenceStep?.body_text ?? '') : (campaign.body_text ?? '')
          if (bodyVariants && bodyVariants.length > 0) {
            variantIdx = winnerVariantIdx !== null
              ? winnerVariantIdx
              : Math.floor(Math.random() * bodyVariants.length)
            rawBody = bodyVariants[variantIdx].body
          }
          rawBody = resolveSpintax(rawBody)
          // Interpolação + truncamento extraídos pra _shared/message-vars.ts (Fase 5 da
          // feature de interativas) — mesma lógica, agora compartilhada com o loop
          // single-instance/legacy abaixo em vez de duplicada byte a byte.
          const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupMulti ? null : lead, isGroupMulti, now), isGroupMulti, (campaign as Record<string, unknown>).send_optout_footer !== false)

          // "@all" — mentionsEveryOne é campo nativo da Evolution API (DTO Metadata,
          // base de sendText/sendMedia) que marca/notifica todos os participantes
          // do grupo, equivalente ao @all do app oficial. Só faz sentido pra grupo.
          const shouldMentionAllMulti = isGroupMulti && (campaign as Record<string, unknown>).mention_all_groups === true

          // Decisão de tentar interativa (Fase 7) — ANTES do if/else de envio,
          // pra manter o caminho `campaignInteractive === null` idêntico ao de
          // antes desta feature (a chamada de quota nem executa: o `&&` de
          // curto-circuito abaixo nunca chega no RPC quando não há interativa).
          // Mídia da CAMPANHA sempre ganha da interativa (decisão do plano).
          let interactiveKindSent: string | null = null
          let interactiveDegradedFlag = false
          let interactiveDegradedReasonFlag: string | null = null
          // Fase 2 do plano Anti-ban v3: id da mensagem retornado pela Evolution,
          // pra correlacionar com o recibo de entrega/leitura via MESSAGES_UPDATE
          // (whatsapp-webhook.ts). null quando a extração falha — degrada
          // silenciosamente (o envio em si nunca é afetado por isso).
          let waMessageIdMulti: string | null = null
          // Bloco 6a (Fase 3): variante de fato usada neste envio
          // (campaign_recipients.message_variant, migration 531) -- só
          // preenchida no caminho Meta; fica null no caminho Evolution.
          let messageVariantMulti: 'template' | 'free' | null = null
          let attemptInteractiveMulti = false
          if (campaignInteractive && !mediaUrl && !isGroupMulti && chipInteractiveGate?.allowed &&
              instConsecDegradations < INTERACTIVE_DEGRADE_CIRCUIT_THRESHOLD) {
            // Fase 3.4 do plano Anti-ban v3 — teto diário de interativas (200/chip)
            // também é desligado em Modo Livre (achado real, 2026-07-31).
            if (unrestrictedInst) {
              attemptInteractiveMulti = true
            } else {
              const { data: quotaOkMulti } = await supabase.rpc('check_interactive_quota', {
                p_instance_id: config.instance_id, p_today: today, p_cap: INTERACTIVE_DAILY_CAP_DEFAULT,
              })
              attemptInteractiveMulti = quotaOkMulti === true
            }
          }

          // Mídia para a Evolution: conteúdo (ou URL do nosso Storage) já validado; sem isso o envio segue só com o texto.
          const evoMediaMulti = (!isMetaOfficialInst && mediaUrl && mediaType) ? await getEvoMedia() : null
          if (isMetaOfficialInst) {
            // WhatsApp API Oficial (Bloco B): um único caminho cobre texto E
            // mídia — dispatchMetaMessage já aceita os dois (ver
            // _shared/whatsapp/meta-dispatch.ts). Este branch vem ANTES de
            // mediaUrl/attemptInteractiveMulti de propósito: instância Meta
            // nunca usa o gate/quota/circuit-breaker de interativa do bloco
            // Evolution logo acima (attemptInteractiveMulti) -- esses
            // conceitos são 100% Evolution (aquecimento de chip, teto diário
            // por chip). Mensagem interativa LIVRE da Meta é resolvida à
            // parte (metaInteractiveResolvedInst, calculada 1x por chip
            // acima e já validada antes do loop de destinatários) e passada
            // pra dispatchMetaMessage logo abaixo -- ver
            // meta-interactive-resolve.ts pro porquê de nunca vazar em modo
            // 'template'.
            //
            // Bloco 6a (Fase 3): dispatchMetaMessage substitui o hardcode
            // anterior (só {type:'body', parameters}) -- agora monta
            // header/footer/botões de verdade via buildTemplateSendComponents
            // quando o modo inclui 'template', e cai pro texto livre (com
            // checagem de janela de 24h, e fallback template->free->template
            // em caso de corrida no modo 'combined') quando não. Ver
            // _shared/whatsapp/meta-dispatch.ts pro contrato completo -- o
            // erro sintético 131047 fora da janela é preservado no mesmo
            // shape de sempre, então classifyMetaError (catch abaixo)
            // continua classificando sem nenhuma mudança na lógica de retry.
            //
            // Checagem de WABA (achado HIGH da revisão, Sub-tarefa 5.3): todo
            // template pertence a uma WABA inteira, não a um número
            // específico -- comparar por waba_id (não mais por instance_id)
            // é o que corrige o bug real de rejeitar um template só porque
            // o chip que está enviando não é o MESMO número que o criou,
            // mesmo pertencendo à mesma WABA. Em modo multi-instância o chip
            // que envia varia por config; se a WABA não bater, cai pro modo
            // 'free' (mesmo fallback gracioso de antes desta task -- nunca
            // envia o template pela WABA errada).
            const templateBelongsToWabaMulti = !!(officialTemplate?.whatsapp_instances?.waba_id && officialTemplate.whatsapp_instances.waba_id === instData.waba_id)
            const effectiveTemplateMulti: OfficialTemplateRow | undefined = templateBelongsToWabaMulti ? officialTemplate! : undefined
            const effectiveModeMulti: MessageMode = effectiveTemplateMulti ? resolvedMessageMode : 'free'

            // Guard explícito em vez de `lead!`: grupos sempre dão `continue`
            // antes de chegar aqui e há um `if (!lead) continue` bem antes
            // neste mesmo bloco, mas essa garantia depende da ORDEM do
            // código, não de um tipo -- um refactor futuro que reordene os
            // blocos quebraria isso silenciosamente com `lead!`. Falha alto
            // e visível aqui em vez disso (mesma classe de bug documentada
            // no CLAUDE.md: lógica assumida por distância).
            if (!lead) throw new Error('[send-whatsapp] lead ausente ao montar envio Meta -- nao deveria acontecer (grupo bloqueado antes)')

            // Interpolação por-destinatário ({nome}/{email}/etc nos botões,
            // título, rodapé) -- a VALIDAÇÃO (metaInteractiveResolvedInst)
            // já rodou 1x por chip, sobre o template CRU, mesmo contrato que
            // a Evolution usa (interactive-interpolate.ts, Fase 7). `lead`
            // já está garantido não-nulo acima; grupo nunca chega aqui.
            const interactiveForMetaMulti = metaInteractiveResolvedInst.interactive
              ? interpolateInteractive(metaInteractiveResolvedInst.interactive, lead, false, now)
              : null

            // accessTokenForMedia é buscado separadamente do token que
            // sendViaMetaOfficial (dentro de dispatchMetaMessage) já busca
            // pra si mesma -- só é de fato usado quando o header do template
            // tem mídia (resolveSendTimeMedia). 2a chamada de RPC é aceitável
            // (RPC barata, não é rede externa) -- ver nota no meta-dispatch.ts.
            const { data: accessTokenForMediaMulti } = await supabase.rpc('get_meta_token', { p_instance_id: config.instance_id })
            const dispatchResultMulti = await dispatchMetaMessage({
              supabase,
              mode: effectiveModeMulti,
              instanceId: config.instance_id,
              phoneNumberId: instData.phone_number_id ?? '',
              // Telefone (de sempre) OU BSUID -- nunca os dois (provider.ts: `to` vence).
              to: bsuidRecipientMulti ? undefined : phone,
              recipientBsuid: bsuidRecipientMulti?.recipientBsuid,
              ownPhoneNumber: instData.display_phone_number,
              lead,
              leadId: recipient.lead_id ?? undefined,
              officialTemplate: effectiveTemplateMulti,
              templateBindings: templateBindingsForGate,
              freeText: body,
              freeMediaUrl: mediaUrl || undefined,
              freeMediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
              interactive: interactiveForMetaMulti ?? undefined,
            }, (accessTokenForMediaMulti as string | null) ?? '')

            if (!dispatchResultMulti.result.ok) {
              throw Object.assign(new Error(dispatchResultMulti.result.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: dispatchResultMulti.result.status })
            }
            waMessageIdMulti = dispatchResultMulti.result.waMessageId ?? null
            messageVariantMulti = dispatchResultMulti.variant
            // WhatsApp API Oficial (Bloco A): grava o outbound aqui porque a
            // Meta nunca ecoa de volta a mensagem enviada (diferente da
            // Evolution). Grupos nunca chegam aqui (bloqueados antes, Bloco
            // B) -- recipient.lead_id sempre existe neste ponto. Bloco 6a:
            // recordOutbound grava o texto REAL enviado (renderedText, com
            // variáveis de template resolvidas), nunca o body_text genérico
            // da campanha -- corrige o achado real do plano macro ("histórico
            // da IA errado" pra envio via template).
            if (!isGroupMulti) {
              await recordOutbound({
                supabase, orgId: campaign.org_id, instanceId: config.instance_id,
                leadId: recipient.lead_id as string,
                // Por BSUID: sem telefone e com contact_bsuid (Task 20); senão, como sempre.
                phone: bsuidRecipientMulti ? null : phone,
                bsuid: bsuidRecipientMulti?.identityBsuid,
                renderedText: dispatchResultMulti.renderedText, waMessageId: waMessageIdMulti,
                // Bloco 7 (Fase 3) previa este campo pro dia em que este call
                // site montasse uma InteractiveMessage de verdade -- agora
                // monta (interactiveForMetaMulti, calculado acima): grava o
                // objeto REAL enviado, igual já acontecia pro canal Evolution.
                variant: dispatchResultMulti.variant, interactive: interactiveForMetaMulti,
              })
            }
          } else if (mediaUrl && mediaType && evoMediaMulti?.payload) {
            const fileName = safeMediaFileName(mediaUrl)
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? (evoMediaMulti.mimetype || 'application/octet-stream')
            const buildPayload = (n: string): Record<string, unknown> => {
              const p: Record<string, unknown> = {
                number: n, mediatype: mediaType, media: evoMediaMulti.payload,
                delay: composingDelayMs(body, personaInst.typingMsPerChar),
              }
              if (mediaType === 'document') {
                p.fileName = fileName
                p.mimetype = mimetype
                if (body.trim()) p.caption = truncateCaption(body)
              } else {
                p.caption = truncateCaption(body)
                // Sem isso a Evolution assume o tipo padrão do `mediatype` para base64 (um PNG poderia ir como JPEG).
                if (evoMediaMulti.mimetype) p.mimetype = evoMediaMulti.mimetype
              }
              if (shouldMentionAllMulti) p.mentionsEveryOne = true
              return p
            }
            const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify(buildPayload(n)),
              signal: AbortSignal.timeout(25_000),
            }))
            if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
            phone = fallback.number
            waMessageIdMulti = extractWaMessageId(await fallback.res.json().catch(() => null))
          } else if (attemptInteractiveMulti) {
            const interpolatedMulti = interpolateInteractive(campaignInteractive!, isGroupMulti ? null : lead, isGroupMulti, now)
            const deliverResultMulti = await deliverInteractive(
              { baseUrl: EVO_URL, apiKey: EVO_KEY }, instName, phone, interpolatedMulti, body, composingDelayMs(body, personaInst.typingMsPerChar),
            )
            if (!deliverResultMulti.ok) throw Object.assign(new Error(deliverResultMulti.rawError ?? 'Falha desconhecida no envio interativo'), { status: deliverResultMulti.status })
            waMessageIdMulti = extractWaMessageId(deliverResultMulti.data ?? null)

            // A recusa do guard de mídia é problema do conteúdo, não do chip: não gasta o teto diário de interativas dele.
            if (!deliverResultMulti.mediaGuardBlocked) {
              supabase.rpc('consume_interactive_quota', { p_instance_id: config.instance_id, p_today: today })
                .then(() => {}, (e: unknown) => console.error('[interactive] consume_interactive_quota falhou:', e))
            }

            interactiveKindSent = campaignInteractive!.kind
            interactiveDegradedFlag = deliverResultMulti.degraded
            interactiveDegradedReasonFlag = deliverResultMulti.degradedReason ?? null
            // Degradação causada pelo guard de mídia (imageUrl recusada) não é falha do chip: não conta nem zera o breaker.
            instConsecDegradations = deliverResultMulti.mediaGuardBlocked
              ? instConsecDegradations
              : (deliverResultMulti.degraded ? instConsecDegradations + 1 : 0)
            if (instConsecDegradations === INTERACTIVE_DEGRADE_CIRCUIT_THRESHOLD) {
              console.warn(`[interactive] circuit breaker aberto — instance=${config.instance_id} campaign=${campaign_id} (${instConsecDegradations} degradações consecutivas, parando de tentar interativa neste lote)`)
            }
            // Fase 6.1: persiste pra sobreviver à próxima invocação (batchSize=1
            // faz cada mensagem rodar numa invocação nova) — sem isso o
            // circuit-breaker acima nunca dispara de verdade.
            const { error: degradPersistErr } = await supabase
              .from('whatsapp_instances')
              .update({ interactive_consec_degradations: instConsecDegradations })
              .eq('id', config.instance_id)
            if (degradPersistErr) console.error('[interactive] falha ao persistir interactive_consec_degradations:', degradPersistErr.message)
          } else {
            // BUG REAL confirmado em produção (2026-07-27): a Evolution retorna
            // sucesso pro envio de botões/lista/etc. num JID de grupo, mas o
            // WhatsApp nunca renderiza — nada chega pros participantes,
            // silenciosamente. Testado lado a lado: texto puro chega no grupo,
            // interativa não. Por isso `!isGroupMulti` no gate acima — grupo
            // NUNCA tenta a interativa real, sempre manda o equivalente em
            // texto (mesma função usada na degradação por erro 4xx).
            const textToSendMulti = (campaignInteractive && isGroupMulti)
              ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
              : body
            const linkPreviewMulti = await linkPreviewAllowed(textToSendMulti)
            const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify({
                number: n, text: textToSendMulti,
                delay: composingDelayMs(body, personaInst.typingMsPerChar), linkPreview: linkPreviewMulti,
                ...(shouldMentionAllMulti ? { mentionsEveryOne: true } : {}),
              }),
              signal: AbortSignal.timeout(20_000),
            }))
            if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
            phone = fallback.number
            waMessageIdMulti = extractWaMessageId(await fallback.res.json().catch(() => null))
            if (campaignInteractive && isGroupMulti) {
              interactiveKindSent = campaignInteractive.kind
              interactiveDegradedFlag = true
              interactiveDegradedReasonFlag = 'Grupo de WhatsApp: mensagens interativas não são renderizadas em grupos pelo WhatsApp — enviado como texto.'
            }
          }

          await supabase.from('campaign_recipients').update({
            status: 'enviado',
            sent_at: new Date().toISOString(),
            variant_index: variantIdx,
            interactive_kind: interactiveKindSent,
            interactive_degraded: interactiveDegradedFlag,
            interactive_degraded_reason: interactiveDegradedReasonFlag,
            wa_message_id: waMessageIdMulti,
            message_variant: messageVariantMulti,
          }).eq('id', recipient.id)

          // Grupo nunca deve tocar leads/Kanban/qualificação por IA — só contato
          // individual passa por status de lead, dedup cross-campanha e triggers.
          if (!isGroupMulti) {
          supabase.from('leads').update({ status: 'em_contato' })
            .eq('id', recipient.lead_id).eq('status', 'novo').then().catch(() => {})

          // Registrar deduplicação imediatamente após cada envio bem-sucedido —
          // reduz a janela de race condition cross-campanha (antes era ao final do batch inteiro).
          await supabase.from('lead_instance_contacted').upsert(
            [{ lead_id: recipient.lead_id, instance_id: config.instance_id, contact_date: today }],
            { onConflict: 'lead_id,instance_id,contact_date', ignoreDuplicates: true }
          )
          }

          // Disparar fluxos com trigger_campaign_sent (fire-and-forget) — só para lead
          if (INTERNAL_FUNCTION_TOKEN && !step_id && !isGroupMulti) {
            fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_FUNCTION_TOKEN },
              body: JSON.stringify({
                event: 'campaign_sent',
                lead_id: recipient.lead_id,
                org_id: campaign.org_id,
                campaign_id: campaign_id,
              }),
              signal: AbortSignal.timeout(10_000),
            }).catch(() => {})
          }

          if (!isGroupMulti) sentLeadIdsMulti.push(recipient.lead_id as string)
          totalSentMulti++
          sentCountThisConfig++
          if (instConsecFailures !== 0) {
            instConsecFailures = 0
            const { error: failuresResetErr } = await supabase
              .from('whatsapp_instances')
              .update({ consec_send_failures: 0 })
              .eq('id', config.instance_id)
            if (failuresResetErr) console.error('[send-whatsapp] falha ao resetar consec_send_failures:', failuresResetErr.message)
          }
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err)
          const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
          // WhatsApp API Oficial (Bloco B): erro da Meta vem em JSON
          // estruturado ({"error":{"code":...}}) — formato completamente
          // diferente dos padrões textuais que classifyWhatsAppError espera
          // pro Baileys/Evolution (ver _shared/whatsapp/meta-errors.ts).
          let classified: ClassifiedError
          if (isMetaOfficialInst) {
            const metaKind = classifyMetaError(rawMsg)
            classified = { kind: metaKind, message: ERROR_KIND_LABEL[metaKind] ?? 'Erro inesperado na API oficial da Meta.' }
          } else {
            classified = classifyWhatsAppError(rawMsg, errStatus)
          }
          // Achado real (2026-07-27): erro 'unknown' nunca tinha o texto cru
          // logado em lugar nenhum — só a mensagem genérica ia pro banco. Foi
          // exatamente isso que escondeu o bug de path sem instância no envio
          // interativo até um teste real em produção. Loga só 'unknown' pra
          // não poluir com os kinds já esperados/classificados.
          if (classified.kind === 'unknown') {
            await logError(supabase, { functionName: 'send-whatsapp', error: err, orgId: campaign.org_id })
            console.error(`[send-whatsapp] erro não classificado (recipient=${recipient.id}, campaign=${campaign_id}):`, rawMsg)
          }
          const currentRetryCount = (recipient as Record<string, unknown>).retry_count as number ?? 0
          if (isRetryEligible(classified.kind, currentRetryCount)) {
            // Erro transitório com tentativas restantes: volta para fila de reenvio com backoff exponencial
            await supabase.from('campaign_recipients').update({
              status: 'pendente',
              claimed_at: null,
              retry_count: currentRetryCount + 1,
              retry_after: calcRetryAfter(currentRetryCount),
              error_msg: `Tentativa ${currentRetryCount + 1}/3: ${classified.message}`,
              error_kind: classified.kind,
            }).eq('id', recipient.id)
          } else {
            // Erro permanente ou esgotou tentativas: marca definitivamente como falhou
            await supabase.from('campaign_recipients').update({
              status: 'falhou',
              error_msg: classified.message,
              error_kind: classified.kind,
              retry_count: currentRetryCount + 1,
            }).eq('id', recipient.id)
            totalFailedMulti++
          }

          if (classified.kind === 'instance_disconnected' || classified.kind === 'instance_unauthorized') {
            await supabase.from('whatsapp_instances').update({ status: 'disconnected' }).eq('id', instData.id)
            await supabase.from('campaign_instance_configs').update({ status: 'paused_error' }).eq('id', config.id)
            await supabase.from('notifications').insert({
              org_id: campaign.org_id,
              title: `WhatsApp "${instName}" desconectado — chip pausado`,
              body: `A instância "${instName}" foi pausada na campanha "${campaign.name}". Reconecte em "Conexões".`,
              type: 'error',
              link: `/campaigns/${campaign_id}`,
            })
            break
          }
          if (classified.kind === 'rate_limited') {
            const autoResumeAt = new Date(Date.now() + 30 * 60_000).toISOString()
            await supabase.from('campaign_instance_configs')
              .update({ status: 'paused_limit', next_batch_at: autoResumeAt })
              .eq('id', config.id)
            break
          }
          if (classified.kind === 'billing_not_configured') {
            // Bloco 9 (Fase 3): 131042 da Meta = WABA sem cartão configurado no
            // WhatsApp Manager -- não é culpa do destinatário, então o recipient
            // volta pra pendente (não falhou) e a campanha inteira pausa, porque
            // TODO próximo envio dessa instância vai falhar do mesmo jeito.
            // Não marca campaign_instance_configs como paused_error de propósito:
            // isso deixaria o config "active" e evitaria que a lógica agregada
            // de fim de lote (linhas ~2178-2241) sobrescreva pause_reason
            // pra 'error'/'daily_limit' quando checar activeConfigCount.
            await supabase.from('campaign_recipients').update({
              status: 'pendente', claimed_at: null, error_msg: null, error_kind: null,
            }).eq('id', recipient.id)
            await supabase.from('campaigns')
              .update({ status: 'pausada', pause_reason: 'meta_billing', next_batch_step_id: step_id ?? null })
              .eq('id', campaign_id)
            await logCampaignEvent(supabase, {
              campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_meta_billing', severity: 'error',
            })
            await supabase.from('notifications').insert({
              org_id: campaign.org_id,
              title: `Pagamento pendente na Meta — campanha "${campaign.name}" pausada`,
              body: `A WABA da instância "${instName}" não tem forma de pagamento configurada. Configure em business.facebook.com/wa/manage/home/ e retome a campanha.`,
              type: 'error',
              link: `/campaigns/${campaign_id}`,
            })
            break
          }
          instConsecFailures++
          // Fase 1.1: persiste pra sobreviver à próxima invocação (batchSize=1
          // faz cada mensagem rodar numa invocação nova) — sem isso o
          // circuit-breaker abaixo nunca dispara de verdade.
          const { error: failuresPersistErr } = await supabase
            .from('whatsapp_instances')
            .update({ consec_send_failures: instConsecFailures })
            .eq('id', config.instance_id)
          if (failuresPersistErr) console.error('[send-whatsapp] falha ao persistir consec_send_failures:', failuresPersistErr.message)
          // Fase 3.4 do plano Anti-ban v3 — circuit breaker desligado em Modo
          // Livre (achado real, 2026-07-31). O contador continua sendo
          // persistido acima (métrica visível no painel de saúde), só a
          // pausa automática é que não age.
          if (instConsecFailures >= CIRCUIT_BREAKER_THRESHOLD && !unrestrictedInst) {
            await supabase.from('campaign_instance_configs').update({ status: 'paused_error' }).eq('id', config.id)
            await supabase.from('notifications').insert({
              org_id: campaign.org_id,
              title: `Instância "${instName}" pausada — ${instConsecFailures} falhas seguidas`,
              body: `Detectamos ${instConsecFailures} envios falhos consecutivos pelo chip "${instName}". Verifique o WhatsApp em Conexões.`,
              type: 'warning',
              link: `/campaigns/${campaign_id}`,
            })
            break
          }
        }

        // ── Pausa cooperativa: verifica status a cada N mensagens ──────────
        instMsgsSinceLastCheck++
        if (instMsgsSinceLastCheck >= PAUSE_CHECK_INTERVAL) {
          instMsgsSinceLastCheck = 0
          const { data: freshStatusMulti } = await supabase
            .from('campaigns')
            .select('status')
            .eq('id', campaign_id)
            .single()
          if (freshStatusMulti?.status === 'pausada') {
            break
          }
        }

        if (i < filteredRecipientsMulti.length - 1) {
          await antibanDelay(Math.round(speedCfgInst.baseMs * personaInst.cadenceMultiplier), randomInterval)
        }
      }

      // Devolve os slots reservados que não viraram envio (falha, break por
      // pausa cooperativa, etc.) — ver comentário em sentCountThisConfig, acima.
      await supabase.rpc('release_campaign_quota', {
        p_instance_id: config.instance_id, p_today: today, p_slots: claimedIdsMulti.length - sentCountThisConfig,
      })
    }

    // Atualizar sent_today da campanha (necessário para painel de progresso e relatórios diários)
    if (totalSentMulti > 0) {
      await supabase.rpc('atomic_increment_sent_today', {
        p_campaign_id: campaign_id,
        p_delta: totalSentMulti,
        p_date: today,
      })
    }

    // Verificar se todas as instâncias ativas pausaram
    const activeConfigQuery = supabase
      .from('campaign_instance_configs')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .eq('status', 'active')
    if (step_id) {
      activeConfigQuery.eq('step_id', step_id)
    } else {
      activeConfigQuery.is('step_id', null)
    }
    const { count: activeConfigCount } = await activeConfigQuery

    if ((activeConfigCount ?? 0) === 0) {
      // Distinguir pausa por erro de conexão vs limite diário (BUG-306)
      const errorCountQuery = supabase
        .from('campaign_instance_configs')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .eq('status', 'paused_error')
      if (step_id) {
        errorCountQuery.eq('step_id', step_id)
      } else {
        errorCountQuery.is('step_id', null)
      }
      const { count: pausedErrorCount } = await errorCountQuery
      const hasPausedError = (pausedErrorCount ?? 0) > 0

      // Quando todos os chips pausaram por rate_limit (não por erro de conexão),
      // propagar o next_batch_at mínimo dos chips para a campanha.
      // Isso garante que o auto-resume a retome em ~30 min em vez de esperar
      // até o cron diário de meia-noite.
      let campaignNextBatchAt: string | null = null
      if (!hasPausedError) {
        const chipNextQuery = supabase
          .from('campaign_instance_configs')
          .select('next_batch_at')
          .eq('campaign_id', campaign_id)
          .eq('status', 'paused_limit')
          .not('next_batch_at', 'is', null)
        if (step_id) chipNextQuery.eq('step_id', step_id)
        else chipNextQuery.is('step_id', null)
        const { data: chipConfigs } = await chipNextQuery
        campaignNextBatchAt = (chipConfigs ?? []).reduce((min: string | null, c: { next_batch_at: string | null }) => {
          if (!c.next_batch_at) return min
          return min === null || c.next_batch_at < min ? c.next_batch_at : min
        }, null as string | null)
      }

      await supabase.from('campaigns').update({
        status: 'pausada',
        pause_reason: hasPausedError ? 'error' : 'daily_limit',
        // Sem isso o passo de sequência (quando houver) fica preso em
        // 'running' pra sempre — mesmo motivo do gate de daily_limit acima.
        next_batch_step_id: step_id ?? null,
        ...(campaignNextBatchAt ? { next_batch_at: campaignNextBatchAt } : {}),
      }).eq('id', campaign_id)

      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: hasPausedError
          ? `Campanha "${campaign.name}" pausada — erro de conexão WhatsApp`
          : `Campanha "${campaign.name}" pausada — todas as conexões atingiram o limite diário`,
        body: hasPausedError
          ? `Uma ou mais conexões WhatsApp estão com erro. Verifique em "Conexões" e reconecte.`
          : `Retoma automaticamente amanhã às 00:05.`,
        type: hasPausedError ? 'error' : 'info',
        link: `/campaigns/${campaign_id}`,
      })

      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id,
        eventType: hasPausedError ? 'paused_error' : 'paused_daily_limit',
        severity: hasPausedError ? 'error' : 'warning',
        metadata: { aggregate_pause: true, all_instances_inactive: true },
      })
    }

    // Verificar conclusão e agendar próximo lote para o modo multi-instância
    let multiPending: number | null = null
    if (step_id) {
      const { count } = await supabase
        .from('campaign_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .eq('step_id', step_id)
        .in('status', ['pendente', 'processando'])
      multiPending = count
    } else {
      const { count } = await supabase
        .from('campaign_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .in('status', ['pendente', 'processando'])
      multiPending = count
    }

    if (!multiPending || multiPending === 0) {
      // Conclusão atômica: apenas a invocação que muda status →concluida dispara notificação.
      // Aceita 'pausada' além de 'enviando': quando o último lote envia todos os leads E
      // todos os chips atingem o limite ao mesmo tempo, o código acima já marcou 'pausada'
      // antes desta verificação. Sem .in(), a campanha nunca seria marcada 'concluida'.
      const { data: conclusionClaimed } = await supabase
        .from('campaigns')
        .update({
          status: 'concluida',
          completed_at: new Date().toISOString(),
        })
        .eq('id', campaign_id)
        .in('status', ['enviando', 'pausada'])
        .select('sent_count, failed_count')
        .maybeSingle()
      if (conclusionClaimed) {
        await insertCompletionNotification(
          supabase,
          campaign,
          conclusionClaimed.sent_count ?? totalSentMulti,
          conclusionClaimed.failed_count ?? 0,
          dispatcherName,
        )
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
        })
      }
    } else if ((activeConfigCount ?? 0) > 0) {
      // Ainda há instâncias ativas e leads pendentes — agendar próximo lote
      // Fase 3.4 do plano Anti-ban v3 (achado real, 2026-07-31): a pausa de
      // descanso é um contador ÚNICO por campanha (campaigns.sends_since_rest),
      // não por chip — `campaignFullyUnrestricted` (calculado no topo do
      // handler) só isenta quando TODOS os chips ativos desta campanha estão
      // em Livre; misturar perfis continua usando o contador compartilhado,
      // protegendo o(s) chip(s) não-Livre.
      const { data: restCampaignMulti } = await supabase
        .from('campaigns')
        .select('sends_since_rest, rest_threshold')
        .eq('id', campaign_id)
        .single()
      const tookRestMulti = (restCampaignMulti && !campaignFullyUnrestricted)
        ? await maybeScheduleRest(supabase, campaign_id, step_id ?? null, restCampaignMulti.sends_since_rest ?? 0, restCampaignMulti.rest_threshold ?? null, lastPersonaRestThresholdMulti)
        : false
      if (tookRestMulti) {
        console.log('[send-whatsapp/multi] pausa de descanso agendada')
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'rest_pause_scheduled',
        })
      } else if ((Number.isFinite(fastestSpeedBaseMsMulti) ? fastestSpeedBaseMsMulti : speedCfg.baseMs) > LONG_DELAY_THRESHOLD_MS) {
        const scheduleBaseMs = Number.isFinite(fastestSpeedBaseMsMulti) ? fastestSpeedBaseMsMulti : speedCfg.baseMs
        const nextAt = calcNextBatchAt(scheduleBaseMs, randomInterval)
        await supabase.from('campaigns').update({
          next_batch_at: nextAt.toISOString(),
          next_batch_step_id: step_id ?? null,
        }).eq('id', campaign_id)
        console.log(`[send-whatsapp/multi] next_batch_at agendado para ${nextAt.toISOString()}`)
      } else {
        await antibanDelay(Number.isFinite(fastestSpeedBaseMsMulti) ? fastestSpeedBaseMsMulti : speedCfg.baseMs, randomInterval)
        try {
          await scheduleNextBatch(campaign_id, step_id)
        } catch (e) {
          await logError(supabase, { functionName: 'send-whatsapp', error: e, orgId: campaign.org_id })
          const fallbackAt = new Date(Date.now() + 2 * 60_000).toISOString()
          await supabase.from('campaigns').update({ next_batch_at: fallbackAt, next_batch_step_id: step_id ?? null }).eq('id', campaign_id)
          console.error('[send-whatsapp/multi] scheduleNextBatch falhou — fallback next_batch_at em 2 min')
        }
      }
    }

    // Fase 6.8 da auditoria: o modo multi-instância nunca chegava no
    // logBatchSent do fluxo legado (abaixo) — zero eventos batch_sent
    // justamente no modo de maior risco. Emite aqui, com os totais próprios.
    await logBatchSent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, sent: totalSentMulti, failed: totalFailedMulti,
      durationMs: Date.now() - batchStartedAt,
    })

    return new Response(JSON.stringify({ sent: totalSentMulti, deduped: totalDedupedMulti, multi_instance: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  // Modo legado: continua abaixo (código atual inalterado)

  // ── Claim atômico de destinatários (FOR UPDATE SKIP LOCKED) ─────────────────
  // Previne envios duplicados se duas invocações rodarem em paralelo
  // (ex: usuário clica "Retomar" enquanto a auto-chain ainda está rodando).
  const { data: claimedRows, error: claimErr } = await supabase
    .rpc('claim_campaign_recipients', { p_campaign_id: campaign_id, p_batch_size: batchSize, p_step_id: step_id ?? null, p_instance_id: null })

  if (claimErr) {
    console.error('claim_campaign_recipients failed:', claimErr)
    await reportToSentry(claimErr, { functionName: 'send-whatsapp', orgId: campaign?.org_id, extra: { campaign_id: campaign_id } })
    return new Response(JSON.stringify({ error: 'Failed to claim recipients', sent: 0 }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // Buscar dados completos (leads) para os IDs claimados
  const claimedIds = (claimedRows ?? []).map((r: { id: string }) => r.id)
  const { data: recipients } = claimedIds.length > 0
    ? await supabase
        .from('campaign_recipients')
        .select('id, lead_id, recipient_type, group_jid, group_name, retry_count, sent_at, attempted_at, leads(name, phone, email, city, category, unsubscribed_whatsapp, status, whatsapp_valid, whatsapp_validated_at)')
        .in('id', claimedIds)
    : { data: [] }

  // ── Deduplicação cross-campanha (modo legado) ────────────────────────────
  // Recipients de grupo (lead_id NULL) ficam de fora do filtro — dedup por lead
  // não se aplica a grupo, ver comentário equivalente no modo multi-instância.
  // Fase 6.3 da auditoria: usava só campaign.whatsapp_instance_id, que é NULL
  // quando a instância está só no step (sequência) — pulava o dedup inteiro e
  // nunca gravava lead_instance_contacted pra esses casos. `instance` (acima)
  // já resolve step > campanha, mesmo fallback que Fase 1.1 corrigiu no join
  // do webhook.
  const legacyInstanceId = instance?.id ?? null
  const legacyClaimedWithLeads = (claimedRows ?? []) as { id: string; lead_id: string | null }[]
  let filteredRecipients = recipients ?? []

  let totalDedupedLegacy = 0
  // Fase 3.4 do plano Anti-ban v3 — cooldown de 1 contato/lead/dia entre
  // chips desligado em Modo Livre (achado real, 2026-07-31).
  if (legacyInstanceId && legacyClaimedWithLeads.length > 0 && !unrestricted) {
    const legacyLeadIds = legacyClaimedWithLeads
      .map(r => r.lead_id)
      .filter((id): id is string => id !== null)
    // Cooldown global (ver comentário equivalente no modo multi-instância acima).
    const dedupQueryLegacy = supabase
      .from('lead_instance_contacted')
      .select('lead_id')
      .eq('contact_date', today)
      .in('lead_id', legacyLeadIds)
    if (step_id) {
      dedupQueryLegacy.eq('instance_id', legacyInstanceId)
    }
    const { data: alreadyContactedLegacy } = await dedupQueryLegacy

    const contactedSetLegacy = new Set(
      (alreadyContactedLegacy ?? []).map(r => r.lead_id as string)
    )

    if (contactedSetLegacy.size > 0) {
      const skipIdsLegacy = legacyClaimedWithLeads
        .filter(r => r.lead_id !== null && contactedSetLegacy.has(r.lead_id))
        .map(r => r.id)

      if (skipIdsLegacy.length > 0) {
        // Adiamento, não descarte — ver comentário equivalente no modo multi-instância acima.
        await supabase.from('campaign_recipients')
          .update({
            status: 'pendente',
            claimed_at: null,
            retry_after: tomorrowBrtMidnightUtc(today),
            error_msg: step_id
              ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha) — reagendado pra amanhã.'
              : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban) — reagendado pra amanhã.',
            error_kind: 'deduped_today',
          })
          .in('id', skipIdsLegacy)
        totalDedupedLegacy += skipIdsLegacy.length
      }

      const keepIdsLegacy = new Set(
        legacyClaimedWithLeads.filter(r => r.lead_id === null || !contactedSetLegacy.has(r.lead_id)).map(r => r.id)
      )
      filteredRecipients = filteredRecipients.filter(r => keepIdsLegacy.has(r.id))
    }
  }
  // ── Fim da deduplicação legado ───────────────────────────────────────────

  if (filteredRecipients.length === 0 && (recipients ?? []).length > 0) {
    // Todos já foram contatados hoje por este número
    // Verificar se há mais pendentes; se não houver, concluir a campanha imediatamente
    let concludedDedup = false
    if (!step_id) {
      const { count: stillPendingDedup } = await supabase
        .from('campaign_recipients')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .in('status', ['pendente', 'processando'])

      if (!stillPendingDedup || stillPendingDedup === 0) {
        const { data: finalCampaignDedup } = await supabase
          .from('campaigns')
          .select('sent_count, failed_count, total_recipients, status')
          .eq('id', campaign_id)
          .single()

        if (finalCampaignDedup?.status !== 'concluida') {
          await supabase.from('campaigns').update({
            status: 'concluida',
            completed_at: new Date().toISOString(),
          }).eq('id', campaign_id)

          await insertCompletionNotification(
            supabase,
            campaign,
            finalCampaignDedup?.sent_count ?? 0,
            finalCampaignDedup?.failed_count ?? 0,
            dispatcherName,
          )
          await logCampaignEvent(supabase, {
            campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
          })
        }
        concludedDedup = true
      }
    }

    if (!concludedDedup) {
      // Fase 8.8 (ALTO): sem isso, a campanha ficava em 'enviando' com
      // next_batch_at nunca atualizado sempre que um lote inteiro caía no
      // cooldown de dedup — o watchdog (auto-resume-campaigns) via isso como
      // "travada", reagendava e notificava/reportava ao Sentry a cada ciclo,
      // em loop, até o cooldown expirar à meia-noite. Agenda direto pro
      // horário em que os leads deduplicados voltam a ficar elegíveis (mesmo
      // valor usado pra reenfileirá-los acima) em vez de ficar martelando a
      // cada poucos minutos até lá.
      await supabase.from('campaigns').update({
        next_batch_at: tomorrowBrtMidnightUtc(today),
        next_batch_step_id: step_id ?? null,
      }).eq('id', campaign_id)
    }

    return new Response(JSON.stringify({ sent: 0, deduped: (recipients ?? []).length }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  if (!recipients || recipients.length === 0) {
    // Sem pendentes → para campanhas de sequência, o advance-sequence gerencia o
    // status do step; não marcamos a campanha como concluída aqui.
    if (!step_id) {
      // Campanha regular (não-sequência): finalizar se não houver records em processamento
      const { count: stillPending } = await supabase
        .from('campaign_recipients')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', campaign_id)
        .in('status', ['pendente', 'processando'])

      if (!stillPending || stillPending === 0) {
        const { data: finalCampaign } = await supabase
          .from('campaigns')
          .select('sent_count, failed_count, total_recipients, status')
          .eq('id', campaign_id)
          .single()

        if (finalCampaign?.status !== 'concluida') {
          await supabase.from('campaigns').update({
            status: 'concluida',
            completed_at: new Date().toISOString(),
          }).eq('id', campaign_id)

          await insertCompletionNotification(
            supabase,
            campaign,
            finalCampaign?.sent_count ?? 0,
            finalCampaign?.failed_count ?? 0,
            dispatcherName,
          )
          await logCampaignEvent(supabase, {
            campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
          })
        }
      }
    }

    return new Response(JSON.stringify({ sent: 0, message: 'No pending recipients' }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  // ─── Pré-check ativo: confirma com a Evolution API se a instância está
  // realmente conectada ANTES de queimar o primeiro envio. O banco pode
  // dizer 'connected' mas o número ter caído (ban da Meta). Best-effort:
  // se a consulta falhar (timeout), seguimos — o catch do envio pega depois.
  //
  // WhatsApp API Oficial (Bloco B): achado real no teste funcional ao vivo
  // da Task 6 — este pré-check nunca foi condicionado a provider, e uma
  // instância meta_official (ex.: "meta-1333247149872650") NUNCA existe no
  // servidor da Evolution por definição. Sem este guard, toda campanha
  // legada usando Meta caía direto no ramo `stateRes.status === 404` abaixo
  // e era pausada permanentemente com "instância não encontrada" antes de
  // sequer chegar no roteamento pra sendViaMetaOfficial — o pré-check em si
  // é 100% específico da Evolution, não faz sentido pra Meta.
  if (!isMetaOfficialLegacy) {
  try {
    const ctrl = new AbortController()
    const tid = setTimeout(() => ctrl.abort(), 8000)
    const stateRes = await fetch(`${EVO_URL}/instance/connectionState/${encodeURIComponent(instanceName)}`, {
      headers: { 'apikey': EVO_KEY },
      signal: ctrl.signal,
    })
    clearTimeout(tid)
    if (stateRes.ok) {
      const stateJson = await stateRes.json().catch(() => null)
      // Evolution retorna { instance: { state: 'open' | 'close' | 'connecting' } }
      const state = stateJson?.instance?.state ?? stateJson?.state ?? null
      if (state && state !== 'open') {
        await supabase.from('whatsapp_instances')
          .update({ status: 'disconnected' })
          .eq('id', instance.id)
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'error', next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'instance_disconnected', severity: 'error',
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `WhatsApp "${instanceName}" não está conectado — campanha não iniciada`,
          body: `A campanha "${campaign.name}" foi pausada antes de enviar porque o WhatsApp "${instanceName}" está com a sessão "${state}" (não conectada). Verifique o app do WhatsApp no celular: se aparecer "Sua conta está restringida", aguarde as 24h. Senão, reconecte em "Conexões" e use "Retomar".`,
          type: 'error',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent: 0, aborted: true, reason: 'instance_not_open', state,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
    } else if (stateRes.status === 404) {
      // Instância não existe no servidor do Evolution API — abortar imediatamente.
      // Antes (bug): o código seguia silenciosamente e tentava enviar, recebendo
      // 200 (message queued silently) ou 404 classificado como 'unknown' (retry).
      await supabase.from('whatsapp_instances')
        .update({ status: 'disconnected' })
        .eq('id', instance.id)
      await supabase.from('campaigns')
        .update({ status: 'pausada', pause_reason: 'error', next_batch_step_id: step_id ?? null })
        .eq('id', campaign_id)
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'instance_disconnected', severity: 'error',
      })
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Instância "${instanceName}" não encontrada — campanha pausada`,
        body: `A campanha "${campaign.name}" foi pausada porque a instância "${instanceName}" não existe no servidor do WhatsApp. Vá em "Conexões", verifique se a instância está configurada corretamente e reconecte antes de usar "Retomar".`,
        type: 'error',
        link: `/campaigns/${campaign_id}`,
      })
      return new Response(JSON.stringify({
        sent: 0, aborted: true, reason: 'instance_not_found',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
  } catch {
    // Pré-check falhou (timeout/rede) — não bloqueia. O envio real vai
    // detectar e abortar via catch se a instância estiver mesmo caída.
  }
  }

  let sent = 0
  let failed = 0
  // Falhas reais consecutivas (persistido na campanha — sobrevive entre invocações,
  // já que batchSize=1). Circuit-breaker de saúde do número.
  let consecFailures = ((campaign as Record<string, unknown>).consecutive_failures as number) ?? 0


  let msgsSinceLastCheck = 0

  const sentLeadIdsLegacy: string[] = []
  for (let i = 0; i < filteredRecipients.length; i++) {
    const recipient = filteredRecipients[i]
    // Bloco E (Task 6): qualidade RED ou elegibilidade negativa (kill-switch/
    // plano) — calculado 1x acima (metaOfficialBlockedLegacy), aplicado a
    // TODO destinatário do lote (grupo ou individual), antes de qualquer
    // outra checagem. Mesmo padrão de marcar 'falhou' + `continue` já usado
    // pelo bloqueio de grupo logo abaixo.
    if (metaOfficialBlockedLegacy) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: metaOfficialBlockedLegacy.errorMsg,
        error_kind: metaOfficialBlockedLegacy.errorKind,
      }).eq('id', recipient.id)
      failed++
      continue
    }
    // Bloco 6a (Fase 3): ver comentário equivalente no modo multi-instância acima.
    if (templateBindingIssuesMsg) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: templateBindingIssuesMsg,
        error_kind: 'template_invalid',
      }).eq('id', recipient.id)
      failed++
      continue
    }
    // Mensagem interativa LIVRE inválida pra Meta -- ver comentário
    // equivalente no modo multi-instância acima (metaInteractiveIssuesMsgInst).
    if (metaInteractiveIssuesMsgLegacy) {
      await supabase.from('campaign_recipients').update({
        status: 'falhou',
        error_msg: metaInteractiveIssuesMsgLegacy,
        error_kind: 'unsupported_by_provider',
      }).eq('id', recipient.id)
      failed++
      continue
    }
    // Grupo de WhatsApp (recipient_type='wa_group'): destinatário sem lead_id,
    // identificado por group_jid. Nunca deve tocar leads/Kanban/qualificação
    // por IA — grupo é só para campanhas de marketing.
    const isGroupLegacy = recipient.recipient_type === 'wa_group'
    const lead = recipient.leads as {
      name: string; phone: string | null; email?: string | null
      city?: string | null; category?: string | null
      unsubscribed_whatsapp?: boolean; status?: string
      whatsapp_valid?: boolean | null; whatsapp_validated_at?: string | null
    } | null

    let phone: string
    // BSUID (Task 24): ver comentário equivalente no modo multi-instância acima.
    let bsuidRecipientLegacy: BsuidRecipient | null = null
    if (isGroupLegacy) {
      // WhatsApp API Oficial (Bloco B): mesmo bloqueio do modo multi-instância acima.
      if (isMetaOfficialLegacy) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'API oficial do WhatsApp (Meta) não suporta envio para grupos.',
          error_kind: 'unsupported_by_provider',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      // Grupos não passam pelas guardas de contato individual (opt-out, lead
      // descartado, whatsapp_valid, normalização de dígitos+DDI) — conceitos
      // de lead que não existem para um JID de grupo.
      if (!recipient.group_jid) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Grupo sem JID registrado.',
          error_kind: 'missing_phone',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      phone = recipient.group_jid as string
    } else {
      // Lead foi deletado entre o claim e o envio (FK CASCADE removeu a linha,
      // mas claimedIds foi coletado antes — lead pode ter sido excluído entre o claim e agora)
      if (!lead) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Lead foi removido do sistema antes do envio.',
          error_kind: 'lead_deleted',
        }).eq('id', recipient.id)
        failed++
        continue
      }

      // Bloco duro: leads descartados pelo operador/automação não recebem envios
      if (lead.status === 'descartado') {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Lead descartado — não receberá envios.',
          error_kind: 'lead_discarded',
        }).eq('id', recipient.id)
        failed++
        continue
      }

      // pode_contatar() é a fonte única pra opt-out + pausa de contato (Fase 7.2) —
      // nunca reimplementar a regra aqui, senão volta a divergir como o filtro
      // de export que já mordeu este projeto uma vez.
      const { data: podeContatarLegacy } = await supabase.rpc('pode_contatar', { p_lead_id: recipient.lead_id, p_canal: 'whatsapp' })
      if (podeContatarLegacy === false) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Lead descadastrado ou com envio pausado — pediu pra parar via WhatsApp.',
          error_kind: 'recipient_blocked',
        }).eq('id', recipient.id)
        failed++
        continue
      }

      // BSUID (Task 24): só instância Meta, só com BSUID_SUPPORT ligado e só quando o
      // lead NÃO tem telefone válido -- aí o destinatário vai por identificador oculto
      // em vez de falhar. Telefone válido ou interruptor desligado: `null` com ZERO
      // consultas, e as 3 guardas abaixo ficam como sempre.
      if (isMetaOfficialLegacy) {
        bsuidRecipientLegacy = await resolveBsuidFallback(supabase, campaign.org_id, recipient.lead_id as string, lead, instance?.waba_id)
      }
      if (!lead.phone && !bsuidRecipientLegacy) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Lead não tem telefone cadastrado.',
          error_kind: 'missing_phone',
        }).eq('id', recipient.id)
        failed++
        continue
      }

      // Pular leads com número confirmado inválido no WhatsApp (cache 30 dias)
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
      if (!bsuidRecipientLegacy &&
          lead.whatsapp_valid === false &&
          lead.whatsapp_validated_at &&
          lead.whatsapp_validated_at > thirtyDaysAgo) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: 'Número não encontrado no WhatsApp (verificado recentemente).',
          error_kind: 'invalid_number',
        }).eq('id', recipient.id)
        failed++
        continue
      }

      // Normalizar número: DDI + DDD válido (Fase 8.5 — ver _shared/phone-normalize.ts)
      // Destinatário por BSUID: sem telefone nesta mensagem (`phone` fica '' e NÃO é
      // usado no ramo Meta, que manda `recipientBsuid` em vez de `to`).
      const normalizedPhone = bsuidRecipientLegacy ? '' : normalizeBrazilianPhone(lead.phone as string)
      if (normalizedPhone === null) {
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: `Telefone inválido após normalização: "${lead.phone}".`,
          error_kind: 'invalid_phone',
        }).eq('id', recipient.id)
        failed++
        continue
      }
      phone = normalizedPhone
    }

    // Idempotência: se sent_at já está preenchido, a mensagem foi entregue mas o
    // update de status falhou na invocação anterior. Marca como enviado sem reenviar.
    if ((recipient as Record<string, unknown>).sent_at) {
      await supabase.from('campaign_recipients').update({
        status: 'enviado',
      }).eq('id', recipient.id)
      if (legacyInstanceId && !isGroupLegacy) {
        await supabase.from('lead_instance_contacted').upsert(
          [{ lead_id: recipient.lead_id, instance_id: legacyInstanceId, contact_date: today }],
          { onConflict: 'lead_id,instance_id,contact_date', ignoreDuplicates: true }
        )
      }
      if (!isGroupLegacy) sentLeadIdsLegacy.push(recipient.lead_id as string)
      sent++
      continue
    }

    // Gravar attempted_at antes de chamar a API — reduz janela de duplicação em crash/timeout.
    //
    // Nota (Fase 1.1 da feature de interativas): attempted_at continua sendo write-only
    // aqui — ver comentário equivalente no modo multi-instância acima para o porquê.
    await supabase.from('campaign_recipients').update({
      attempted_at: new Date().toISOString(),
    }).eq('id', recipient.id)

    try {
      const now = new Date()
      // Select variant: use winner if elected, else random (anti-ban A/B/C).
      // Steps de sequência não têm variantes — usam body_text direto do step.
      const winnerVariantIdx = (campaign as Record<string, unknown>).ab_winner_variant as number | null
      let variantIdx: number | null = null
      let rawBody = step_id ? (sequenceStep?.body_text ?? '') : (campaign.body_text ?? '')
      if (bodyVariants && bodyVariants.length > 0) {
        variantIdx = winnerVariantIdx !== null
          ? winnerVariantIdx
          : Math.floor(Math.random() * bodyVariants.length)
        rawBody = bodyVariants[variantIdx].body
      }
      rawBody = resolveSpintax(rawBody)
      // Interpolação + truncamento extraídos pra _shared/message-vars.ts (Fase 5 da
      // feature de interativas) — mesma lógica do loop multi-instância acima,
      // agora compartilhada em vez de duplicada byte a byte.
      const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupLegacy ? null : lead, isGroupLegacy, now), isGroupLegacy, (campaign as Record<string, unknown>).send_optout_footer !== false)

      // "@all" — ver comentário equivalente no modo multi-instância acima.
      const shouldMentionAllLegacy = isGroupLegacy && (campaign as Record<string, unknown>).mention_all_groups === true

      // Decisão de tentar interativa (Fase 7) — ver comentário equivalente no
      // modo multi-instância acima. Mesma garantia: campaignInteractive===null
      // deixa este bloco inteiro inerte (curto-circuito no `&&`).
      let interactiveKindSentLegacy: string | null = null
      let interactiveDegradedFlagLegacy = false
      let interactiveDegradedReasonFlagLegacy: string | null = null
      // Fase 2 do plano Anti-ban v3 — ver comentário equivalente no modo
      // multi-instância acima.
      let waMessageIdLegacy: string | null = null
      // Bloco 6a (Fase 3): ver comentário equivalente no modo multi-instância acima.
      let messageVariantLegacy: 'template' | 'free' | null = null
      let attemptInteractiveLegacy = false
      if (campaignInteractive && !mediaUrl && !isGroupLegacy && chipInteractiveGateLegacy?.allowed &&
          legacyConsecDegradations < INTERACTIVE_DEGRADE_CIRCUIT_THRESHOLD && instance?.id) {
        // Fase 3.4 do plano Anti-ban v3 — teto diário de interativas (200/chip)
        // também é desligado em Modo Livre (achado real, 2026-07-31).
        if (unrestricted) {
          attemptInteractiveLegacy = true
        } else {
          const { data: quotaOkLegacy } = await supabase.rpc('check_interactive_quota', {
            p_instance_id: instance.id, p_today: today, p_cap: INTERACTIVE_DAILY_CAP_DEFAULT,
          })
          attemptInteractiveLegacy = quotaOkLegacy === true
        }
      }

      // Mídia para a Evolution: ver o comentário equivalente no modo multi-instância acima.
      const evoMediaLegacy = (!isMetaOfficialLegacy && mediaUrl && mediaType) ? await getEvoMedia() : null
      if (isMetaOfficialLegacy) {
        // WhatsApp API Oficial (Bloco B): ver comentário equivalente no modo
        // multi-instância acima — um único caminho cobre texto e mídia.
        //
        // Bloco 6a (Fase 3): ver comentário equivalente no modo
        // multi-instância acima -- dispatchMetaMessage substitui o hardcode
        // anterior e monta header/footer/botões de verdade quando o modo
        // inclui 'template'.
        //
        // Checagem de WABA (Sub-tarefa 5.3): mesma checagem do modo multi
        // acima, agora por waba_id em vez de instance_id. No legado
        // normalmente só existe 1 whatsapp_instances por campanha (instance
        // é fixo pra campanha inteira), então isso tende a ser sempre
        // verdadeiro -- mas a checagem existe por defesa em profundidade,
        // pra nunca depender dessa suposição caso o legado deixe de ser 1:1.
        const templateBelongsToWabaLegacy = !!(officialTemplate?.whatsapp_instances?.waba_id && officialTemplate.whatsapp_instances.waba_id === instance?.waba_id)
        const effectiveTemplateLegacy: OfficialTemplateRow | undefined = templateBelongsToWabaLegacy ? officialTemplate! : undefined
        const effectiveModeLegacy: MessageMode = effectiveTemplateLegacy ? resolvedMessageMode : 'free'

        // Guard explícito em vez de `lead!` -- ver comentário equivalente
        // no modo multi-instância acima (mesma razão: não confiar em
        // ordem de código como garantia implícita de non-null).
        if (!lead) throw new Error('[send-whatsapp] lead ausente ao montar envio Meta -- nao deveria acontecer (grupo bloqueado antes)')

        // Interpolação por-destinatário -- ver comentário equivalente no
        // modo multi-instância acima (interactiveForMetaMulti). Validação
        // já rodou 1x pra função inteira (metaInteractiveResolvedLegacy).
        const interactiveForMetaLegacy = metaInteractiveResolvedLegacy.interactive
          ? interpolateInteractive(metaInteractiveResolvedLegacy.interactive, lead, false, now)
          : null

        const { data: accessTokenForMediaLegacy } = await supabase.rpc('get_meta_token', { p_instance_id: instance!.id })
        const dispatchResultLegacy = await dispatchMetaMessage({
          supabase,
          mode: effectiveModeLegacy,
          instanceId: instance!.id,
          phoneNumberId: instance!.phone_number_id ?? '',
          // Telefone (de sempre) OU BSUID -- nunca os dois (provider.ts: `to` vence).
          to: bsuidRecipientLegacy ? undefined : phone,
          recipientBsuid: bsuidRecipientLegacy?.recipientBsuid,
          ownPhoneNumber: instance!.display_phone_number,
          lead,
          leadId: recipient.lead_id ?? undefined,
          officialTemplate: effectiveTemplateLegacy,
          templateBindings: templateBindingsForGate,
          freeText: body,
          freeMediaUrl: mediaUrl || undefined,
          freeMediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
          interactive: interactiveForMetaLegacy ?? undefined,
        }, (accessTokenForMediaLegacy as string | null) ?? '')

        if (!dispatchResultLegacy.result.ok) {
          throw Object.assign(new Error(dispatchResultLegacy.result.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: dispatchResultLegacy.result.status })
        }
        waMessageIdLegacy = dispatchResultLegacy.result.waMessageId ?? null
        messageVariantLegacy = dispatchResultLegacy.variant
        // WhatsApp API Oficial (Bloco A): ver comentário equivalente no modo
        // multi-instância acima. Bloco 6a: recordOutbound grava o texto REAL
        // enviado, nunca o body_text genérico da campanha.
        if (!isGroupLegacy) {
          await recordOutbound({
            supabase, orgId: campaign.org_id, instanceId: instance!.id,
            leadId: recipient.lead_id as string,
            // Por BSUID: sem telefone e com contact_bsuid (Task 20); senão, como sempre.
            phone: bsuidRecipientLegacy ? null : phone,
            bsuid: bsuidRecipientLegacy?.identityBsuid,
            renderedText: dispatchResultLegacy.renderedText, waMessageId: waMessageIdLegacy,
            // Bloco 7 (Fase 3) previa este campo pro dia em que este call
            // site montasse uma InteractiveMessage de verdade -- agora monta
            // (interactiveForMetaLegacy, calculado acima).
            variant: dispatchResultLegacy.variant, interactive: interactiveForMetaLegacy,
          })
        }
      } else if (mediaUrl && mediaType && evoMediaLegacy?.payload) {
        const fileName = safeMediaFileName(mediaUrl)
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimetype = MIME_MAP[ext] ?? (evoMediaLegacy.mimetype || 'application/octet-stream')

        const buildPayload = (n: string): Record<string, unknown> => {
          const p: Record<string, unknown> = {
            number: n,
            mediatype: mediaType,
            media: evoMediaLegacy.payload,
            // "digitando..." proporcional à legenda antes de enviar a mídia
            delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
          }
          if (mediaType === 'document') {
            p.fileName = fileName
            p.mimetype = mimetype
            if (body.trim()) p.caption = truncateCaption(body)
          } else {
            p.caption = truncateCaption(body)
            if (evoMediaLegacy.mimetype) p.mimetype = evoMediaLegacy.mimetype
          }
          if (shouldMentionAllLegacy) p.mentionsEveryOne = true
          return p
        }

        const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify(buildPayload(n)),
          // 25s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          // + tempo de baixar/processar a mídia.
          signal: AbortSignal.timeout(25_000),
        }))
        if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
        phone = fallback.number
        waMessageIdLegacy = extractWaMessageId(await fallback.res.json().catch(() => null))
      } else if (attemptInteractiveLegacy) {
        const interpolatedLegacy = interpolateInteractive(campaignInteractive!, isGroupLegacy ? null : lead, isGroupLegacy, now)
        const deliverResultLegacy = await deliverInteractive(
          { baseUrl: EVO_URL, apiKey: EVO_KEY }, instanceName, phone, interpolatedLegacy, body, composingDelayMs(body, personaLegacy?.typingMsPerChar),
        )
        if (!deliverResultLegacy.ok) throw Object.assign(new Error(deliverResultLegacy.rawError ?? 'Falha desconhecida no envio interativo'), { status: deliverResultLegacy.status })
        waMessageIdLegacy = extractWaMessageId(deliverResultLegacy.data ?? null)

        // Mesma regra do modo multi-instância: a recusa do guard de mídia não gasta o teto diário de interativas do chip.
        if (!deliverResultLegacy.mediaGuardBlocked) {
          supabase.rpc('consume_interactive_quota', { p_instance_id: instance!.id, p_today: today })
            .then(() => {}, (e: unknown) => console.error('[interactive] consume_interactive_quota falhou:', e))
        }

        interactiveKindSentLegacy = campaignInteractive!.kind
        interactiveDegradedFlagLegacy = deliverResultLegacy.degraded
        interactiveDegradedReasonFlagLegacy = deliverResultLegacy.degradedReason ?? null
        // Mesma regra do modo multi-instância: a recusa do guard de mídia não é falha do chip.
        legacyConsecDegradations = deliverResultLegacy.mediaGuardBlocked
          ? legacyConsecDegradations
          : (deliverResultLegacy.degraded ? legacyConsecDegradations + 1 : 0)
        if (legacyConsecDegradations === INTERACTIVE_DEGRADE_CIRCUIT_THRESHOLD) {
          console.warn(`[interactive] circuit breaker aberto — instance=${instance?.id} campaign=${campaign_id} (${legacyConsecDegradations} degradações consecutivas, parando de tentar interativa neste lote)`)
        }
        // Fase 6.1: persiste pra sobreviver à próxima invocação (mesmo motivo
        // do modo multi-instância acima).
        if (instance?.id) {
          const { error: degradPersistErrLegacy } = await supabase
            .from('whatsapp_instances')
            .update({ interactive_consec_degradations: legacyConsecDegradations })
            .eq('id', instance.id)
          if (degradPersistErrLegacy) console.error('[interactive] falha ao persistir interactive_consec_degradations:', degradPersistErrLegacy.message)
        }
      } else {
        // Mesma correção do modo multi-instância (ver comentário lá): grupo
        // nunca tenta a interativa real (Evolution "sucede" mas o WhatsApp
        // não renderiza pra grupo) — manda o equivalente em texto.
        const textToSendLegacy = (campaignInteractive && isGroupLegacy)
          ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
          : body
        const linkPreviewLegacy = await linkPreviewAllowed(textToSendLegacy)
        const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify({
            number: n,
            text: textToSendLegacy,
            // "digitando..." proporcional ao tamanho do texto antes de enviar
            delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
            linkPreview: linkPreviewLegacy,
            ...(shouldMentionAllLegacy ? { mentionsEveryOne: true } : {}),
          }),
          // 20s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          signal: AbortSignal.timeout(20_000),
        }))
        if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
        phone = fallback.number
        waMessageIdLegacy = extractWaMessageId(await fallback.res.json().catch(() => null))
        if (campaignInteractive && isGroupLegacy) {
          interactiveKindSentLegacy = campaignInteractive.kind
          interactiveDegradedFlagLegacy = true
          interactiveDegradedReasonFlagLegacy = 'Grupo de WhatsApp: mensagens interativas não são renderizadas em grupos pelo WhatsApp — enviado como texto.'
        }
      }

      await supabase.from('campaign_recipients').update({
        status: 'enviado',
        sent_at: new Date().toISOString(),
        variant_index: variantIdx,
        interactive_kind: interactiveKindSentLegacy,
        interactive_degraded: interactiveDegradedFlagLegacy,
        interactive_degraded_reason: interactiveDegradedReasonFlagLegacy,
        wa_message_id: waMessageIdLegacy,
        message_variant: messageVariantLegacy,
      }).eq('id', recipient.id)

      // Grupo nunca deve tocar leads/Kanban/qualificação por IA — só contato
      // individual passa por status de lead, dedup cross-campanha e triggers.
      if (!isGroupLegacy) {
      // Move para Em Contato apenas se ainda estiver em Novo
      supabase.from('leads').update({ status: 'em_contato' })
        .eq('id', recipient.lead_id).eq('status', 'novo').then().catch(() => {})

      // Registrar deduplicação imediatamente após cada envio bem-sucedido —
      // reduz a janela de race condition cross-campanha (antes era ao final do batch inteiro).
      if (legacyInstanceId) {
        await supabase.from('lead_instance_contacted').upsert(
          [{ lead_id: recipient.lead_id, instance_id: legacyInstanceId, contact_date: today }],
          { onConflict: 'lead_id,instance_id,contact_date', ignoreDuplicates: true }
        )
      }

      sentLeadIdsLegacy.push(recipient.lead_id as string)
      }
      sent++
      // Circuit-breaker: envio OK zera a contagem de falhas consecutivas
      if (consecFailures !== 0) {
        consecFailures = 0
        const { error: cbResetErr } = await supabase.from('campaigns').update({ consecutive_failures: 0 }).eq('id', campaign_id)
        if (cbResetErr) console.warn('[send-whatsapp][legacy] falha ao resetar consecutive_failures:', cbResetErr.message)
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err)
      const errStatus = err instanceof Error ? (err as Error & { status?: number }).status : undefined
      // WhatsApp API Oficial (Bloco B): ver comentário equivalente no modo
      // multi-instância acima.
      let classified: ClassifiedError
      if (isMetaOfficialLegacy) {
        const metaKind = classifyMetaError(rawMsg)
        classified = { kind: metaKind, message: ERROR_KIND_LABEL[metaKind] ?? 'Erro inesperado na API oficial da Meta.' }
      } else {
        classified = classifyWhatsAppError(rawMsg, errStatus)
      }
      await logError(supabase, { functionName: 'send-whatsapp', error: err, orgId: campaign.org_id })
      const currentRetryCount = (recipient as Record<string, unknown>).retry_count as number ?? 0
      if (isRetryEligible(classified.kind, currentRetryCount)) {
        // Erro transitório com tentativas restantes: volta para fila de reenvio com backoff exponencial
        await supabase.from('campaign_recipients').update({
          status: 'pendente',
          claimed_at: null,
          retry_count: currentRetryCount + 1,
          retry_after: calcRetryAfter(currentRetryCount),
          error_msg: `Tentativa ${currentRetryCount + 1}/3: ${classified.message}`,
          error_kind: classified.kind,
        }).eq('id', recipient.id)
      } else {
        // Erro permanente ou esgotou tentativas: marca definitivamente como falhou
        await supabase.from('campaign_recipients').update({
          status: 'falhou',
          error_msg: classified.message,
          error_kind: classified.kind,
          retry_count: currentRetryCount + 1,
        }).eq('id', recipient.id)
        failed++
      }

      // ── ABORT em erros críticos da instância ──────────────────────────
      // Se o número foi banido (Connection Closed = restrição 24h) ou
      // perdeu a sessão, NÃO adianta continuar — todas as próximas vão
      // falhar igual. Pausa a campanha + marca instância como desconectada
      // + notifica o usuário. Sai do loop sem auto-recurse.
      if (classified.kind === 'instance_disconnected' || classified.kind === 'instance_unauthorized') {
        await supabase.from('whatsapp_instances')
          .update({ status: 'disconnected' })
          .eq('id', instance.id)
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'error', next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'instance_disconnected', severity: 'error',
        })

        const banSuspect = classified.kind === 'instance_disconnected' && /connection closed/i.test(rawMsg)
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: banSuspect
            ? `WhatsApp "${instance.instance_name}" pode ter sido restringido pela Meta`
            : `WhatsApp "${instance.instance_name}" desconectado — campanha pausada`,
          body: banSuspect
            ? `A campanha "${campaign.name}" foi pausada após ${failed} falha${failed !== 1 ? 's' : ''} consecutiva${failed !== 1 ? 's' : ''} por "Connection Closed". Isso pode significar:\n\n1) Restrição de 24h da Meta por suspeita de spam — verifique o app do WhatsApp no celular ("Sua conta está restringida no momento"). Nesse caso, aguarde o tempo da restrição passar.\n\n2) Desconexão temporária da sessão — reconecte em "Conexões" e use "Retomar".\n\nPróximas campanhas: use velocidade lenta + delay aleatório + limite diário menor pra reduzir risco.`
            : `A campanha "${campaign.name}" foi pausada após detectar que a instância não está respondendo. Reconecte em "Conexões" e use "Retomar" pra continuar de onde parou.`,
          type: 'error',
          link: `/campaigns/${campaign_id}`,
        })

        return new Response(JSON.stringify({
          sent, failed,
          deduped: totalDedupedLegacy,
          aborted: true,
          reason: classified.kind,
          message: classified.message,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }

      // ── Rate limit também aborta o batch (próximas falhariam também) ──
      if (classified.kind === 'rate_limited') {
        // Auto-retomar em 30min via next_batch_at — usuário não precisa clicar "Retomar"
        const autoResumeAt = new Date(Date.now() + 30 * 60_000).toISOString()
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'rate_limit', next_batch_at: autoResumeAt, next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_rate_limit', severity: 'warning',
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Campanha "${campaign.name}" pausada — limite do WhatsApp atingido`,
          body: 'O WhatsApp está limitando o ritmo de envio. A campanha foi pausada e retomará automaticamente em 30 minutos. Considere usar velocidade lenta nas próximas campanhas.',
          type: 'warning',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed, deduped: totalDedupedLegacy, aborted: true, reason: 'rate_limited', auto_resume_at: autoResumeAt,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }

      // ── Pagamento pendente na Meta também aborta o batch (mesma classe de
      // erro do modo multi-instância acima) ────────────────────────────────
      if (classified.kind === 'billing_not_configured') {
        await supabase.from('campaign_recipients').update({
          status: 'pendente', claimed_at: null, error_msg: null, error_kind: null,
        }).eq('id', recipient.id)
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'meta_billing', next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_meta_billing', severity: 'error',
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Pagamento pendente na Meta — campanha "${campaign.name}" pausada`,
          body: `A WABA da instância "${instance?.instance_name}" não tem forma de pagamento configurada. Configure em business.facebook.com/wa/manage/home/ e retome a campanha.`,
          type: 'error',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed,
          deduped: totalDedupedLegacy,
          aborted: true,
          reason: classified.kind,
          message: classified.message,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }

      // ── Circuit-breaker de saúde do número ───────────────────────────────
      // Falha REAL de envio que NÃO é desconexão/rate-limit (tratados acima).
      // Várias seguidas = chip com restrição/throttling ou sequência de números
      // ruins. Pausa antes de piorar; reseta a cada envio OK.
      consecFailures++
      // Fase 3.4 do plano Anti-ban v3 — circuit breaker desligado em Modo
      // Livre (achado real, 2026-07-31). O contador continua sendo
      // persistido abaixo, só a pausa automática é que não age.
      if (consecFailures >= CIRCUIT_BREAKER_THRESHOLD && !unrestricted) {
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'error', consecutive_failures: consecFailures, next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'circuit_breaker_tripped', severity: 'error',
          metadata: { consecutive_failures: consecFailures },
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Campanha "${campaign.name}" pausada — ${consecFailures} falhas seguidas`,
          body: `Detectamos ${consecFailures} envios falhos consecutivos pela instância "${instanceName}". Isso costuma indicar que o número está com restrição/throttling do WhatsApp, ou uma sequência de contatos inválidos. Pausamos a campanha por segurança — continuar disparando aumentaria o risco de ban. Verifique o WhatsApp no celular; se estiver tudo certo, use "Retomar". Última falha: ${classified.message}`,
          type: 'warning',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed, deduped: totalDedupedLegacy, aborted: true, reason: 'circuit_breaker', consecutive_failures: consecFailures,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      // Persiste a contagem incremental pra próxima invocação enxergar
      await supabase.from('campaigns').update({ consecutive_failures: consecFailures }).eq('id', campaign_id)
    }

    // ── Pausa cooperativa: verifica status a cada N mensagens ────────────────
    // Detecta o clique em "Pausar" do admin enquanto o batch está rodando —
    // sem isso, o batch continuaria até o fim mesmo após o pauseMutation.
    msgsSinceLastCheck++
    if (msgsSinceLastCheck >= PAUSE_CHECK_INTERVAL) {
      msgsSinceLastCheck = 0
      const { data: freshStatus } = await supabase
        .from('campaigns')
        .select('status')
        .eq('id', campaign_id)
        .single()
      if (freshStatus?.status === 'pausada') {
        break
      }
    }

    // ── Delay anti-ban entre mensagens (não aplica após a última do lote) ─────
    if (i < filteredRecipients.length - 1) {
      await antibanDelay(Math.round(speedCfg.baseMs * (personaLegacy?.cadenceMultiplier ?? 1)), randomInterval)
    }
  }

  // Fase 6.1 do plano original: o alerta antigo usava sent/failed locais
  // (resetados a cada invocação) — com batchSize=1 em todo tier, batchTotalWa
  // nunca passava de 1, então "failed >= 5" era estruturalmente inatingível.
  // Substituído por janela deslizante consultada no banco (mesmo padrão já
  // validado pela sentinela anti-shadow-ban, Fase 2.4) — funciona
  // independente de quantas mensagens uma única invocação processa.
  // campaign_id sozinho já escopa a 1 instância no modo legado (diferente do
  // multi-instância, onde campaign_recipients.whatsapp_instance_id não é
  // confiavelmente populado pra todo recipient — migration 326 documentou
  // isso pro caso de grupo; não estendido ao modo multi por essa incerteza).
  if (!consecFailures || consecFailures < CIRCUIT_BREAKER_THRESHOLD) {
    const FAILURE_ALERT_WINDOW = 20
    const FAILURE_ALERT_MIN_SAMPLE = 5
    const { data: recentAttemptsWa } = await supabase
      .from('campaign_recipients')
      .select('status')
      .eq('campaign_id', campaign_id)
      .in('status', ['enviado', 'abriu', 'clicou', 'falhou'])
      // Fase 8.8 (MÉDIO): `attempted_at` é write-only, só gravado logo antes da
      // chamada à Evolution — falhas de guarda (opt-out, telefone inválido etc,
      // marcadas 'falhou' ANTES desse write) ficam com attempted_at NULL. Sem
      // `nullsFirst:false`, o Postgres ordena NULL primeiro em DESC — a "janela
      // recente" acabava sendo majoritariamente falhas de guarda antigas, não
      // as tentativas reais mais recentes, disparando falso-positivo quase sempre.
      .order('attempted_at', { ascending: false, nullsFirst: false })
      .limit(FAILURE_ALERT_WINDOW)
    const sampleWa = recentAttemptsWa?.length ?? 0
    if (sampleWa >= FAILURE_ALERT_MIN_SAMPLE) {
      const failedInWindowWa = (recentAttemptsWa as { status: string }[]).filter(r => r.status === 'falhou').length
      const failRateWa = failedInWindowWa / sampleWa
      if (failRateWa >= 0.5) {
        const oneHourAgo = new Date(Date.now() - 60 * 60_000).toISOString()
        const { count: recentWaAlert } = await supabase
          .from('notifications')
          .select('*', { count: 'exact', head: true })
          .eq('org_id', campaign.org_id)
          .eq('link', `/campaigns/${campaign_id}`)
          .like('title', '%alta taxa%')
          .gte('created_at', oneHourAgo)
        if (!recentWaAlert) {
          const failPct = Math.round(failRateWa * 100)
          await supabase.from('notifications').insert({
            org_id: campaign.org_id,
            title: `Alta taxa de falhas — campanha "${campaign.name}"`,
            body: `${failPct}% das últimas ${sampleWa} tentativas falharam (${failedInWindowWa} de ${sampleWa}). Verifique o número de WhatsApp em Conexões.`,
            type: 'warning',
            link: `/campaigns/${campaign_id}`,
          })
        }
      }
    }
  }

  // Atualizar contador diário via RPC atômica — previne race condition onde duas
  // invocações paralelas lêem o mesmo sentToday e ambas somam seu delta, resultando
  // num contador subcontado e o limite diário/aquecimento sendo excedido (risco de ban).
  // Mesmo padrão usado pelo send-email. A race é real aqui porque "Retomar" + cron
  // next_batch podem disparar dois envios concorrentes na mesma campanha.
  let newSentToday = sentToday + sent
  if (sent > 0) {
    const { data: rpcResult } = await supabase.rpc('atomic_increment_sent_today', {
      p_campaign_id: campaign_id,
      p_delta: sent,
      p_date: today,
    })
    if (typeof rpcResult === 'number') newSentToday = rpcResult
  }

  // Verificar se há mais pendentes para scheduling.
  // Para steps de sequência: filtrar apenas os destinatários deste step.
  const pendingBaseQ = supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .eq('status', 'pendente')
  const { count: pendingCount } = await (step_id ? pendingBaseQ.eq('step_id', step_id) : pendingBaseQ)

  const remainingBaseQ = supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .in('status', ['pendente', 'processando'])
  const { count: remaining } = await (step_id ? remainingBaseQ.eq('step_id', step_id) : remainingBaseQ)

  // Verificar se atingiu limite diário neste lote
  const hitDailyLimit = (campaignDailyLimit !== null && newSentToday >= campaignDailyLimit)
    || (!unrestricted && Number.isFinite(warmup.maxPerDay) && (instanceSentToday + sent) >= jitteredMaxPerDay)

  if (pendingCount && pendingCount > 0) {
    if (hitDailyLimit) {
      // Pausar por limite diário — retoma automaticamente à meia-noite.
      // Salva step_id para que o auto-resume saiba qual step retomar.
      await supabase.from('campaigns').update({
        status: 'pausada',
        pause_reason: 'daily_limit',
        next_batch_step_id: step_id ?? null,
      }).eq('id', campaign_id)
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
      })
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: limitIsWarmup
          ? `Campanha "${campaign.name}" pausada — limite de aquecimento do dia`
          : `Campanha "${campaign.name}" pausada — limite diário do dia`,
        body: limitIsWarmup
          ? `"${instanceName}" em aquecimento — dia ${warmup.dayNumber}/10, ${instanceSentToday + sent}/${warmup.maxPerDay} msgs hoje. Retoma amanhã ou use "Retomar".`
          : `Limite de ${dailyLimit} msgs/dia atingido. ${remaining} destinatário(s) ficam pra amanhã — ou use "Retomar".`,
        type: 'info',
        link: `/campaigns/${campaign_id}`,
      })
    } else if (await (async () => {
      // Fase 3.4 do plano Anti-ban v3 — pausas de descanso desligadas em
      // Modo Livre (achado real, 2026-07-31).
      if (unrestricted) return false
      const { data: restCampaignLegacy } = await supabase
        .from('campaigns')
        .select('sends_since_rest, rest_threshold')
        .eq('id', campaign_id)
        .single()
      return restCampaignLegacy
        ? maybeScheduleRest(supabase, campaign_id, step_id ?? null, restCampaignLegacy.sends_since_rest ?? 0, restCampaignLegacy.rest_threshold ?? null, personaLegacy?.restThreshold)
        : false
    })()) {
      console.log('[send-whatsapp] pausa de descanso agendada')
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'rest_pause_scheduled',
      })
    } else {
      // Mais mensagens para enviar → encadear próxima invocação.
      // Budget breakdown for lento + randomInterval=true (worst case):
      //   overhead (auth + DB + pre-check + claim + send com AbortSignal.timeout(15s)) ≤ 35s
      //   delay = 85s base + 20s jitter = 105s  (jitter reduzido de 30s→20s)
      //   scheduleNextBatch = 10s timeout
      //   TOTAL = 35 + 105 + 10 = 150s ≤ Supabase wall-clock limit ✓
      // → Intervalo efetivo entre mensagens: 85-105s delay + ~25s next-invocation startup ≈ 110-130s ≈ ~2min/msg
      // Delays longos (> 90s): registra next_batch_at e retorna imediatamente.
      // O cron 'dizpara-resume-next-batch' (1/min) vai retomar no horário certo.
      // Delays curtos (≤ 90s): espera em-processo e chama scheduleNextBatch.
      if (speedCfg.baseMs > LONG_DELAY_THRESHOLD_MS) {
        const nextAt = calcNextBatchAt(speedCfg.baseMs, randomInterval)
        // Salva step_id junto com next_batch_at para que auto-resume retome o step correto
        await supabase.from('campaigns').update({
          next_batch_at: nextAt.toISOString(),
          next_batch_step_id: step_id ?? null,
        }).eq('id', campaign_id)
        console.log(`[send-whatsapp] next_batch_at agendado para ${nextAt.toISOString()} (${Math.round(speedCfg.baseMs / 60000)} min)`)
      } else {
        await antibanDelay(Math.round(speedCfg.baseMs * (personaLegacy?.cadenceMultiplier ?? 1)), randomInterval)
        try {
          await scheduleNextBatch(campaign_id, step_id)
        } catch (e) {
          await logError(supabase, { functionName: 'send-whatsapp', error: e, orgId: campaign.org_id })
          // Se a self-invoke falhar, o cron vai retomar em até 2 min
          const fallbackAt = new Date(Date.now() + 2 * 60_000).toISOString()
          await supabase.from('campaigns').update({ next_batch_at: fallbackAt, next_batch_step_id: step_id ?? null }).eq('id', campaign_id)
          console.error('[send-whatsapp] scheduleNextBatch falhou — fallback next_batch_at em 2 min')
        }
      }
    }
  } else if (remaining && remaining > 0) {
    // Nenhum 'pendente' mas há 'processando' — outra invocação ainda está rodando.
    // Não marcar concluída: a outra invocação vai finalizar quando terminar.
    // (remaining aqui = contagem de 'pendente' + 'processando')
  } else if (!step_id) {
    // Campanha regular (não-sequência): finalizar aqui
    const { data: finalCampaign } = await supabase
      .from('campaigns')
      .select('sent_count, failed_count, total_recipients')
      .eq('id', campaign_id)
      .single()

    await supabase.from('campaigns').update({
      status: 'concluida',
      completed_at: new Date().toISOString(),
    }).eq('id', campaign_id)

    await insertCompletionNotification(
      supabase,
      campaign,
      finalCampaign?.sent_count ?? campaign.sent_count + sent,
      finalCampaign?.failed_count ?? campaign.failed_count + failed,
      dispatcherName,
    )
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
    })
  } else if (step_id) {
    // Step de sequência com múltiplos lotes: último lote termina aqui.
    const { count: realSent } = await supabase
      .from('campaign_recipients')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .eq('step_id', step_id)
      .eq('status', 'enviado')

    await supabase.from('campaign_steps')
      .update({ status: 'completed', completed_at: new Date().toISOString(), total_sent: realSent ?? 0 })
      .eq('id', step_id)
      .eq('status', 'running')

    const { count: pendingOrRunning } = await supabase
      .from('campaign_steps')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .not('status', 'in', '("completed","skipped")')

    if (pendingOrRunning === 0) {
      await supabase.from('campaigns').update({
        status: 'concluida',
        completed_at: new Date().toISOString(),
      }).eq('id', campaign_id).eq('status', 'enviando')
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('sent_count, failed_count, total_recipients')
        .eq('id', campaign_id)
        .single()
      await insertCompletionNotification(
        supabase,
        campaign,
        finalCampaign?.sent_count ?? campaign.sent_count + sent,
        finalCampaign?.failed_count ?? campaign.failed_count + failed,
        dispatcherName,
      )
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
      })
    }
  }

  await logBatchSent(supabase, {
    campaignId: campaign_id, orgId: campaign.org_id, sent, failed, durationMs: Date.now() - batchStartedAt,
  })

  return new Response(JSON.stringify({ sent, failed, deduped: totalDedupedLegacy, remaining: pendingCount ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })

  } catch (err) {
    await reportToSentry(err, { functionName: 'send-whatsapp' })
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
