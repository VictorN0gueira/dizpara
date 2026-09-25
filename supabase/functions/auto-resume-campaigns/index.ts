// Edge Function: auto-resume-campaigns
//
// Chamada pelo pg_cron às 00:05 BRT (03:05 UTC) via net.http_post.
// Encontra campanhas pausadas por limite diário, reseta os contadores
// e despacha send-email / send-whatsapp para cada uma.
//
// Auth: X-Internal-Token header (mesmo token da migration 032).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { logCampaignEvent } from '../_shared/campaign-events.ts'
import { logError } from '../_shared/log-error.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

// Retorna a data atual no fuso BRT (UTC-3) como string 'YYYY-MM-DD'
function todayBRT(): string {
  const brt = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return brt.toISOString().slice(0, 10)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token' },
    })
  }

  // Verificar token interno (chamada vinda do pg_cron via trigger_auto_resume_campaigns).
  // O token é armazenado no Vault do Supabase — não trafega em código-fonte.
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_TOKEN || internalToken !== INTERNAL_TOKEN) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const today = todayBRT()

  // Determina qual trigger acionou: 'next_batch' (cron/minuto), 'watchdog' (a cada 5min) ou diário (default)
  let triggerType = 'daily'
  try {
    const body = await req.json().catch(() => ({}))
    if (body?.trigger === 'next_batch') triggerType = 'next_batch'
    else if (body?.trigger === 'watchdog') triggerType = 'watchdog'
  } catch { /* sem body */ }

  // ── TRIGGER: watchdog — campanhas travadas em 'enviando' sem next_batch_at ───
  // Roda também no trigger 'daily' para cobrir campanhas que travaram durante a noite.
  // Threshold: 13 min — o watchdog reseta diretamente os recipients 'processando'
  // (>5 min) e reagenda a campanha. O claim_campaign_recipients (migration 222)
  // também auto-reseta após 4 min como segunda camada de defesa.
  if (triggerType === 'watchdog' || triggerType === 'daily') {
    const stuckBefore = new Date(Date.now() - 13 * 60 * 1000).toISOString()
    const { data: stuck } = await supabase
      .from('campaigns')
      .select('id, channel, org_id')
      .eq('status', 'enviando')
      .is('next_batch_at', null)
      .lt('updated_at', stuckBefore)

    for (const c of stuck ?? []) {
      // Liberar recipients órfãos: a Edge Function send-whatsapp pode ter sido morta
      // pelo runtime (timeout 150s) antes de atualizar o recipient para 'enviado' ou 'falhou'.
      // Sem isso, o próximo send-whatsapp encontraria 'processando' mas já-expirado, e o
      // auto-reset do claim_campaign_recipients (agora em 4 min) pode ainda não ter disparado
      // se chamado logo após o threshold. Reset direto aqui garante que o próximo envio funcione.
      const orphanedBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString()
      await supabase
        .from('campaign_recipients')
        .update({ status: 'pendente', claimed_at: null })
        .eq('campaign_id', c.id)
        .eq('status', 'processando')
        .lt('claimed_at', orphanedBefore)

      // Reagendar: setar next_batch_at = now() para que o next_batch trigger pegue.
      // Condições atômicas impedem sobrescrever campanhas que não estão mais travadas.
      const { data: rescheduled } = await supabase
        .from('campaigns')
        .update({ next_batch_at: new Date().toISOString() })
        .eq('id', c.id)
        .eq('status', 'enviando')
        .is('next_batch_at', null)
        .select('id')
        .maybeSingle()

      if (rescheduled) {
        console.log(`[watchdog] campanha ${c.id} reagendada (estava travada em enviando)`)
        // Alertar org sobre campanha travada + reportar ao Sentry
        // Fase 11.1 (ALTO): `.catch()` direto no builder (sem `.then()` antes)
        // não existe no SDK v2 e lança TypeError síncrono — confirmado ao
        // vivo. Usa o retorno {error} do próprio await em vez disso.
        const { error: notifWatchdogErr } = await supabase.from('notifications').insert({
          org_id: c.org_id,
          title: `Campanha travada — retomada automaticamente`,
          body: `Uma campanha ficou parada por mais de 13 minutos sem avançar. O sistema a reagendou automaticamente. Se o problema persistir, pause e retome manualmente.`,
          type: 'warning',
          link: `/campaigns/${c.id}`,
        })
        if (notifWatchdogErr) console.warn('[watchdog] falha ao inserir notificação:', notifWatchdogErr.message)
        await reportToSentry(
          new Error(`[watchdog] campanha ${c.id} travada em status=enviando sem next_batch_at por >13min`),
          { functionName: 'auto-resume-campaigns', orgId: c.org_id, extra: { campaign_id: c.id, trigger: 'watchdog' } },
        )
        await logCampaignEvent(supabase, {
          campaignId: c.id, orgId: c.org_id, eventType: 'watchdog_intervened', severity: 'warning',
          message: 'Campanha travada em "enviando" sem próximo lote por mais de 13 minutos — reagendada automaticamente.',
        })
      }
    }

    if (triggerType === 'watchdog') {
      return new Response(JSON.stringify({ trigger: 'watchdog', rescheduled: (stuck ?? []).length }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
  }

  // ── TRIGGER: next_batch — retoma campanhas com next_batch_at chegando ────────
  if (triggerType === 'next_batch') {
    const now = new Date().toISOString()
    // Fase de resiliência multi-tenant (2026-09-03): ordena por justiça entre
    // orgs (round-robin — a campanha mais antiga pendente de CADA org entra
    // antes da segunda mais antiga de qualquer org) em vez da ordem default
    // do banco, que podia deixar uma org com muitas campanhas due no mesmo
    // minuto ocupar as 20 vagas do tick inteiro.
    const { data: nextBatchCampaigns } = await supabase.rpc('get_due_campaign_batches_fair', { p_limit: 20 })

    // Alerta de backlog — via logError (platform_error_log), exibido ao vivo
    // no painel /admin/sistema. Sentry está com SENTRY_DSN vazio em
    // produção — reportToSentry seria um no-op silencioso.
    const CAMPAIGN_BACKLOG_ALERT_THRESHOLD = 100
    const { count: campaignsDue } = await supabase
      .from('campaigns')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'enviando')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now)
    if ((campaignsDue ?? 0) > CAMPAIGN_BACKLOG_ALERT_THRESHOLD) {
      await logError(supabase, {
        functionName: 'auto-resume-campaigns',
        error: new Error(`backlog de campanhas vencidas (${campaignsDue} > ${CAMPAIGN_BACKLOG_ALERT_THRESHOLD})`),
        context: { campaignsDue, threshold: CAMPAIGN_BACKLOG_ALERT_THRESHOLD },
        severity: 'warning',
      })
    }

    const nextResults: { id: string; dispatched: boolean }[] = []
    for (const campaign of nextBatchCampaigns ?? []) {
      // Limpa next_batch_at atomicamente antes de despachar.
      // Se outra instância do cron já limpou (next_batch_at virou null),
      // o RETURNING retorna 0 linhas → skip (evita double-dispatch).
      const { data: claimed } = await supabase
        .from('campaigns')
        .update({ next_batch_at: null })
        .eq('id', campaign.id)
        .eq('status', 'enviando')
        .not('next_batch_at', 'is', null)
        .lte('next_batch_at', now)
        .select('id')
        .maybeSingle()

      if (!claimed) {
        console.log(`[auto-resume/next_batch] campanha=${campaign.id} já foi reivindicada — skip`)
        continue
      }

      // deno-lint-ignore no-explicit-any
      const stepId = (campaign as any).next_batch_step_id as string | null
      // Para sequências: lookup do canal do step (pode diferir do campaign.channel)
      let fnChannel = campaign.channel
      if (stepId) {
        const { data: stepRow } = await supabase
          .from('campaign_steps').select('channel').eq('id', stepId).single()
        if (stepRow?.channel) fnChannel = stepRow.channel
      }
      const fn = fnChannel === 'email' ? 'send-email' : 'send-whatsapp'
      const dispatchBody: Record<string, string> = { campaign_id: campaign.id }
      if (stepId) dispatchBody.step_id = stepId
      const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify(dispatchBody),
      }).catch(() => null)
      const ok = res?.ok ?? false

      // Se o dispatch falhou, reagendar para 5 min — evita campanha travada
      if (!ok) {
        const retryAt = new Date(Date.now() + 5 * 60_000).toISOString()
        await supabase.from('campaigns').update({ next_batch_at: retryAt }).eq('id', campaign.id)
        console.warn(`[auto-resume/next_batch] dispatch falhou para ${campaign.id} — reagendado para ${retryAt}`)
      }
      nextResults.push({ id: campaign.id, dispatched: ok })
      console.log(`[auto-resume/next_batch] campanha=${campaign.id} dispatched=${ok}`)
    }

    // Retoma campanhas pausadas por rate_limit (e-mail) cujo next_batch_at já venceu.
    // send-email seta next_batch_at = now+30min ao pausar; este cron (1/min) retoma
    // assim que o intervalo passa — sem esperar o cron diário das 00:05 BRT.
    const { data: rlCampaigns } = await supabase
      .from('campaigns')
      .select('id, channel, next_batch_step_id')
      .eq('status', 'pausada')
      .eq('pause_reason', 'rate_limit')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now)
      .limit(20)

    for (const rlC of rlCampaigns ?? []) {
      // Claim atômico — previne double-dispatch se dois ticks do cron se sobrepõem
      const { data: rlClaimed } = await supabase
        .from('campaigns')
        .update({ status: 'enviando', pause_reason: null, next_batch_at: null, next_batch_step_id: null, consecutive_failures: 0 })
        .eq('id', rlC.id)
        .eq('status', 'pausada')
        .eq('pause_reason', 'rate_limit')
        .not('next_batch_at', 'is', null)
        .lte('next_batch_at', now)
        .select('id')
        .maybeSingle()
      if (!rlClaimed) continue
      // deno-lint-ignore no-explicit-any
      const rlStepId = (rlC as any).next_batch_step_id as string | null
      let rlCh = rlC.channel
      if (rlStepId) {
        const { data: rlStep } = await supabase.from('campaign_steps').select('channel').eq('id', rlStepId).single()
        if (rlStep?.channel) rlCh = rlStep.channel
      }
      const rlFn = rlCh === 'email' ? 'send-email' : 'send-whatsapp'
      const rlBody: Record<string, string> = { campaign_id: rlC.id }
      if (rlStepId) rlBody.step_id = rlStepId
      const rlRes = await fetch(`${SUPABASE_URL}/functions/v1/${rlFn}`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify(rlBody),
      }).catch(() => null)
      console.log(`[auto-resume/next_batch] rate_limit campanha=${rlC.id} retomada=${rlRes?.ok ?? false}`)
    }

    // Bloco 6a (Fase 3): campanha pausada esperando aprovação de template --
    // retoma sozinha quando o template aprova. Roda no trigger next_batch
    // (cron 1/min, dizpara-resume-next-batch) -- rápido o suficiente como
    // rede de segurança pro fast-path do webhook (Task 7,
    // meta-whatsapp-webhook/template-status-update.ts, que já retoma na
    // hora assim que o status muda, sem esperar o próximo tick deste cron).
    // 'template_unavailable' (reprovado/pausado/desativado/nunca enviado) e
    // 'meta_billing' NÃO retomam sozinhos -- exigem ação humana (corrigir e
    // reenviar o template, ou configurar pagamento da conta Meta); só
    // recebem lembrete periódico (ver bloco 'daily' mais abaixo). Mesmo
    // padrão de claim atômico já estabelecido nos blocos acima (rate_limit,
    // scheduled) -- 0 linhas retornadas = outra instância do cron já pegou.
    const { data: pendingTemplateCampaigns } = await supabase
      .from('campaigns')
      .select('id, org_id, name, channel, whatsapp_template_id, next_batch_step_id')
      .eq('status', 'pausada')
      .eq('pause_reason', 'template_pending')
      .not('whatsapp_template_id', 'is', null)
      .limit(20)

    for (const tc of pendingTemplateCampaigns ?? []) {
      try {
        const { data: tpl } = await supabase.from('whatsapp_templates').select('status').eq('id', tc.whatsapp_template_id).maybeSingle()
        if (tpl?.status !== 'approved') continue

        const { data: tplClaimed } = await supabase
          .from('campaigns')
          .update({ status: 'enviando', pause_reason: null })
          .eq('id', tc.id)
          .eq('status', 'pausada')
          .eq('pause_reason', 'template_pending')
          .select('id')
          .maybeSingle()
        if (!tplClaimed) continue // outra instância do cron já retomou

        // deno-lint-ignore no-explicit-any
        const tplStepId = (tc as any).next_batch_step_id as string | null
        let tplChannel = tc.channel
        if (tplStepId) {
          const { data: tplStep } = await supabase.from('campaign_steps').select('channel').eq('id', tplStepId).single()
          if (tplStep?.channel) tplChannel = tplStep.channel
        }
        const tplFn = tplChannel === 'email' ? 'send-email' : 'send-whatsapp'
        const tplBody: Record<string, string> = { campaign_id: tc.id }
        if (tplStepId) tplBody.step_id = tplStepId
        const tplRes = await fetch(`${SUPABASE_URL}/functions/v1/${tplFn}`, {
          method: 'POST',
          signal: AbortSignal.timeout(20_000),
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
          body: JSON.stringify(tplBody),
        }).catch(() => null)
        console.log(`[auto-resume/next_batch] template_pending campanha=${tc.id} retomada=${tplRes?.ok ?? false}`)
      } catch (e) {
        console.error(`[auto-resume-campaigns] falha ao tentar retomar campanha ${tc.id} (template_pending):`, e instanceof Error ? e.message : String(e))
      }
    }

    // Resetar chips paused_limit com next_batch_at vencido (rate_limit por instância)
    const { error: chipResetErr } = await supabase
      .from('campaign_instance_configs')
      .update({ status: 'active', next_batch_at: null })
      .eq('status', 'paused_limit')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now)
    if (chipResetErr) {
      console.warn('[auto-resume/next_batch] Falha ao resetar chips rate-limited:', chipResetErr.message)
    }

    // Fase 9 da auditoria (achado crítico do Calendário): campanhas 'agendada'
    // nunca eram disparadas — não existia NENHUM cron/trigger checando
    // scheduled_at, e nenhuma tela mostra botão "Enviar" para esse status
    // (só rascunho/erro). Usuário agendava e a campanha ficava presa pra
    // sempre. Claim atômico limpa scheduled_at (mesmo padrão de next_batch_at
    // acima) — send-whatsapp/send-email aceitam status='agendada' normalmente
    // (só rejeitam pausada/concluida/erro) e fazem a transição pra 'enviando'.
    // Achado 16.6: sem teto de tentativas, uma falha PERSISTENTE (chip
    // quebrado, função fora do ar por horas) fazia a campanha reagendar de
    // 5 em 5 minutos pra sempre — nunca virava erro, nunca avisava o
    // usuário. MAX_DISPATCH_RETRIES=12 ≈ 1h de tentativas antes de desistir.
    const MAX_DISPATCH_RETRIES = 12

    const { data: scheduledCampaigns } = await supabase
      .from('campaigns')
      .select('id, channel, org_id, name, dispatch_retry_count')
      .eq('status', 'agendada')
      .not('scheduled_at', 'is', null)
      .lte('scheduled_at', now)
      .limit(20)

    const scheduledResults: { id: string; dispatched: boolean }[] = []
    for (const sc of scheduledCampaigns ?? []) {
      const { data: scClaimed } = await supabase
        .from('campaigns')
        .update({ scheduled_at: null })
        .eq('id', sc.id)
        .eq('status', 'agendada')
        .not('scheduled_at', 'is', null)
        .lte('scheduled_at', now)
        .select('id')
        .maybeSingle()
      if (!scClaimed) continue

      const scFn = sc.channel === 'email' ? 'send-email' : 'send-whatsapp'
      const scRes = await fetch(`${SUPABASE_URL}/functions/v1/${scFn}`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify({ campaign_id: sc.id }),
      }).catch(() => null)
      const scOk = scRes?.ok ?? false

      if (!scOk) {
        const nextRetryCount = (sc.dispatch_retry_count ?? 0) + 1
        if (nextRetryCount >= MAX_DISPATCH_RETRIES) {
          // Desiste depois de MAX_DISPATCH_RETRIES tentativas — vira erro
          // visível em vez de retry silencioso pra sempre.
          await supabase.from('campaigns').update({
            status: 'erro',
            dispatch_retry_count: nextRetryCount,
          }).eq('id', sc.id)
          await supabase.from('notifications').insert({
            org_id: sc.org_id,
            title: `Falha ao disparar campanha agendada`,
            body: `A campanha "${sc.name}" não pôde ser disparada após ${nextRetryCount} tentativas e foi marcada como erro. Verifique a conexão e reagende manualmente.`,
            type: 'error',
            link: `/campaigns/${sc.id}`,
          })
          console.error(`[auto-resume/next_batch] campanha agendada=${sc.id} desistiu após ${nextRetryCount} tentativas — status=erro`)
        } else {
          // Dispatch falhou (timeout, função fora do ar) — reagenda pra 5 min em
          // vez de deixar scheduled_at NULL (que nunca mais bateria no filtro acima).
          const scRetryAt = new Date(Date.now() + 5 * 60_000).toISOString()
          await supabase.from('campaigns').update({
            scheduled_at: scRetryAt,
            dispatch_retry_count: nextRetryCount,
          }).eq('id', sc.id)
          console.warn(`[auto-resume/next_batch] dispatch de campanha agendada falhou para ${sc.id} (tentativa ${nextRetryCount}/${MAX_DISPATCH_RETRIES}) — reagendado para ${scRetryAt}`)
        }
      }
      scheduledResults.push({ id: sc.id, dispatched: scOk })
      console.log(`[auto-resume/next_batch] campanha agendada=${sc.id} dispatched=${scOk}`)
    }

    return new Response(JSON.stringify({
      trigger: 'next_batch',
      resumed: nextResults.filter(r => r.dispatched).length,
      scheduled_started: scheduledResults.filter(r => r.dispatched).length,
    }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // ── TRIGGER: rate_limit_resume — retoma campanhas pausadas por rate limit com next_batch_at ──
  // Campanhas pausadas por rate_limit têm next_batch_at setado para 30min após a pausa.
  // Como o next_batch handler filtra por status='enviando', precisamos de um handler separado.
  const now2 = new Date().toISOString()
  const { data: rateLimitCampaigns } = await supabase
    .from('campaigns')
    .select('id, channel, next_batch_step_id')
    .eq('status', 'pausada')
    .eq('pause_reason', 'rate_limit')
    .not('next_batch_at', 'is', null)
    .lte('next_batch_at', now2)
    .limit(20)

  for (const campaign of rateLimitCampaigns ?? []) {
    // Claim atômico — limpa next_batch_at e muda status para enviando
    // Fase 30.5: faltava consecutive_failures:0 — o handler irmão (trigger
    // next_batch, mesma operação lógica de retomar rate_limit) já zerava.
    // Dependendo de qual trigger do cron chegasse primeiro, a campanha
    // retomava carregando a contagem de falhas antiga e podia repausar no
    // primeiro erro em vez de dar uma chance nova.
    const { data: claimed } = await supabase
      .from('campaigns')
      .update({ status: 'enviando', pause_reason: null, next_batch_at: null, next_batch_step_id: null, consecutive_failures: 0 })
      .eq('id', campaign.id)
      .eq('status', 'pausada')
      .eq('pause_reason', 'rate_limit')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now2)
      .select('id')
      .maybeSingle()
    if (!claimed) continue
    // deno-lint-ignore no-explicit-any
    const rlStepId = (campaign as any).next_batch_step_id as string | null
    let rlChannel = campaign.channel
    if (rlStepId) {
      const { data: rlStep } = await supabase
        .from('campaign_steps').select('channel').eq('id', rlStepId).single()
      if (rlStep?.channel) rlChannel = rlStep.channel
    }
    const fn = rlChannel === 'email' ? 'send-email' : 'send-whatsapp'
    const rlBody: Record<string, string> = { campaign_id: campaign.id }
    if (rlStepId) rlBody.step_id = rlStepId
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify(rlBody),
    }).catch(() => null)
    console.log(`[auto-resume/rate_limit] campanha=${campaign.id} retomada=${res?.ok ?? false}`)
  }

  // ── TRIGGER: daily — retoma campanhas pausadas por limite diário ──────────────

  // Buscar todas as campanhas pausadas por limite diário
  const { data: campaigns, error } = await supabase
    .from('campaigns')
    .select('id, channel, name, org_id, next_batch_step_id')
    .eq('status', 'pausada')
    .eq('pause_reason', 'daily_limit')
    .limit(20)

  if (error) {
    console.error('[auto-resume] Erro ao buscar campanhas:', error.message)
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // Reset global de chips paused_limit sem next_batch_at — cobre campanhas em 'enviando'
  // com on_limit_action='wait' cujo pai nunca vira 'pausada'. Deve rodar mesmo sem campanhas pausadas.
  const { error: globalConfigResetError } = await supabase
    .from('campaign_instance_configs')
    .update({ status: 'active', next_batch_at: null })
    .eq('status', 'paused_limit')
    .is('next_batch_at', null)
  if (globalConfigResetError) {
    console.warn(`[auto-resume] Falha no reset global de configs paused_limit: ${globalConfigResetError.message}`)
  }

  // Reset global de chips paused_error com cooldown de 30 min.
  // send-whatsapp marca paused_error ao acionar o circuit-breaker.
  // Sem este reset, os chips ficam paused_error indefinidamente e os leads
  // ficam presos (claim_campaign_recipients não consegue reatribuí-los).
  // RPC (não update direto) porque exclui chips cuja instância está
  // 'disconnected' — reativar um chip banido/desconectado só faz a
  // campanha voltar a falhar imediatamente (Fase 6.7 da auditoria).
  const thirtyMinAgo = new Date(Date.now() - 30 * 60_000).toISOString()
  const { error: errorChipResetErr } = await supabase
    .rpc('reset_stale_paused_error_chips', { p_cutoff: thirtyMinAgo })
  if (errorChipResetErr) {
    console.warn(`[auto-resume] Falha no reset de chips paused_error: ${errorChipResetErr.message}`)
  }

  if (!campaigns || campaigns.length === 0) {
    return new Response(JSON.stringify({ resumed: 0 }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const results: { id: string; channel: string; dispatched: boolean; error?: string }[] = []

  for (const campaign of campaigns) {
    try {
      // UPDATE atômico com condição dupla — previne race condition quando cron dispara em overlap.
      // Se outra instância já atualizou o status, o RETURNING retornará 0 linhas e pulamos.
      const { data: updated, error: updateError } = await supabase
        .from('campaigns')
        .update({
          status: 'enviando',
          pause_reason: null,
          sent_today: 0,
          sent_today_date: today,
          next_batch_step_id: null,
          consecutive_failures: 0,
        })
        .eq('id', campaign.id)
        .eq('status', 'pausada')            // só atualiza se ainda estiver pausada
        .eq('pause_reason', 'daily_limit')  // e com o motivo correto
        .select('id')
        .maybeSingle()

      if (updateError) {
        results.push({ id: campaign.id, channel: campaign.channel, dispatched: false, error: updateError.message })
        continue
      }

      if (!updated) {
        // Outra instância já pegou esta campanha — skip sem erro
        console.log(`[auto-resume] Campanha ${campaign.id} já foi retomada por outra instância — skip.`)
        continue
      }

      // Reset das configs de instância pausadas por limite diário.
      // Só reseta paused_limit — paused_user é pausado manualmente e não retoma automaticamente.
      const { error: configResetError } = await supabase
        .from('campaign_instance_configs')
        .update({ status: 'active', next_batch_at: null })
        .eq('campaign_id', campaign.id)
        .eq('status', 'paused_limit')
        .is('next_batch_at', null)
      if (configResetError) {
        console.warn(`[auto-resume] Falha ao resetar campaign_instance_configs para ${campaign.id}: ${configResetError.message}`)
      }

      // Despachar a edge function de envio correta.
      // Para campanhas de sequência pausadas por limite diário, incluir step_id
      // e rotear pelo canal do step (não da campanha — steps podem ter canais diferentes).
      // deno-lint-ignore no-explicit-any
      const dailyStepId = (campaign as any).next_batch_step_id as string | null
      let dailyChannel = campaign.channel
      if (dailyStepId) {
        const { data: dStep } = await supabase
          .from('campaign_steps').select('channel').eq('id', dailyStepId).single()
        if (dStep?.channel) dailyChannel = dStep.channel
      }
      const fn = dailyChannel === 'email' ? 'send-email' : 'send-whatsapp'
      const dailyBody: Record<string, string> = { campaign_id: campaign.id }
      if (dailyStepId) dailyBody.step_id = dailyStepId
      const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify(dailyBody),
      })

      if (!res.ok) {
        const body = await res.text().catch(() => '(no body)')
        console.warn(`[auto-resume] Dispatch falhou para ${campaign.id}: ${res.status} ${body}`)
        // Reagendar para 5 min — evita campanha travada em 'enviando' sem próximo dispatch.
        const retryAt = new Date(Date.now() + 5 * 60_000).toISOString()
        // Fase 11.1 (ALTO): o SDK v2 do supabase-js só implementa `.then()` —
        // `.catch()` direto no builder (sem `.then()` antes) não existe e
        // lança TypeError SÍNCRONO ("...catch is not a function"), impedindo
        // este UPDATE de reagendamento de sequer rodar (confirmado ao vivo).
        // A campanha ficava sem próximo retry.
        await supabase.from('campaigns').update({ next_batch_at: retryAt, status: 'pausada', pause_reason: 'daily_limit' }).eq('id', campaign.id)
        results.push({ id: campaign.id, channel: campaign.channel, dispatched: false, error: `HTTP ${res.status}` })
      } else {
        results.push({ id: campaign.id, channel: campaign.channel, dispatched: true })
        console.log(`[auto-resume] Campanha ${campaign.id} (${campaign.channel}) retomada.`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await logError(supabase, { functionName: 'auto-resume-campaigns', error: err, orgId: campaign.org_id })
      console.error(`[auto-resume] Erro ao processar campanha ${campaign.id}:`, msg)
      await reportToSentry(err, { functionName: 'auto-resume-campaigns', orgId: campaign.org_id, extra: { campaign_id: campaign.id } })
      // Reagendar para 5 min ao invés de deixar a campanha travada em 'enviando'.
      const retryAt = new Date(Date.now() + 5 * 60_000).toISOString()
      // Fase 11.1 (ALTO): ver comentário equivalente acima — `.catch()` direto
      // no builder lança TypeError síncrono, e este UPDATE nunca rodava.
      await supabase.from('campaigns').update({ next_batch_at: retryAt, status: 'pausada', pause_reason: 'daily_limit' }).eq('id', campaign.id)
      results.push({ id: campaign.id, channel: campaign.channel, dispatched: false, error: msg })
    }
  }

  const resumedCount = results.filter(r => r.dispatched).length
  console.log(`[auto-resume] Total: ${campaigns.length} candidatas, ${resumedCount} retomadas.`)

  // Bloco 6a (Fase 3), Passo 3: template_unavailable/meta_billing exigem
  // ação humana (corrigir/contestar o template, ou configurar pagamento) --
  // nunca retomam sozinhos, diferente de template_pending acima. Lembrete
  // periódico (1x/dia, aqui no trigger 'daily') pra não deixar a campanha
  // esquecida indefinidamente -- mesmo padrão de dedup por janela de tempo
  // já usado pelo alerta de "alta taxa de falhas" em send-whatsapp/index.ts
  // (checa notificação recente antes de inserir outra).
  const { data: stuckTemplateCampaigns } = await supabase
    .from('campaigns')
    .select('id, org_id, name')
    .eq('status', 'pausada')
    .in('pause_reason', ['template_unavailable', 'meta_billing'])
    .limit(50)

  for (const stc of stuckTemplateCampaigns ?? []) {
    const twentyHoursAgo = new Date(Date.now() - 20 * 60 * 60_000).toISOString()
    const { count: recentReminder } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', stc.org_id)
      .eq('link', `/campaigns/${stc.id}`)
      .like('title', '%precisa de atenção%')
      .gte('created_at', twentyHoursAgo)
    if (recentReminder) continue
    const { error: reminderErr } = await supabase.from('notifications').insert({
      org_id: stc.org_id,
      title: `Campanha "${stc.name}" ainda precisa de atenção`,
      body: 'Esta campanha continua pausada esperando uma ação sua: corrija/reenvie o template rejeitado, ou configure o pagamento da conta Meta. Ela não retoma sozinha até isso ser resolvido.',
      type: 'warning',
      link: `/campaigns/${stc.id}`,
    })
    if (reminderErr) console.warn('[auto-resume] falha ao inserir lembrete template_unavailable/meta_billing:', reminderErr.message)
  }

  return new Response(JSON.stringify({ resumed: resumedCount, results }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
