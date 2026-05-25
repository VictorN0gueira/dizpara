import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const EVOLUTION_API_URL = Deno.env.get('EVOLUTION_API_URL') ?? ''
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

type TriggerEventType =
  | 'lead_created'
  | 'lead_status_changed'
  | 'scheduled'
  | 'message_received'
  | 'form_submitted'
  | 'tag_added'

type TriggerActionType =
  | 'send_whatsapp'
  | 'send_email'
  | 'add_tag'
  | 'change_status'
  | 'remove_tag'
  | 'add_note'
  | 'send_webhook'
  | 'assign_to_group'
  | 'update_score'

interface TriggerAction {
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
}

interface Trigger {
  id: string
  org_id: string
  name: string
  event_type: TriggerEventType
  conditions: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
  actions: TriggerAction[]  // multi-action array (migration 053)
  enabled: boolean
  run_count: number
}

interface Lead {
  id: string
  org_id: string
  name: string
  phone: string | null
  email: string | null
  status: string
  tags: string[]
  custom_fields: Record<string, unknown>
  lead_score: number | null
  notes: string | null
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  // Somente chamadas internas com SERVICE_KEY são aceitas
  const authHeader = req.headers.get('Authorization')
  if (!authHeader || authHeader !== `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    let body: {
      event?: TriggerEventType
      lead_id?: string
      org_id?: string
      old_status?: string
      new_status?: string
      message_body?: string
      added_tag?: string    // para tag_added
      form_id?: string      // para form_submitted
      source?: string       // 'automation' = previne loops em tag_added → add_tag
      _depth?: number       // profundidade de recursão — proteção contra loops infinitos
    } = {}

    try { body = await req.json() } catch { /* cron call with no body */ }

    const { event: eventType, lead_id, org_id, old_status, new_status, message_body, added_tag, form_id, source, _depth } = body

    // Proteção de loop: abortar se a profundidade de recursão exceder o limite
    if ((_depth ?? 0) >= 3) {
      console.warn('[trigger-processor] profundidade máxima de recursão atingida — abortando')
      return new Response(JSON.stringify({ ok: true, aborted: 'max_depth' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (eventType && lead_id && org_id) {
      await processEventTriggers(supabase, { eventType, lead_id, org_id, old_status, new_status, message_body, added_tag, form_id, source, depth: _depth ?? 0 })
    } else {
      await processScheduledTriggers(supabase)
    }

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('trigger-processor error:', err)
    return new Response(JSON.stringify({ error: 'Erro interno' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})

async function processEventTriggers(
  supabase: ReturnType<typeof createClient>,
  ctx: {
    eventType: TriggerEventType
    lead_id: string
    org_id: string
    old_status?: string
    new_status?: string
    message_body?: string
    added_tag?: string
    form_id?: string
    source?: string
    depth: number
  },
) {
  const { data: triggers } = await supabase
    .from('triggers')
    .select('*')
    .eq('org_id', ctx.org_id)
    .eq('event_type', ctx.eventType)
    .eq('enabled', true)

  if (!triggers?.length) return

  const { data: lead } = await supabase
    .from('leads')
    .select('*')
    .eq('id', ctx.lead_id)
    .eq('org_id', ctx.org_id)
    .single()

  if (!lead) return

  for (const trigger of triggers as Trigger[]) {
    if (!matchesConditions(trigger.conditions, lead, ctx)) continue

    // Resolve lista de ações: usa array multi-ação se disponível, senão ação única legada
    const actionsToRun: TriggerAction[] = trigger.actions?.length > 0
      ? trigger.actions
      : [{ action_type: trigger.action_type, action_payload: trigger.action_payload }]

    let ranAny = false
    for (const action of actionsToRun) {
      // Previne loop: tag_added disparado por automação não executa add_tag novamente
      if (ctx.eventType === 'tag_added' && ctx.source === 'automation' && action.action_type === 'add_tag') continue
      await executeSingleAction(supabase, trigger, action, lead, ctx.message_body, ctx.depth)
      ranAny = true
    }

    if (ranAny) {
      await supabase
        .from('triggers')
        .update({ last_run_at: new Date().toISOString(), run_count: trigger.run_count + 1 })
        .eq('id', trigger.id)
    }
  }
}

async function processScheduledTriggers(supabase: ReturnType<typeof createClient>) {
  const { data: triggers } = await supabase
    .from('triggers')
    .select('*')
    .eq('event_type', 'scheduled')
    .eq('enabled', true)

  if (!triggers?.length) return

  const now = new Date()

  for (const trigger of triggers as Trigger[]) {
    const cond = trigger.conditions as { run_at?: string; repeat?: string; last_fired?: string }
    if (!cond.run_at) continue

    const runAt = new Date(cond.run_at)
    if (isNaN(runAt.getTime()) || runAt > now) continue

    if (cond.last_fired) {
      const lastFired = new Date(cond.last_fired)
      if (cond.repeat === 'daily' && now.getTime() - lastFired.getTime() < 23 * 60 * 60 * 1000) continue
      if (cond.repeat === 'weekly' && now.getTime() - lastFired.getTime() < 6.5 * 24 * 60 * 60 * 1000) continue
      if (!cond.repeat) continue
    }

    const { data: leads } = await supabase
      .from('leads')
      .select('*')
      .eq('org_id', trigger.org_id)

    const actionsToRun: TriggerAction[] = trigger.actions?.length > 0
      ? trigger.actions
      : [{ action_type: trigger.action_type, action_payload: trigger.action_payload }]

    let executionCount = 0
    for (const lead of (leads ?? []) as Lead[]) {
      for (const action of actionsToRun) {
        await executeSingleAction(supabase, trigger, action, lead, undefined)
      }
      executionCount++
    }

    const condUpdate = { ...cond, last_fired: now.toISOString() }
    const runCountUpdate = {
      conditions: condUpdate,
      last_run_at: now.toISOString(),
      run_count: trigger.run_count + executionCount,
    }
    if (!cond.repeat) {
      await supabase.from('triggers').update({ ...runCountUpdate, enabled: false }).eq('id', trigger.id)
    } else {
      await supabase.from('triggers').update(runCountUpdate).eq('id', trigger.id)
    }
  }
}

function matchesConditions(
  conditions: Record<string, unknown>,
  lead: Lead,
  ctx: {
    old_status?: string
    new_status?: string
    message_body?: string
    added_tag?: string
    form_id?: string
  },
): boolean {
  // Condições de lead_status_changed
  if (conditions.from_status && conditions.from_status !== ctx.old_status) return false
  if (conditions.to_status && conditions.to_status !== ctx.new_status) return false

  // Filtro de tag no lead (genérico — aplica em todos os eventos)
  if (conditions.tag_contains) {
    if (!lead.tags.includes(conditions.tag_contains as string)) return false
  }

  // Condição específica de tag_added: qual tag foi adicionada
  if (conditions.tag && ctx.added_tag !== undefined) {
    if (conditions.tag !== ctx.added_tag) return false
  }

  // Condição de form_submitted: qual formulário
  if (conditions.form_id && ctx.form_id !== undefined) {
    if (conditions.form_id !== ctx.form_id) return false
  }

  return true
}

async function executeSingleAction(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  action: TriggerAction,
  lead: Lead,
  message_body?: string,
  depth = 0,
): Promise<void> {
  // Adapta funções legadas que recebem trigger: injeta action_type/action_payload no objeto
  const triggerWithAction: Trigger = { ...trigger, action_type: action.action_type, action_payload: action.action_payload }
  try {
    switch (action.action_type) {
      case 'send_whatsapp':
        await actionSendWhatsApp(supabase, triggerWithAction, lead, message_body)
        break
      case 'send_email':
        await actionSendEmail(supabase, triggerWithAction, lead)
        break
      case 'add_tag':
        await actionAddTag(supabase, triggerWithAction, lead, depth)
        break
      case 'change_status':
        await actionChangeStatus(supabase, triggerWithAction, lead, depth)
        break
      case 'remove_tag':
        await actionRemoveTag(supabase, triggerWithAction, lead)
        break
      case 'add_note':
        await actionAddNote(supabase, triggerWithAction, lead)
        break
      case 'send_webhook':
        await actionSendWebhook(triggerWithAction, lead)
        break
      case 'assign_to_group':
        await actionAssignToGroup(supabase, triggerWithAction, lead)
        break
      case 'update_score':
        await actionUpdateScore(supabase, triggerWithAction, lead)
        break
    }
  } catch (err) {
    console.error(`trigger ${trigger.id} action ${action.action_type} failed:`, err)
  }
}

// ── Ações existentes ──────────────────────────────────────────────────────────

async function actionSendWhatsApp(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
) {
  if (!lead.phone) return

  const payload = trigger.action_payload as {
    instance_id?: string
    message?: string
  }

  const template = payload.message ?? ''
  const message = interpolateVars(
    template.replace(/\{mensagem\}/gi, escapeReplacement(message_body ?? '')),
    lead,
  )

  const { data: instance } = await supabase
    .from('whatsapp_instances')
    .select('evolution_url, evolution_key, instance_name')
    .eq('id', payload.instance_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!instance) return

  const phone = lead.phone.replace(/\D/g, '')
  const evoUrl = instance.evolution_url || EVOLUTION_API_URL
  const apiKey = instance.evolution_key || EVO_KEY

  await fetch(`${evoUrl}/message/sendText/${instance.instance_name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: apiKey,
    },
    body: JSON.stringify({ number: phone, textMessage: { text: message } }),
    signal: AbortSignal.timeout(15_000),
  })
}

