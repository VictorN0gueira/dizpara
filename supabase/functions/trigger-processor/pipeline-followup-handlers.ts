// Hook incondicional em lead_status_changed (Plano 3/3) -- diferente do
// motor de automações clássico (triggers table), este caminho roda SEMPRE
// que o evento chega, independente de qualquer linha configurada em
// `triggers`. Ver fiação em index.ts (Task 8) e "Fatos verificados ao
// vivo" no topo do plano sobre o ponto de injeção.
import { isStageEligibleForFollowup, type PipelineFollowupRule } from './pipeline-followup-schema.ts'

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
