import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logCampaignEvent } from '../_shared/campaign-events.ts'
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'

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
    await reportToSentry(err, { functionName: 'advance-sequence' })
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
  // Marcar como running atomicamente com guarda de status — se outra invocação
  // concurrent já pegou o step, o UPDATE não retorna linhas e abortamos.
  const { data: claimed, error: runningErr } = await supabase.from('campaign_steps')
    .update({ status: 'running', started_at: new Date().toISOString() })
    .eq('id', step.id)
    .eq('status', 'pending')
    .select('id')
  if (runningErr) {
    console.error('[advance-sequence] falha ao marcar step como running:', runningErr)
    return
  }
  if (!claimed?.length) {
    // Step já foi pego por invocação concorrente — ignorar
    return
  }

  await logCampaignEvent(supabase, {
    campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_started',
    metadata: { step_order: step.step_order },
  })

  // LIMIT: protege contra OOM em campanhas grandes (service_role ignora o default de 1000 do PostgREST)
  const { data: allRecipients } = await supabase
    .from('campaign_recipients')
    .select('lead_id, status')
    .eq('campaign_id', step.campaign_id)
    .is('step_id', null)
    .limit(5000)

  if (!allRecipients?.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped', completed_at: new Date().toISOString() }).eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_recipients' },
    })
    return
  }

  let eligibleLeadIds: string[] = []

  if (step.delay_condition === 'always') {
    eligibleLeadIds = allRecipients.map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_opened') {
    // Buscar recipients do step ANTERIOR que já abriram ou clicaram.
    // Os recipients raiz (step_id IS NULL) nunca recebem status 'abriu'/'clicou' —
    // esses status são gravados apenas nos recipients de step pelo webhook de tracking.
    const { data: prevStep } = await supabase
      .from('campaign_steps')
      .select('id')
      .eq('campaign_id', step.campaign_id)
      .eq('step_order', step.step_order - 1)
      .single()
    let openedOrClickedIds = new Set<string>()
    if (prevStep?.id) {
      const { data: engaged } = await supabase
        .from('campaign_recipients')
        .select('lead_id')
        .eq('campaign_id', step.campaign_id)
        .eq('step_id', prevStep.id)
        .in('status', ['abriu', 'clicou'])
      openedOrClickedIds = new Set((engaged ?? []).map((r: { lead_id: string }) => r.lead_id))
    }
    eligibleLeadIds = allRecipients
      .filter((r: { lead_id: string }) => !openedOrClickedIds.has(r.lead_id))
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_clicked') {
    const { data: prevStep } = await supabase
      .from('campaign_steps')
      .select('id')
      .eq('campaign_id', step.campaign_id)
      .eq('step_order', step.step_order - 1)
      .single()
    let clickedIds = new Set<string>()
    if (prevStep?.id) {
      const { data: clicked } = await supabase
        .from('campaign_recipients')
        .select('lead_id')
        .eq('campaign_id', step.campaign_id)
        .eq('step_id', prevStep.id)
        .eq('status', 'clicou')
      clickedIds = new Set((clicked ?? []).map((r: { lead_id: string }) => r.lead_id))
    }
    eligibleLeadIds = allRecipients
      .filter((r: { lead_id: string }) => !clickedIds.has(r.lead_id))
      .map((r: { lead_id: string }) => r.lead_id)
  } else if (step.delay_condition === 'if_not_replied') {
    let cutoffDate: string
    if (step.step_order <= 1) {
      // Para o primeiro step, usar created_at da campanha — epoch excluiria leads que responderam anos atrás
      const { data: campaignRow } = await supabase
        .from('campaigns').select('created_at').eq('id', step.campaign_id).single()
      cutoffDate = campaignRow?.created_at ?? new Date().toISOString()
    } else {
      const { data: prevStep } = await supabase
        .from('campaign_steps')
        .select('completed_at')
        .eq('campaign_id', step.campaign_id)
        .eq('step_order', step.step_order - 1)
        .single()
      cutoffDate = prevStep?.completed_at ?? new Date().toISOString()
    }
    const { data: replies } = await supabase
      .from('whatsapp_messages')
      .select('lead_id')
      .eq('org_id', step.org_id)
      .eq('direction', 'inbound')
      .gte('sent_at', cutoffDate)
      .in('lead_id', allRecipients.map((r: { lead_id: string }) => r.lead_id))
      .limit(5000)
    const repliedIds = new Set((replies ?? []).map((r: { lead_id: string }) => r.lead_id))
    eligibleLeadIds = allRecipients
      .filter((r: { lead_id: string }) => !repliedIds.has(r.lead_id))
      .map((r: { lead_id: string }) => r.lead_id)
  }

  if (!eligibleLeadIds.length) {
    await supabase.from('campaign_steps')
      .update({ status: 'skipped', completed_at: new Date().toISOString() })
      .eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_eligible_leads', delay_condition: step.delay_condition },
    })
    return
  }

  const newRecipients = eligibleLeadIds.map((leadId: string) => ({
    campaign_id: step.campaign_id,
    lead_id: leadId,
    step_id: step.id,
    status: 'pendente',
  }))

  // upsert com ignoreDuplicates evita erros se o step for reprocessado após um crash
  const { error: insertError } = await supabase.from('campaign_recipients').upsert(newRecipients, {
    onConflict: 'campaign_id,lead_id,step_id',
    ignoreDuplicates: true,
  })

  if (insertError) {
    console.error('[advance-sequence] erro ao inserir recipients:', insertError)
    await supabase.from('campaign_steps').update({ status: 'pending', started_at: null }).eq('id', step.id)
    return
  }

  const fnName = step.channel === 'email' ? 'send-email' : 'send-whatsapp'
  const { error: invokeError } = await supabase.functions.invoke(fnName, {
    body: { campaign_id: step.campaign_id, step_id: step.id },
  })

  if (invokeError) {
    console.error(`[advance-sequence] invoke ${fnName} falhou:`, invokeError)
    // Limpa recipients inseridos para evitar orphans — upsert garantiu idempotência
    await supabase.from('campaign_recipients')
      .delete()
      .eq('campaign_id', step.campaign_id)
      .eq('step_id', step.id)
      .in('status', ['pendente', 'processando'])

    // Controle de retentativas: após MAX_STEP_RETRIES falhas consecutivas o step
    // é marcado como 'error' e o usuário é notificado. Entre tentativas volta para
    // 'pending' para que o próximo tick do cron tente novamente.
    const MAX_STEP_RETRIES = 3
    const { data: stepRow } = await supabase
      .from('campaign_steps').select('retry_count').eq('id', step.id).single()
    const newRetryCount = ((stepRow?.retry_count ?? 0) as number) + 1

    if (newRetryCount >= MAX_STEP_RETRIES) {
      await supabase.from('campaign_steps')
        .update({ status: 'error', started_at: null, retry_count: newRetryCount })
        .eq('id', step.id)
      const { data: campaignInfo } = await supabase
        .from('campaigns').select('name, org_id').eq('id', step.campaign_id).single()
      if (campaignInfo) {
        await supabase.from('notifications').insert({
          org_id: campaignInfo.org_id,
          title: `Erro na campanha "${campaignInfo.name}"`,
          body: `O passo ${step.step_order} da sequência falhou ${MAX_STEP_RETRIES} vezes seguidas e foi interrompido. Verifique as conexões de WhatsApp/e-mail em Conexões e retome a campanha.`,
          type: 'error',
          link: `/campaigns/${step.campaign_id}`,
        })
      }
      await logCampaignEvent(supabase, {
        campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_failed', severity: 'error',
        metadata: { step_order: step.step_order, retry_count: newRetryCount, error: invokeError.message },
      })
      console.error(`[advance-sequence] step ${step.id} marcado como error após ${MAX_STEP_RETRIES} tentativas`)
    } else {
      await supabase.from('campaign_steps')
        .update({ status: 'pending', started_at: null, retry_count: newRetryCount })
        .eq('id', step.id)
      console.log(`[advance-sequence] step ${step.id} retry_count=${newRetryCount}/${MAX_STEP_RETRIES} — voltando para pending`)
    }
    return
  }

  // Só marcar 'completed' se todos os recipients já foram processados no primeiro lote.
  // Para campanhas com >BATCH_SIZE leads, o sender ainda está processando em background
  // via scheduleNextBatch — nesse caso o próprio sender marcará o step quando terminar.
  const { count: stillPending } = await supabase
    .from('campaign_recipients')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', step.campaign_id)
    .eq('step_id', step.id)
    .in('status', ['pendente', 'processando'])

  if (!stillPending || stillPending === 0) {
    const { count: realSent } = await supabase
      .from('campaign_recipients')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', step.campaign_id)
      .eq('step_id', step.id)
      .eq('status', 'enviado')

    await supabase.from('campaign_steps')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        total_sent: realSent ?? 0,
      })
      .eq('id', step.id)
      .eq('status', 'running')

    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_completed', severity: 'success',
      metadata: { step_order: step.step_order, total_sent: realSent ?? 0 },
    })

    // Verificar se todos os steps foram finalizados
    const { count: pendingOrRunning } = await supabase
      .from('campaign_steps')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', step.campaign_id)
      .not('status', 'in', '("completed","skipped")')

    if (pendingOrRunning === 0) {
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients, started_at')
        .eq('id', step.campaign_id)
        .single()
      await supabase.from('campaigns').update({
        status: 'concluida',
        completed_at: new Date().toISOString(),
      }).eq('id', step.campaign_id).eq('status', 'enviando')
      await logCampaignEvent(supabase, {
        campaignId: step.campaign_id, orgId: step.org_id, eventType: 'campaign_completed', severity: 'success',
      })
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: buildCompletionMessageBody({
            sent: totalSent, total: totalRecipients, failed: totalFailed,
            startedAt: finalCampaign.started_at, dispatcherName: null, unit: 'envios',
            prefix: 'Sequência concluída',
          }),
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${step.campaign_id}`,
        })
      }
    }
  }
  // Se ainda há pendentes, o sender marcará o step como 'completed' ao terminar o último lote
}
