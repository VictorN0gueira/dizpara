// Follow-up configurável por estágio do pipeline (Plano 3/3, migration
// 552). Ver docs/superpowers/specs/2026-10-01-pipeline-followup-design.md.
export type FollowupTriggerType = 'immediate' | 'inactivity'
export type FollowupChannelType = 'email' | 'whatsapp'
export type FollowupScheduleStatus = 'pending' | 'sent' | 'cancelled' | 'exhausted'

export interface PipelineFollowupRule {
  id: string
  org_id: string
  status: string
  trigger_type: FollowupTriggerType
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: FollowupChannelType
  email_config_id: string | null
  instance_id: string | null
  message_body: string
  whatsapp_template_id: string | null
  is_active: boolean
}

export interface PipelineFollowupSchedule {
  id: string
  org_id: string
  lead_id: string
  rule_id: string
  scheduled_for: string
  attempts_sent: number
  status: FollowupScheduleStatus
  last_sent_at: string | null
}

// Estágios terminais (migration 546/550): não faz sentido "lembrar" um
// lead já descartado ou já vendido -- decisão de escopo confirmada com o
// dono na sessão de brainstorm.
export const INELIGIBLE_FOLLOWUP_STATUSES: ReadonlySet<string> = new Set(['descartado', 'vendido'])

// Achado HIGH da auditoria 2026-10-02: só excluir os 2 slugs de sistema
// deixava um estágio CUSTOMIZADO terminal (kind='ganho'/'perda', ex. um
// admin cria "Perdido p/ Concorrente") elegível a follow-up -- mesma classe
// de bug já corrigida em delete_pipeline_stage() (migration 555, que já
// olha a coluna `kind`, não só o slug) mas nunca replicada aqui. `kind` é
// nullable porque estágios de sistema não-terminais (ex. 'novo') têm kind
// null/'entrada'/'em_andamento' -- só 'ganho'/'perda' bloqueiam.
export function isStageEligibleForFollowup(status: string, kind: string | null): boolean {
  return !INELIGIBLE_FOLLOWUP_STATUSES.has(status) && kind !== 'ganho' && kind !== 'perda'
}