async function actionSendEmail(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  if (!lead.email) return

  const payload = trigger.action_payload as {
    email_config_id?: string
    subject?: string
    message?: string
    body?: string
  }

  if (!payload.email_config_id) return

  const { data: config } = await supabase
    .from('email_configs')
    .select('smtp_host, smtp_port, smtp_user, smtp_password, from_name, from_email')
    .eq('id', payload.email_config_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!config?.smtp_host) return

  const transporter = nodemailer.createTransport({
    host: config.smtp_host,
    port: config.smtp_port ?? 587,
    secure: (config.smtp_port ?? 587) === 465,
    auth: { user: config.smtp_user, pass: config.smtp_password },
  })

  const subject = interpolateVars(payload.subject ?? '', lead)
  const text = interpolateVars(payload.message ?? payload.body ?? '', lead)

  await transporter.sendMail({
    from: `"${config.from_name}" <${config.from_email}>`,
    to: lead.email,
    subject,
    text,
    html: `<p>${text.replace(/\n/g, '<br/>')}</p>`,
  })
}

async function actionAddTag(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  depth = 0,
) {
  const payload = trigger.action_payload as { tag?: string }
  if (!payload.tag) return

  const tagToAdd = payload.tag.trim()
  if (!tagToAdd) return

  // Só atualiza se a tag ainda não existe
  if (lead.tags.includes(tagToAdd)) return

  const newTags = [...lead.tags, tagToAdd]
  await supabase.from('leads').update({ tags: newTags }).eq('id', lead.id).eq('org_id', lead.org_id)

  // Dispara evento tag_added para outros gatilhos encadeados (depth propagado para proteção de loop)
  fireEventAsync({
    event: 'tag_added',
    lead_id: lead.id,
    org_id: lead.org_id,
    added_tag: tagToAdd,
    source: 'automation',
  }, depth)
}

