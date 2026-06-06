import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_TOKEN || internalToken !== INTERNAL_TOKEN) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  try {
    const { data: readySteps, error: stepsError } = await supabase.rpc('get_ready_sequence_steps')
    if (stepsError) throw stepsError

    let advanced = 0
    for (const step of (readySteps ?? []) as Array<{
      id: string; campaign_id: string; org_id: string
      step_order: number; channel: string; delay_condition: string
    }>) {
      await processStep(supabase, step)
      advanced++
    }

    return new Response(JSON.stringify({ advanced }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[advance-sequence]', err)
    return new Response(JSON.stringify({ error: 'Erro ao avançar sequência' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})

// deno-lint-ignore no-explicit-any
async function processStep(supabase: any, step: {
  id: string; campaign_id: string; org_id: string
  step_order: number; channel: string; delay_condition: string
}) {
  await supabase.from('campaign_steps')
    .update({ status: 'running', started_at: new Date().toISOString() })
    .eq('id', step.id)

  const { data: allRecipients } = await supabase
    .from('campaign_recipients')
    .select('lead_id, status')
    .eq('campaign_id', step.campaign_id)
    .is('step_id', null)

  if (!allRecipients?.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped' }).eq('id', step.id)
    return
  }

  let eligibleLeadIds: string[] = []

  if (step.delay_condition === 'always') {
    eligibleLeadIds = allRecipients.map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_opened') {
    eligibleLeadIds = allRecipients
      .filter((r: { status: string }) => !['abriu', 'clicou'].includes(r.status))
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_clicked') {
    eligibleLeadIds = allRecipients
      .filter((r: { status: string }) => r.status !== 'clicou')
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_replied') {
    const { data: replies } = await supabase
      .from('whatsapp_messages')
      .select('lead_id')
      .eq('org_id', step.org_id)
      .eq('direction', 'inbound')
      .in('lead_id', allRecipients.map((r: { lead_id: string }) => r.lead_id))
    const repliedIds = new Set((replies ?? []).map((r: { lead_id: string }) => r.lead_id))
    eligibleLeadIds = allRecipients
      .filter((r: { lead_id: string }) => !repliedIds.has(r.lead_id))
      .map((r: { lead_id: string }) => r.lead_id)
  }

  if (!eligibleLeadIds.length) {
    await supabase.from('campaign_steps')
      .update({ status: 'skipped', completed_at: new Date().toISOString() })
      .eq('id', step.id)
    return
  }

  const newRecipients = eligibleLeadIds.map((leadId: string) => ({
    campaign_id: step.campaign_id,
    lead_id: leadId,
    step_id: step.id,
    status: 'pendente',
  }))

  const { error: insertError } = await supabase.from('campaign_recipients').insert(newRecipients)

  if (insertError) {
    console.error('[advance-sequence] erro ao inserir recipients:', insertError)
    await supabase.from('campaign_steps').update({ status: 'pending' }).eq('id', step.id)
    return
  }

  const fnName = step.channel === 'email' ? 'send-email' : 'send-whatsapp'
  const { error: invokeError } = await supabase.functions.invoke(fnName, {
    body: { campaign_id: step.campaign_id, step_id: step.id },
  })

  if (invokeError) {
    console.error(`[advance-sequence] invoke ${fnName} falhou:`, invokeError)
    // Reverte para pending: os recipients já foram inseridos e podem ser
    // reenviados na próxima execução do cron sem duplicação (step_id já existe).
    await supabase.from('campaign_steps')
      .update({ status: 'pending', started_at: null })
      .eq('id', step.id)
    return
  }

  await supabase.from('campaign_steps')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      total_sent: eligibleLeadIds.length,
    })
    .eq('id', step.id)
}
