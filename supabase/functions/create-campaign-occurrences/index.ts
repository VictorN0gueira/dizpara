// Edge Function: create-campaign-occurrences
//
// Cron-driven (a cada 5 min). Para cada campaign_schedule vencido, materializa
// a próxima ocorrência (ou registra por que foi pulada) e avança next_run_at.
// Toda a materialização de fato acontece dentro da RPC
// create_campaign_schedule_occurrence (migration 451), que é atômica -- esta
// função só decide SE deve chamar a RPC (assinatura, cota) e sempre avança o
// agendamento no final, inclusive no caminho de erro.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''

const CONSECUTIVE_FAILURES_DISABLE = 3
const CONSECUTIVE_SKIPS_DISABLE = 5
const CLAIM_STALE_MINUTES = 10

interface DueSchedule {
  id: string
  org_id: string
  channel: string
  campaign_type: string
  steps_template: unknown[]
  next_run_at: string
  run_count: number
  skip_count: number
  consecutive_failures: number
  consecutive_skips: number
}

function hasWhatsappLeg(s: DueSchedule): boolean {
  if (s.channel === 'whatsapp') return true
  if (s.campaign_type === 'sequence' && Array.isArray(s.steps_template)) {
    return s.steps_template.some((step) => (step as { channel?: string })?.channel === 'whatsapp')
  }
  return false
}

