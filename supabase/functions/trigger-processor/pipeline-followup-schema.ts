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

export function isStageEligibleForFollowup(status: string): boolean {
  return !INELIGIBLE_FOLLOWUP_STATUSES.has(status)
}
