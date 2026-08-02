import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logCampaignEvent } from '../_shared/campaign-events.ts'
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
import { logError } from '../_shared/log-error.ts'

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
    await logError(supabase, { functionName: 'advance-sequence', error: err })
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

  // LIMIT: protege contra OOM em campanhas grandes (service_role ignora o default de 1000 do PostgREST).
  // { count: 'exact' } reflete o total real que bate no filtro, antes do LIMIT
  // — usado abaixo só pra avisar quando o corte descarta recipients de verdade
  // (Fase 2.7 da auditoria: antes o corte era inteiramente silencioso).
  const RECIPIENTS_LIMIT = 5000
  // Fase 11.5 (MÉDIO): sem ORDER BY, o corte em RECIPIENTS_LIMIT é uma ordem
  // arbitrária do Postgres — um retry do mesmo step podia truncar um
  // conjunto DIFERENTE de recipients da vez anterior, em vez de sempre os
  // mesmos "primeiros" de forma determinística.
  const { data: allRecipients, count: totalRecipientsCount } = await supabase
    .from('campaign_recipients')
    .select('lead_id, status, recipient_type, group_jid, group_name', { count: 'exact' })
    .eq('campaign_id', step.campaign_id)
    .is('step_id', null)
    .order('id')
    .limit(RECIPIENTS_LIMIT)

  if ((totalRecipientsCount ?? 0) > RECIPIENTS_LIMIT) {
    console.warn(`[advance-sequence] step ${step.id}: ${totalRecipientsCount} recipients na raiz, só os ${RECIPIENTS_LIMIT} primeiros avançam pra este step`)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_recipients_truncated', severity: 'warning',
      metadata: { step_order: step.step_order, total: totalRecipientsCount, limit: RECIPIENTS_LIMIT },
    })
    await supabase.from('notifications').insert({
      org_id: step.org_id,
      title: `Sequência com mais de ${RECIPIENTS_LIMIT} leads — parte não avança automaticamente`,
      body: `Esta campanha tem ${totalRecipientsCount} destinatários. Por limite técnico, o passo ${step.step_order} da sequência processa só os primeiros ${RECIPIENTS_LIMIT}; o restante não recebe este passo. Fale com o suporte se precisar processar todos.`,
      type: 'warning',
      link: `/campaigns/${step.campaign_id}`,
    })
  }

  if (!allRecipients?.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped', completed_at: new Date().toISOString() }).eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_recipients' },
    })
    return
  }

  type RecipientRow = { lead_id: string | null; status: string; recipient_type: 'lead' | 'wa_group'; group_jid: string | null; group_name: string | null }

  // Grupo de WhatsApp nunca gera sinal de engajamento individual (não abre/clica
  // e-mail — não tem e-mail; não fica marcado como "respondeu" — whatsapp-webhook
  // descarta mensagem de grupo antes de gravar qualquer replied_at/whatsapp_messages
  // com lead_id). Nenhuma condição de avanço (if_not_opened/if_not_clicked/
  // if_not_replied) tem como avaliar um grupo — grupo sempre avança só por tempo
  // (delay_hours), igual 'always', independente do delay_condition configurado no step.
  const leadRows = (allRecipients as RecipientRow[]).filter(r => r.recipient_type === 'lead')
  const groupRows = (allRecipients as RecipientRow[]).filter(r => r.recipient_type === 'wa_group')

  let eligibleLeadIds: string[] = []

  if (step.delay_condition === 'always') {
    eligibleLeadIds = leadRows.map(r => r.lead_id as string)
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
        .eq('recipient_type', 'lead')
        .in('status', ['abriu', 'clicou'])
      openedOrClickedIds = new Set((engaged ?? []).map((r: { lead_id: string }) => r.lead_id))
    }
    eligibleLeadIds = leadRows
      .filter(r => !openedOrClickedIds.has(r.lead_id as string))
      .map(r => r.lead_id as string)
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
        .eq('recipient_type', 'lead')
        .eq('status', 'clicou')
      clickedIds = new Set((clicked ?? []).map((r: { lead_id: string }) => r.lead_id))
    }
    eligibleLeadIds = leadRows
      .filter(r => !clickedIds.has(r.lead_id as string))
      .map(r => r.lead_id as string)
  } else if (step.delay_condition === 'if_not_replied') {
    // Fase 11.5 (MÉDIO): esta condição só faz sentido pra WhatsApp — a
    // consulta abaixo checa `whatsapp_messages`, que não tem NENHUMA relação
    // com resposta de e-mail. Num step de e-mail isso não é só "sempre
    // elegível por engano" — é pior: se o lead JÁ respondeu por WhatsApp em
    // outra campanha/canal, ele seria incorretamente excluído do step de
    // e-mail por uma resposta que não tem nada a ver com este e-mail. Sem
    // rastreamento de resposta de e-mail nesta plataforma, a condição correta
    // pra canal e-mail é se comportar como 'always' (não há sinal confiável
    // pra filtrar por aqui).
    if (step.channel !== 'whatsapp') {
      eligibleLeadIds = leadRows.map(r => r.lead_id as string)
    } else {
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
      const leadIdsForReplyCheck = leadRows.map(r => r.lead_id as string)
      let repliedIds = new Set<string>()
      if (leadIdsForReplyCheck.length > 0) {
        const { data: replies } = await supabase
          .from('whatsapp_messages')
          .select('lead_id')
          .eq('org_id', step.org_id)
          .eq('direction', 'inbound')
          .gte('sent_at', cutoffDate)
          .in('lead_id', leadIdsForReplyCheck)
          .limit(5000)
        repliedIds = new Set((replies ?? []).map((r: { lead_id: string }) => r.lead_id))
      }
      eligibleLeadIds = leadRows
        .filter(r => !repliedIds.has(r.lead_id as string))
        .map(r => r.lead_id as string)
    }
  }

  // Fase 11.5 (MÉDIO): grupos de WhatsApp não têm e-mail — um step de e-mail
  // que herdasse recipients de grupo da raiz da campanha os inseria como
  // destinatários de e-mail de qualquer forma (send-email então falha ou
  // ignora silenciosamente, inflando total_recipients sem nunca completar).
  const eligibleGroups = step.channel === 'whatsapp'
    ? groupRows.map(r => ({ group_jid: r.group_jid as string, group_name: r.group_name }))
    : []

  if (!eligibleLeadIds.length && !eligibleGroups.length) {
    await supabase.from('campaign_steps')
      .update({ status: 'skipped', completed_at: new Date().toISOString() })
      .eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_eligible_leads', delay_condition: step.delay_condition },
    })
    return
  }

  const newLeadRecipients = eligibleLeadIds.map((leadId: string) => ({
    campaign_id: step.campaign_id,
    lead_id: leadId,
    step_id: step.id,
    status: 'pendente',
  }))
  const newGroupRecipients = eligibleGroups.map(g => ({
    campaign_id: step.campaign_id,
    recipient_type: 'wa_group' as const,
    group_jid: g.group_jid,
    group_name: g.group_name,
    lead_id: null,
    step_id: step.id,
    status: 'pendente',
  }))

  // upsert com ignoreDuplicates evita erros se o step for reprocessado após um crash.
  // Lead e grupo usam conflict targets diferentes (migrations 125 e 273) porque
  // são constraints regulares separadas — group_jid é NULL em toda linha de lead
  // (nunca colide) e lead_id é NULL em toda linha de grupo (idem), então cada
  // upsert só pode enxergar/colidir com linhas do seu próprio tipo.
  // Fase 26.1 (ALTO): total_recipients nunca era incrementado quando novos
  // leads elegíveis entravam num step já em andamento — só existe o
  // decremento (trigger BEFORE DELETE, migration 067/383). .select('id')
  // no upsert devolve só as linhas REALMENTE inseridas (duplicatas via
  // ignoreDuplicates são puladas, não retornadas) — incrementa pelo que de
  // fato entrou, nunca pelo tamanho do array tentado.
  let newlyInsertedCount = 0
  if (newLeadRecipients.length > 0) {
    const { data: insertedLeads, error: insertError } = await supabase.from('campaign_recipients').upsert(newLeadRecipients, {
      onConflict: 'campaign_id,lead_id,step_id',
      ignoreDuplicates: true,
    }).select('id')
    if (insertError) {
      console.error('[advance-sequence] erro ao inserir recipients (lead):', insertError)
      await supabase.from('campaign_steps').update({ status: 'pending', started_at: null }).eq('id', step.id)
      return
    }
    newlyInsertedCount += insertedLeads?.length ?? 0
  }
  if (newGroupRecipients.length > 0) {
    const { data: insertedGroups, error: insertGroupError } = await supabase.from('campaign_recipients').upsert(newGroupRecipients, {
      onConflict: 'campaign_id,group_jid,step_id',
      ignoreDuplicates: true,
    }).select('id')
    if (insertGroupError) {
      console.error('[advance-sequence] erro ao inserir recipients (grupo):', insertGroupError)
      await supabase.from('campaign_steps').update({ status: 'pending', started_at: null }).eq('id', step.id)
      return
    }
    newlyInsertedCount += insertedGroups?.length ?? 0
  }
  if (newlyInsertedCount > 0) {
    const { error: incErr } = await supabase.rpc('increment_campaign_total_recipients', {
      p_campaign_id: step.campaign_id, p_org_id: step.org_id, p_delta: newlyInsertedCount,
    })
    if (incErr) console.error('[advance-sequence] falha ao incrementar total_recipients:', incErr.message)
  }

  const fnName = step.channel === 'email' ? 'send-email' : 'send-whatsapp'
  const { error: invokeError } = await supabase.functions.invoke(fnName, {
    body: { campaign_id: step.campaign_id, step_id: step.id },
  })

  if (invokeError) {
    console.error(`[advance-sequence] invoke ${fnName} falhou:`, invokeError)
    // Limpa só 'pendente' — linhas que send-whatsapp/send-email nunca chegou a
    // reivindicar, seguras pra apagar e reinserir no retry. 'processando' fica
    // de fora: o invoke tem timeout próprio e pode estourar enquanto a função
    // continua rodando de verdade do outro lado, com um envio em voo — apagar
    // essa linha faria o send terminar sem onde gravar 'enviado', e o retry
    // reenviaria pro mesmo lead (duplicata). Um recipient 'processando'
    // genuinamente órfão (função morreu) já se autorecupera via o reset de
    // 4 min em claim_campaign_recipients — não precisa de limpeza manual aqui.
    await supabase.from('campaign_recipients')
      .delete()
      .eq('campaign_id', step.campaign_id)
      .eq('step_id', step.id)
      .eq('status', 'pendente')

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