const VALID_LEAD_STATUSES = ['novo', 'em_contato', 'convertido', 'descartado'] as const

async function actionChangeStatus(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  depth = 0,
) {
  const payload = trigger.action_payload as { status?: string }
  if (!payload.status) return

  if (!(VALID_LEAD_STATUSES as readonly string[]).includes(payload.status)) {
    console.error(`trigger ${trigger.id}: invalid status value "${payload.status}"`)
    return
  }

  const oldStatus = lead.status
  await supabase.from('leads').update({ status: payload.status }).eq('id', lead.id)
    .eq('org_id', lead.org_id)

  // Cascateia lead_status_changed para outros gatilhos encadeados
  fireEventAsync({
    event: 'lead_status_changed',
    lead_id: lead.id,
    org_id: lead.org_id,
    old_status: oldStatus,
    new_status: payload.status,
  }, depth)
}

// ── Novas ações ───────────────────────────────────────────────────────────────

async function actionRemoveTag(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { tag?: string }
  if (!payload.tag?.trim()) return

  const tagToRemove = payload.tag.trim()
  const newTags = lead.tags.filter(t => t !== tagToRemove)

  if (newTags.length === lead.tags.length) return // Tag não existia — sem alteração

  await supabase.from('leads').update({ tags: newTags }).eq('id', lead.id).eq('org_id', lead.org_id)
}

