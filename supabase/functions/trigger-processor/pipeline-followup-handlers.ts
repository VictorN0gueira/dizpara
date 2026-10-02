// Hook incondicional em lead_status_changed (Plano 3/3) -- diferente do
// motor de automações clássico (triggers table), este caminho roda SEMPRE
// que o evento chega, independente de qualquer linha configurada em
// `triggers`. Ver fiação em index.ts (Task 8) e "Fatos verificados ao
// vivo" no topo do plano sobre o ponto de injeção.
import { isStageEligibleForFollowup, type PipelineFollowupRule } from './pipeline-followup-schema.ts'
import { computeNextSchedule } from './pipeline-followup-schedule.ts'

export interface LeadStatusChangedParams {
  orgId: string
  leadId: string
  oldStatus: string
  newStatus: string
}

// sendImmediate devolve true se o envio foi bem-sucedido (ou ao menos
// tentado sem erro fatal) -- mesmo em caso de falha de envio, a linha
// 'sent' É inserida (o custo real já ocorreu ou a tentativa já contou pro
// volume do mês; não é um reagendamento, é o caminho immediate, que nunca
// repete). Falha de envio em si já é logada por actionSendEmail/
// actionSendWhatsApp (index.ts), este módulo não duplica esse log.
export async function onLeadStatusChanged(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LeadStatusChangedParams,
  sendImmediate: (rule: PipelineFollowupRule) => Promise<boolean>,
): Promise<void> {
  const { orgId, leadId, oldStatus, newStatus } = params

  // 1. Cancela qualquer agendamento pendente do estágio que o lead está DEIXANDO.
  const { error: cancelError } = await supabase
    .from('pipeline_followup_schedule')
    .update({ status: 'cancelled' })
    .eq('lead_id', leadId)
    .eq('status', 'pending')
  if (cancelError) {
    console.error(`[pipeline-followup] falha ao cancelar agendamento pendente (lead=${leadId}):`, cancelError?.message)
  }

  // 2. Estágio terminal nunca recebe follow-up novo, mesmo que exista regra configurada.
  if (!isStageEligibleForFollowup(newStatus)) return

  // 3. Busca regras ativas pro estágio de ENTRADA.
  const { data: rules, error } = await supabase
    .from('pipeline_followup_rules')
    .select('*')
    .eq('org_id', orgId)
    .eq('status', newStatus)
    .eq('is_active', true)
  if (error || !Array.isArray(rules)) {
    console.error(`[pipeline-followup] falha ao buscar regras (org=${orgId}, status=${newStatus}):`, error?.message)
    return
  }

  for (const rule of rules as PipelineFollowupRule[]) {
    if (rule.trigger_type === 'immediate') {
      await sendImmediate(rule)
      // Registro de AUDITORIA, não agendamento -- conta pro teto de volume
      // mensal (mesma tabela, mesma query de contagem que o caminho
      // inactivity usa, ver Task 6/Task 8).
      const { error: sentError } = await supabase.from('pipeline_followup_schedule').insert({
        org_id: orgId, lead_id: leadId, rule_id: rule.id,
        scheduled_for: new Date().toISOString(),
        attempts_sent: 1, status: 'sent', last_sent_at: new Date().toISOString(),
      })
      if (sentError) {
        console.error(`[pipeline-followup] falha ao registrar envio immediate (lead=${leadId}, rule=${rule.id}):`, sentError?.message)
      }
    } else {
      const delayMs = (rule.delay_hours ?? 0) * 60 * 60 * 1000
      const { error: pendingError } = await supabase.from('pipeline_followup_schedule').insert({
        org_id: orgId, lead_id: leadId, rule_id: rule.id,
        scheduled_for: new Date(Date.now() + delayMs),
        attempts_sent: 0, status: 'pending',
      })
      if (pendingError) {
        console.error(`[pipeline-followup] falha ao agendar follow-up inactivity (lead=${leadId}, rule=${rule.id}):`, pendingError?.message)
      }
    }
  }
}

export interface ProcessFollowupDueDeps {
  send: (rule: PipelineFollowupRule) => Promise<boolean>
  now?: Date
  // Opcional só pra teste (Step 1 acima) -- em produção, a Task 8 sempre
  // passa a checagem real de volume mensal via query em pipeline_followup_schedule.
  volumeLimitCheck?: (orgId: string) => Promise<boolean>
}