Deno.serve(async (req) => {
  const internalToken = req.headers.get('X-Internal-Token') ?? ''
  if (!INTERNAL_TOKEN || internalToken !== INTERNAL_TOKEN) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const now = new Date().toISOString()

  const { data: due, error: dueErr } = await supabase
    .from('campaign_schedules')
    .select('id, org_id, channel, campaign_type, steps_template, next_run_at, run_count, skip_count, consecutive_failures, consecutive_skips')
    .eq('enabled', true)
    .not('next_run_at', 'is', null)
    .lte('next_run_at', now)
    .limit(50)

  if (dueErr) {
    return new Response(JSON.stringify({ error: dueErr.message }), { status: 500 })
  }

  const results: Array<{ schedule_id: string; outcome: string }> = []

  for (const s of (due ?? []) as DueSchedule[]) {
    // Claim atômico: dois ticks do cron correndo juntos não processam o
    // mesmo schedule duas vezes.
    const staleCutoff = new Date(Date.now() - CLAIM_STALE_MINUTES * 60_000).toISOString()
    const { data: claimed } = await supabase
      .from('campaign_schedules')
      .update({ claimed_at: new Date().toISOString() })
      .eq('id', s.id)
      .or(`claimed_at.is.null,claimed_at.lt.${staleCutoff}`)
      .select('id')
      .maybeSingle()

    if (!claimed) {
      continue // outro tick já está processando este schedule
    }

    const dueAt = s.next_run_at
    let outcome = 'error'
    let message = ''
    let campaignId: string | null = null
    let occurrenceNumber: number | null = null
    let recipientsResolved: number | null = null

    try {
      // 1. Assinatura
      // Achado 2026-09-04: check_subscription_active retorna TEXT ('ok',
      // 'no_subscription', 'suspended', 'payment_overdue', 'canceled'),
      // nunca vazio/null -- `if (!subActive)` era sempre falso pra
      // qualquer status inativo, então esta checagem nunca bloqueou nada
      // na prática. Comparar com o literal 'ok' é a checagem real.
      const { data: subStatus, error: subErr } = await supabase.rpc('check_subscription_active', { p_org_id: s.org_id })
      if (subErr) throw subErr
      if (subStatus !== 'ok') {
        outcome = 'skipped_subscription'
        message = 'Assinatura da organização não está ativa.'
      } else if (hasWhatsappLeg(s)) {
        // 2. Cota de WhatsApp (peek, sem consumir) -- só quando o canal envolve WhatsApp
        const { data: quota, error: quotaErr } = await supabase.rpc('peek_whatsapp_campaign_quota', { p_org_id: s.org_id })
        if (quotaErr) throw quotaErr
        if (!quota?.ok || quota.remaining < 1) {
          outcome = 'skipped_quota'
          message = `Cota de WhatsApp esgotada (${quota?.used ?? '?'}/${quota?.limit ?? '?'}). A recorrência continua ativa.`
        }
      }

      // 3. Materialização atômica (só chama se não pulou já acima)
      if (outcome === 'error') {
        const { data: result, error: rpcErr } = await supabase.rpc('create_campaign_schedule_occurrence', {
          p_schedule_id: s.id,
          p_due_at: dueAt,
        })
        if (rpcErr) throw rpcErr
        outcome = result.outcome
        campaignId = result.campaign_id ?? null
        occurrenceNumber = result.occurrence_number ?? null
        recipientsResolved = result.recipients_resolved ?? null
        message = result.message ?? ''
      }
    } catch (err) {
      outcome = 'error'
      message = err instanceof Error ? err.message : String(err)
    }

    // 4. Registrar o run (sempre, inclusive sucesso)
    await supabase.from('campaign_schedule_runs').insert({
      schedule_id: s.id,
      org_id: s.org_id,
      due_at: dueAt,
      outcome,
      campaign_id: campaignId,
      occurrence_number: occurrenceNumber,
      recipients_resolved: recipientsResolved,
      message,
    })

    // 5. Avançar next_run_at SEMPRE, mesmo em erro/skip (decisão #4: cota
    // esgotada mantém a recorrência armada). Busca a regra completa (não veio
    // no select inicial por leveza) e computa o próximo instante autoritativo.
    const { data: fullSchedule } = await supabase
      .from('campaign_schedules')
      .select('freq, interval_n, by_weekday, by_monthday, at_time, timezone, starts_on')
      .eq('id', s.id)
      .single()

    const { data: computedNext } = await supabase.rpc('campaign_schedule_next_run', {
      p_freq: fullSchedule?.freq,
      p_interval: fullSchedule?.interval_n,
      p_by_weekday: fullSchedule?.by_weekday,
      p_by_monthday: fullSchedule?.by_monthday,
      p_at_time: fullSchedule?.at_time,
      p_tz: fullSchedule?.timezone,
      p_starts_on: fullSchedule?.starts_on,
      p_after: dueAt,
    })

    const isFailure = outcome === 'error'
    const isPersistentSkip = outcome === 'skipped_empty_audience' || outcome === 'skipped_no_connection' || outcome === 'skipped_audience_owner_missing'
    const isSuccess = outcome === 'created'
    const isSkip = outcome.startsWith('skipped')

    const nextConsecutiveFailures = isFailure ? s.consecutive_failures + 1 : isSuccess ? 0 : s.consecutive_failures
    const nextConsecutiveSkips = isPersistentSkip ? s.consecutive_skips + 1 : isSuccess ? 0 : s.consecutive_skips
    const shouldDisable = nextConsecutiveFailures >= CONSECUTIVE_FAILURES_DISABLE || nextConsecutiveSkips >= CONSECUTIVE_SKIPS_DISABLE

    await supabase
      .from('campaign_schedules')
      .update({
        last_run_at: new Date().toISOString(),
        last_outcome: outcome,
        last_message: message,
        run_count: isSuccess ? s.run_count + 1 : s.run_count,
        skip_count: isSkip ? s.skip_count + 1 : s.skip_count,
        consecutive_failures: nextConsecutiveFailures,
        consecutive_skips: nextConsecutiveSkips,
        next_run_at: computedNext,
        claimed_at: null,
        ...(shouldDisable
          ? { enabled: false, disabled_reason: nextConsecutiveFailures >= CONSECUTIVE_FAILURES_DISABLE ? 'consecutive_failures' : 'consecutive_skips' }
          : {}),
      })
      .eq('id', s.id)

    // 6. Notificação (overlap / cota / público vazio) -- dedup 1 por org por 24h
    if (outcome !== 'created' && outcome !== 'skipped_overlap') {
      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      const { data: recentNotif } = await supabase
        .from('notifications')
        .select('id')
        .eq('org_id', s.org_id)
        .ilike('title', `%${s.id}%`)
        .gte('created_at', since)
        .maybeSingle()

      if (!recentNotif) {
        const isQuota = outcome === 'skipped_quota'
        await supabase.from('notifications').insert({
          org_id: s.org_id,
          type: isQuota ? 'warning' : outcome.startsWith('skipped') ? 'warning' : 'error',
          title: `Recorrência não disparou (${s.id})`,
          body: message,
          link: isQuota ? '/billing' : `/campaigns/recorrencias/${s.id}`,
        })
      }
    }

    results.push({ schedule_id: s.id, outcome })
  }

  return new Response(JSON.stringify({ processed: results.length, results }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