async function actionAddNote(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { note?: string }
  if (!payload.note?.trim()) return

  const noteText = interpolateVars(payload.note.trim(), lead)
  const now = new Date()
  const timestamp = now.toLocaleDateString('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  const entry = `[${timestamp}] ${noteText}`
  const existing = (lead.notes ?? '').trim()
  const updatedNotes = existing ? `${existing}\n${entry}` : entry

  await supabase.from('leads').update({ notes: updatedNotes }).eq('id', lead.id).eq('org_id', lead.org_id)
}

async function actionSendWebhook(
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { url?: string }
  if (!payload.url?.trim()) return

  // Valida URL — aceita apenas http/https externos
  let urlObj: URL
  try { urlObj = new URL(payload.url.trim()) } catch { return }
  if (!['http:', 'https:'].includes(urlObj.protocol)) return

  // Bloqueia alvos internos (SSRF)
  const h = urlObj.hostname.toLowerCase()
  if (
    h === 'localhost' || h === '0.0.0.0' || h === '::1' ||
    /^127\./.test(h) || /^10\./.test(h) ||
    /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === '169.254.169.254' // AWS metadata
  ) {
    console.warn(`trigger ${trigger.id}: webhook SSRF bloqueado — ${payload.url}`)
    return
  }

  const body = {
    event: trigger.event_type,
    trigger_id: trigger.id,
    trigger_name: trigger.name,
    lead: {
      id: lead.id,
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      status: lead.status,
      tags: lead.tags,
      lead_score: lead.lead_score,
    },
    timestamp: new Date().toISOString(),
  }

  const res = await fetch(urlObj.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })

  if (!res.ok) {
    console.error(`trigger ${trigger.id}: webhook retornou ${res.status} para ${payload.url}`)
  }
}

async function actionAssignToGroup(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { group_id?: string }
  if (!payload.group_id) return

  // Verifica se o grupo pertence à mesma org (evita cross-org)
  const { data: group } = await supabase
    .from('lead_groups')
    .select('id')
    .eq('id', payload.group_id)
    .eq('org_id', trigger.org_id)
    .maybeSingle()

  if (!group) return

  await supabase.from('lead_group_members').upsert(
    { group_id: payload.group_id, lead_id: lead.id, org_id: lead.org_id },
    { onConflict: 'group_id,lead_id', ignoreDuplicates: true },
  )
}

async function actionUpdateScore(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { operation?: string; value?: string }
  if (!payload.operation || payload.value === undefined) return

  const delta = parseInt(payload.value, 10)
  if (isNaN(delta)) return

  const current = lead.lead_score ?? 50
  let newScore: number

  switch (payload.operation) {
    case 'set':
      newScore = Math.max(0, Math.min(100, delta))
      break
    case 'increment':
      newScore = Math.max(0, Math.min(100, current + Math.abs(delta)))
      break
    case 'decrement':
      newScore = Math.max(0, Math.min(100, current - Math.abs(delta)))
      break
    default:
      return
  }

  await supabase.from('leads').update({ lead_score: newScore }).eq('id', lead.id).eq('org_id', lead.org_id)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Dispara evento encadeado com proteção de profundidade para evitar loops infinitos.
// depth começa em 0 e é incrementado a cada chamada recursiva — máximo 3 níveis.
function fireEventAsync(payload: Record<string, unknown>, depth = 0) {
  const MAX_DEPTH = 3
  if (depth >= MAX_DEPTH) {
    console.warn('[trigger-processor] fireEventAsync: profundidade máxima atingida, loop detectado — abortando')
    return
  }
  fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    },
    body: JSON.stringify({ ...payload, _depth: depth + 1 }),
    signal: AbortSignal.timeout(30_000),
  }).catch(e => console.error('fireEventAsync failed:', e))
}

function escapeReplacement(s: string | null | undefined): string {
  return (s ?? '').replace(/\$/g, '$$$$')
}

function interpolateVars(template: string, lead: Lead): string {
  return template
    .replace(/\{nome\}/gi, escapeReplacement(lead.name))
    .replace(/\{email\}/gi, escapeReplacement(lead.email))
    .replace(/\{telefone\}/gi, escapeReplacement(lead.phone))
    .replace(/\{status\}/gi, escapeReplacement(lead.status))
    .replace(/\{score\}/gi, escapeReplacement(String(lead.lead_score ?? '')))
    .replace(/\{tags\}/gi, escapeReplacement(lead.tags.join(', ')))
}