// Processa UM agendamento vencido (chamado pelo handler do evento interno
// pipeline_followup_due, disparado só pelo cron -- Task 8). Revalida tudo
// de novo no momento do envio (lead ainda no mesmo estágio? sem resposta
// nova?) -- mesmo padrão dos crons de auto-descarte (089/096) já em produção.
export async function processFollowupDue(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  scheduleId: string,
  deps: ProcessFollowupDueDeps,
): Promise<'sent' | 'rescheduled' | 'exhausted' | 'cancelled' | 'skipped_volume_limit'> {
  const now = deps.now ?? new Date()

  const { data: schedule, error: scheduleError } = await supabase.from('pipeline_followup_schedule').select('*').eq('id', scheduleId).maybeSingle()
  if (scheduleError) {
    console.error(`[pipeline-followup] falha ao buscar agendamento vencido (schedule=${scheduleId}):`, scheduleError?.message)
  }
  if (!schedule || schedule.status !== 'pending') return 'cancelled'

  const { data: rule, error: ruleError } = await supabase.from('pipeline_followup_rules').select('*').eq('id', schedule.rule_id).maybeSingle()
  if (ruleError) {
    console.error(`[pipeline-followup] falha ao buscar regra do agendamento (schedule=${scheduleId}, rule=${schedule.rule_id}):`, ruleError?.message)
  }
  if (!rule || !rule.is_active) {
    const { error: cancelError } = await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    if (cancelError) {
      console.error(`[pipeline-followup] falha ao cancelar agendamento sem regra ativa (schedule=${scheduleId}):`, cancelError?.message)
    }
    return 'cancelled'
  }

  const { data: lead, error: leadError } = await supabase.from('leads').select('id, org_id, status').eq('id', schedule.lead_id).maybeSingle()
  if (leadError) {
    console.error(`[pipeline-followup] falha ao buscar lead do agendamento (schedule=${scheduleId}, lead=${schedule.lead_id}):`, leadError?.message)
  }
  if (!lead || lead.status !== rule.status) {
    // Lead sumiu OU já mudou de estágio (o cancelamento reativo da Task 5
    // deveria ter pego isso, mas revalida de novo -- defesa em profundidade
    // contra corrida entre o UPDATE de cancelamento e o cron já ter lido a
    // linha antes disso, achado do Review Focus).
    const { error: cancelError } = await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    if (cancelError) {
      console.error(`[pipeline-followup] falha ao cancelar agendamento de lead sumido/mudado de estágio (schedule=${scheduleId}, lead=${schedule.lead_id}):`, cancelError?.message)
    }
    return 'cancelled'
  }

  const { data: inboundSince, error: inboundError } = await supabase
    .from('whatsapp_messages')
    .select('id')
    .eq('lead_id', schedule.lead_id)
    .eq('direction', 'inbound')
    .gte('sent_at', schedule.last_sent_at ?? schedule.created_at)
  if (inboundError) {
    console.error(`[pipeline-followup] falha ao checar resposta inbound do lead (schedule=${scheduleId}, lead=${schedule.lead_id}):`, inboundError?.message)
  }
  if (Array.isArray(inboundSince) && inboundSince.length > 0) {
    const { error: cancelError } = await supabase.from('pipeline_followup_schedule').update({ status: 'cancelled' }).eq('id', scheduleId)
    if (cancelError) {
      console.error(`[pipeline-followup] falha ao cancelar agendamento por resposta inbound recebida (schedule=${scheduleId}, lead=${schedule.lead_id}):`, cancelError?.message)
    }
    return 'cancelled'
  }

  const underVolumeLimit = deps.volumeLimitCheck ? await deps.volumeLimitCheck(schedule.org_id) : true
  if (!underVolumeLimit) return 'skipped_volume_limit' // fica pending, tenta de novo na próxima rodada do cron

  try {
    await deps.send(rule)
  } catch (sendError) {
    // Mesmo risco nomeado no Review Focus do plano: regra aponta pra uma
    // config de e-mail/WhatsApp excluída depois de criada, e o `send` real
    // (fiado pela Task 8) pode lançar em vez de devolver `false`. Trata como
    // envio que falhou -- segue pro reagendamento/esgotamento normal via
    // computeNextSchedule, nunca deixa a exceção derrubar o cron inteiro.
    const message = sendError instanceof Error ? sendError.message : String(sendError)
    console.error(`[pipeline-followup] falha ao enviar follow-up (schedule=${scheduleId}, rule=${rule.id}):`, message)
  }

  const next = computeNextSchedule(rule, schedule.attempts_sent + 1, now)
  if (next.outcome === 'exhausted') {
    const { error: exhaustedError } = await supabase.from('pipeline_followup_schedule')
      .update({ status: 'exhausted', attempts_sent: schedule.attempts_sent + 1, last_sent_at: now.toISOString() })
      .eq('id', scheduleId)
    if (exhaustedError) {
      console.error(`[pipeline-followup] falha ao marcar agendamento como esgotado (schedule=${scheduleId}):`, exhaustedError?.message)
    }
    return 'exhausted'
  }
  const { error: rescheduledError } = await supabase.from('pipeline_followup_schedule')
    .update({
      status: 'pending', attempts_sent: schedule.attempts_sent + 1,
      last_sent_at: now.toISOString(), scheduled_for: next.nextScheduledFor.toISOString(),
    })
    .eq('id', scheduleId)
  if (rescheduledError) {
    console.error(`[pipeline-followup] falha ao reagendar follow-up (schedule=${scheduleId}):`, rescheduledError?.message)
  }
  return 'rescheduled'
}
