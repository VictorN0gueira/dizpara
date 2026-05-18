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

type TriggerEventType = 'lead_created' | 'lead_status_changed' | 'scheduled' | 'message_received'
type TriggerActionType = 'send_whatsapp' | 'send_email' | 'add_tag' | 'change_status'

interface Trigger {
  id: string
  org_id: string
  name: string
  event_type: TriggerEventType
  conditions: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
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

    // Payload can carry event context (from webhook) or be empty (cron mode)
    let body: {
      event?: TriggerEventType
      lead_id?: string
      org_id?: string
      old_status?: string
      new_status?: string
      message_body?: string
    } = {}

    try { body = await req.json() } catch { /* cron call with no body */ }

    const { event: eventType, lead_id, org_id, old_status, new_status, message_body } = body

    if (eventType && lead_id && org_id) {
      // Event-driven: process matching triggers for this specific event + org
      await processEventTriggers(supabase, { eventType, lead_id, org_id, old_status, new_status, message_body })
    } else {
      // Cron mode: process all enabled "scheduled" triggers across all orgs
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
  ctx: { eventType: TriggerEventType; lead_id: string; org_id: string; old_status?: string; new_status?: string; message_body?: string },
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
    await executeAction(supabase, trigger, lead, ctx.message_body)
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
    if (isNaN(runAt.getTime()) || runAt > now) continue // not yet or invalid date

    // Avoid re-firing within same day for non-repeating triggers
    if (cond.last_fired) {
      const lastFired = new Date(cond.last_fired)
      if (cond.repeat === 'daily' && now.getTime() - lastFired.getTime() < 23 * 60 * 60 * 1000) continue
      if (cond.repeat === 'weekly' && now.getTime() - lastFired.getTime() < 6.5 * 24 * 60 * 60 * 1000) continue
      if (!cond.repeat) continue // one-time trigger already fired
    }

    // Fetch leads for this org to act upon
    const { data: leads } = await supabase
      .from('leads')
      .select('*')
      .eq('org_id', trigger.org_id)

    let executionCount = 0
    for (const lead of (leads ?? []) as Lead[]) {
      const ok = await executeAction(supabase, trigger, lead, undefined, true)
      if (ok) executionCount++
    }

    // Mark last_fired, update run_count once with the full count, disable if one-time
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
  ctx: { old_status?: string; new_status?: string; message_body?: string },
): boolean {
  // from_status / to_status conditions for lead_status_changed
  if (conditions.from_status && conditions.from_status !== ctx.old_status) return false
  if (conditions.to_status && conditions.to_status !== ctx.new_status) return false

  // tag_contains condition
  if (conditions.tag_contains) {
    if (!lead.tags.includes(conditions.tag_contains as string)) return false
  }

  return true
}

async function executeAction(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
  message_body?: string,
  skipRunCountUpdate = false,
): Promise<boolean> {
  try {
    switch (trigger.action_type) {
      case 'send_whatsapp':
        await actionSendWhatsApp(supabase, trigger, lead, message_body)
        break
      case 'send_email':
        await actionSendEmail(supabase, trigger, lead)
        break
      case 'add_tag':
        await actionAddTag(supabase, trigger, lead)
        break
      case 'change_status':
        await actionChangeStatus(supabase, trigger, lead)
        break
    }

    if (!skipRunCountUpdate) {
      await supabase
        .from('triggers')
        .update({ last_run_at: new Date().toISOString(), run_count: trigger.run_count + 1 })
        .eq('id', trigger.id)
    }

    return true
  } catch (err) {
    console.error(`trigger ${trigger.id} action failed:`, err)
    return false
  }
}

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

  // Fetch WhatsApp instance credentials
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
) {
  const payload = trigger.action_payload as { tag?: string }
  if (!payload.tag) return

  const newTags = Array.from(new Set([...lead.tags, payload.tag]))
  await supabase.from('leads').update({ tags: newTags }).eq('id', lead.id).eq('org_id', lead.org_id)
}

const VALID_LEAD_STATUSES = ['novo', 'em_contato', 'convertido', 'descartado'] as const

async function actionChangeStatus(
  supabase: ReturnType<typeof createClient>,
  trigger: Trigger,
  lead: Lead,
) {
  const payload = trigger.action_payload as { status?: string }
  if (!payload.status) return

  if (!(VALID_LEAD_STATUSES as readonly string[]).includes(payload.status)) {
    console.error(`trigger ${trigger.id}: invalid status value "${payload.status}"`)
    return
  }

  await supabase.from('leads').update({ status: payload.status }).eq('id', lead.id)
    .eq('org_id', lead.org_id)
}

// Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement
function escapeReplacement(s: string | null | undefined): string {
  return (s ?? '').replace(/\$/g, '$$$$')
}

function interpolateVars(template: string, lead: Lead): string {
  return template
    .replace(/\{nome\}/gi, escapeReplacement(lead.name))
    .replace(/\{email\}/gi, escapeReplacement(lead.email))
    .replace(/\{telefone\}/gi, escapeReplacement(lead.phone))
    .replace(/\{status\}/gi, escapeReplacement(lead.status))
}
