import type { Database, DbPipelineFollowupRule } from '@/shared/types/database'

export const FOLLOWUP_MESSAGE_MAX = 2000

export interface FollowupRuleInput {
  trigger_type: 'immediate' | 'inactivity'
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: 'email' | 'whatsapp'
  email_config_id: string | null
  instance_id: string | null
  // Só relevante quando channel_type='whatsapp' e a instância escolhida é
  // provider='meta_official' -- fora da janela de 24h de resposta do lead,
  // a Graph API rejeita texto livre, exigindo um template aprovado.
  whatsapp_template_id: string | null
  message_body: string
}

export const DEFAULT_FOLLOWUP_RULE_INPUT: Readonly<FollowupRuleInput> = {
  trigger_type: 'immediate',
  delay_hours: null,
  repeat_interval_hours: null,
  max_attempts: 1,
  channel_type: 'email',
  email_config_id: null,
  instance_id: null,
  whatsapp_template_id: null,
  message_body: '',
}

// Fix 7 (IMPORTANT, review final): teto de bom senso em max_attempts -- o
// banco só tinha CHECK >= 1 (migration 552), sem teto superior, combinado
// com o Fix 1 (cap de volume mensal agora funcionando de verdade) ainda
// faltava uma trava na própria regra contra um valor absurdo configurado
// por engano (ex. 500 tentativas).
export const FOLLOWUP_MAX_ATTEMPTS_CAP = 10

// `isMetaOfficialInstance`: passado pelo chamador (que tem acesso à lista de
// instâncias com `provider`) -- esta função fica pura e não precisa
// conhecer a tabela whatsapp_instances. Default `false` preserva o
// comportamento pra quem ainda não migrou a chamada (ex. teste antigo).
export function validateFollowupRuleInput(input: FollowupRuleInput, isMetaOfficialInstance = false): string | null {
  if (input.trigger_type === 'inactivity') {
    if (input.delay_hours === null) return 'Informe depois de quantas horas sem resposta o follow-up deve ser enviado.'
    if (input.delay_hours <= 0) return 'O prazo precisa ser maior que zero.'
    if (input.max_attempts > FOLLOWUP_MAX_ATTEMPTS_CAP) return `O número máximo de tentativas não pode passar de ${FOLLOWUP_MAX_ATTEMPTS_CAP}.`
  }
  if (input.channel_type === 'email' && !input.email_config_id) return 'Escolha uma configuração de e-mail.'
  if (input.channel_type === 'whatsapp' && !input.instance_id) return 'Escolha uma conexão de WhatsApp.'
  // API oficial (Meta): o sistema verifica a janela de 24h de resposta do
  // lead no MOMENTO do envio (window-check.ts) -- texto livre funciona
  // normalmente se o lead respondeu recentemente. Só exigimos template aqui
  // pra 'inactivity', que por definição só dispara depois de um período SEM
  // resposta -- ou seja, a janela JÁ estará fechada sempre, sem exceção.
  // Pra 'immediate' o template fica opcional (mesmo padrão "opcional" já
  // usado em CampaignCreateModal.tsx) -- a UI mostra um aviso, não bloqueia.
  if (input.channel_type === 'whatsapp' && isMetaOfficialInstance && input.trigger_type === 'inactivity' && !input.whatsapp_template_id) {
    return 'Para a API oficial (Meta), um follow-up por inatividade exige um template aprovado (a janela de 24h já estará fechada).'
  }
  if (input.message_body.trim() === '') return 'Escreva o texto da mensagem.'
  if (input.message_body.length > FOLLOWUP_MESSAGE_MAX) return `A mensagem pode ter no máximo ${FOLLOWUP_MESSAGE_MAX} caracteres.`
  return null
}

const CHANNEL_LABELS: Record<FollowupRuleInput['channel_type'], string> = { email: 'E-mail', whatsapp: 'WhatsApp' }

export function summarizeFollowupRule(input: FollowupRuleInput): string {
  const channel = CHANNEL_LABELS[input.channel_type]
  if (input.trigger_type === 'immediate') return `Ao entrar no estágio · ${channel}`
  const base = `${input.delay_hours}h sem resposta · ${channel}`
  if (!input.repeat_interval_hours) return base
  return `${base} · repete a cada ${input.repeat_interval_hours}h, até ${input.max_attempts}x`
}

export type FollowupRuleRow = Omit<DbPipelineFollowupRule, 'created_at' | 'updated_at'>

// Fix 5 (IMPORTANT, review final whole-branch): tipo de retorno real da
// tabela (via `Database`) em vez de `Record<string, string | number |
// boolean | null>` -- a causa raiz do `as any` em `.upsert(...)`
// (usePipelineFollowupRules.ts) era esse tipo genérico demais, incompatível
// com o `Insert` que o supabase-js espera. `Insert` não inclui `id` (regra
// nova nunca tem id ainda) -- `& { id?: string }` cobre o caso de upsert
// (edição de regra existente, quando `ruleId` é passado).
type PipelineFollowupRuleInsert = Database['public']['Tables']['pipeline_followup_rules']['Insert'] & { id?: string }

export function toFollowupRuleUpsertRow(
  orgId: string,
  status: string,
  input: FollowupRuleInput,
  ruleId?: string,
): PipelineFollowupRuleInsert {
  return {
    ...(ruleId ? { id: ruleId } : {}),
    org_id: orgId,
    status,
    trigger_type: input.trigger_type,
    delay_hours: input.trigger_type === 'inactivity' ? input.delay_hours : null,
    repeat_interval_hours: input.trigger_type === 'inactivity' ? input.repeat_interval_hours : null,
    max_attempts: input.max_attempts,
    channel_type: input.channel_type,
    email_config_id: input.channel_type === 'email' ? input.email_config_id : null,
    instance_id: input.channel_type === 'whatsapp' ? input.instance_id : null,
    message_body: input.message_body.trim(),
    whatsapp_template_id: input.channel_type === 'whatsapp' ? input.whatsapp_template_id : null,
    is_active: true,
  }
}
