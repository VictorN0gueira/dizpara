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
//
// Fix 1 (CRITICAL, review final whole-branch, Task 16): volumeLimitCheck é
// opcional (só pra teste, mesmo padrão de ProcessFollowupDueDeps abaixo) --
// em produção index.ts sempre passa a checagem real. Antes desta fix, o
// caminho immediate nunca checava volume nenhum -- só o caminho inactivity
// (processFollowupDue) respeitava o teto, desde a Task 6/8.
export async function onLeadStatusChanged(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LeadStatusChangedParams,
  sendImmediate: (rule: PipelineFollowupRule) => Promise<boolean>,
  volumeLimitCheck?: (orgId: string) => Promise<boolean>,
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

  // 2. Estágio terminal nunca recebe follow-up novo, mesmo que exista regra
  // configurada -- inclui estágio CUSTOMIZADO com kind='ganho'/'perda', não
  // só os 2 slugs de sistema (achado HIGH da auditoria 2026-10-02).
  const { data: stageRow, error: stageError } = await supabase
    .from('pipeline_stages')
    .select('kind')
    .eq('org_id', orgId)
    .eq('status', newStatus)
    .is('deleted_at', null)
    .maybeSingle()
  if (stageError) {
    console.error(`[pipeline-followup] falha ao ler kind do estágio (org=${orgId}, status=${newStatus}) -- fail-closed:`, stageError.message)
    return
  }
  if (!isStageEligibleForFollowup(newStatus, stageRow?.kind ?? null)) return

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
      // Fix 1 (CRITICAL, review final): o caminho immediate nunca checava o
      // teto de volume mensal -- enviava sem limite nenhum. Mesmo teto,
      // mesma regra do caminho inactivity: estourou, pula SÓ esta regra (sem
      // chamar sendImmediate, sem inserir auditoria) e continua processando
      // as outras regras do loop -- nunca aborta o loop inteiro por causa de
      // 1 regra no teto.
      const underVolumeLimit = volumeLimitCheck ? await volumeLimitCheck(orgId) : true
      if (!underVolumeLimit) {
        console.warn(`[pipeline-followup] envio immediate pulado -- teto de volume mensal atingido (org=${orgId}, rule=${rule.id})`)
        continue
      }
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

// Fix 2 (CRITICAL, review final whole-branch, Task 16): "1º dia do PRÓXIMO
// mês, meia-noite horário de São Paulo" -- usado só pra empurrar o
// scheduled_for de uma linha que estourou o teto de volume (ver uso abaixo),
// pra ela parar de ser reselecionada pelo cron a cada 5min pelo resto do
// mês. São Paulo é UTC-3 o ano inteiro (sem horário de verão desde 2019) --
// subtrai 3h do instante UTC pra achar o dia/mês CIVIL correto em SP antes
// de calcular "mês seguinte" (evita off-by-one perto da virada de mês nas
// 3 primeiras horas UTC do dia, que ainda são o dia anterior em SP).
export function nextMonthStartSaoPauloIso(now: Date): string {
  const spNow = new Date(now.getTime() - 3 * 60 * 60 * 1000)
  const nextMonthUtcMidnightSp = Date.UTC(spNow.getUTCFullYear(), spNow.getUTCMonth() + 1, 1, 3, 0, 0, 0)
  return new Date(nextMonthUtcMidnightSp).toISOString()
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
): Promise<'sent' | 'rescheduled' | 'exhausted' | 'cancelled' | 'skipped_volume_limit' | 'skipped_no_subscription'> {
  const now = deps.now ?? new Date()
  const nowIso = now.toISOString()

  // Fix 3 (CRITICAL, review final whole-branch, Task 16): reivindicação
  // atômica ANTES de qualquer revalidação -- substitui o SELECT simples que
  // havia aqui. Sem isso, se o round-trip (pg_net + chamada real de e-mail/
  // WhatsApp) passar dos 5min do intervalo do cron (migration 554), a MESMA
  // schedule_id podia ser despachada de novo por uma segunda invocação
  // concorrente antes da primeira terminar de processar -- duplicando o
  // envio. Lease de 15min (3x o intervalo do cron) -- sobrescrito pelo
  // scheduled_for real (próximo agendamento, ou deixado como está se virou
  // sent/exhausted/cancelled) assim que o processamento normal abaixo
  // terminar. 0 linhas reivindicadas = outra invocação já pegou esta
  // schedule_id, ou ela deixou de ser pending/vencida entre o cron
  // selecionar e este processamento rodar -- aborta sem reprocessar.
  const leaseExpiry = new Date(now.getTime() + 15 * 60 * 1000).toISOString()
  const { data: claimedRows, error: claimError } = await supabase
    .from('pipeline_followup_schedule')
    .update({ scheduled_for: leaseExpiry })
    .eq('id', scheduleId)
    .eq('status', 'pending')
    .lte('scheduled_for', nowIso)
    .select('*')
  if (claimError) {
    console.error(`[pipeline-followup] falha ao reivindicar agendamento vencido (schedule=${scheduleId}):`, claimError?.message)
  }
  const schedule = Array.isArray(claimedRows) ? claimedRows[0] : null
  if (!schedule) return 'cancelled'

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

  // Achado HIGH H3 (auditoria paridade 2026-10-02): este caminho (cron,
  // migration 554) rodava fora de processEventTriggers/processScheduledTriggers
  // -- os 2 únicos pontos do motor que checam check_subscription_active --
  // então uma org suspensa continuava recebendo follow-up por inatividade
  // indefinidamente. Não altera scheduled_for: a reivindicação atômica no
  // topo já empurrou pra +15min (lease), então a próxima rodada do cron
  // reavalia naturalmente sem precisar de lógica de reagendamento própria.
  const { data: subStatus, error: subErr } = await supabase.rpc('check_subscription_active', { p_org_id: lead.org_id })
  if (subErr || subStatus !== 'ok') {
    console.warn(`[pipeline-followup] follow-up pulado — org=${lead.org_id} sem assinatura ativa (schedule=${scheduleId}, ${subErr ? 'erro na checagem: ' + subErr.message : subStatus})`)
    return 'skipped_no_subscription'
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
  if (!underVolumeLimit) {
    // Fix 2 (CRITICAL, review final): sem isto, a linha ficava pending (com
    // scheduled_for no passado, ou no lease de 15min do Fix 3 acima) -- o
    // cron (migration 554) reselecionava a MESMA linha a cada 5min pelo
    // resto do mês inteiro. Com até 200 linhas por rodada, uma única org
    // estourando o volume entupia a fila pra TODAS as orgs. Empurra pro 1º
    // dia do PRÓXIMO mês (meia-noite horário de São Paulo) -- só volta a ser
    // candidata quando o teto resetar no mês seguinte. status continua
    // 'pending' (não é cancelamento, é só adiamento).
    const { error: pushError } = await supabase.from('pipeline_followup_schedule')
      .update({ scheduled_for: nextMonthStartSaoPauloIso(now) })
      .eq('id', scheduleId)
    if (pushError) {
      console.error(`[pipeline-followup] falha ao empurrar agendamento pro próximo mês (teto de volume, schedule=${scheduleId}):`, pushError?.message)
    }
    return 'skipped_volume_limit'
  }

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

  // Fix 1 (CRITICAL, review final): processFollowupDue nunca escrevia
  // status='sent' -- a contagem do teto de volume (checagem acima,
  // volumeLimitCheck) filtra por status='sent' e por isso NUNCA enxergava
  // envios do caminho inactivity, só do caminho immediate (que já insere
  // esta linha companion desde a Task 5/8, ver onLeadStatusChanged acima).
  // Linha de AUDITORIA separada da linha de agendamento original (que segue
  // seu ciclo normal de pending/exhausted logo abaixo) -- inserida
  // incondicionalmente após a tentativa de envio (sucesso ou falha
  // capturada acima), mesmo padrão já documentado no topo do arquivo pro
  // caminho immediate: o custo real já ocorreu ou a tentativa já contou pro
  // volume do mês, independente do envio ter "funcionado" de verdade.
  const { error: auditSentError } = await supabase.from('pipeline_followup_schedule').insert({
    org_id: schedule.org_id, lead_id: schedule.lead_id, rule_id: schedule.rule_id,
    scheduled_for: nowIso, attempts_sent: 1, status: 'sent', last_sent_at: nowIso,
  })
  if (auditSentError) {
    console.error(`[pipeline-followup] falha ao registrar envio inactivity para auditoria de volume (schedule=${scheduleId}, rule=${rule.id}):`, auditSentError?.message)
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
