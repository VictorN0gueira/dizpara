import type { TriggerEventType, TriggerActionType } from '@/shared/types/database'

export interface AutomationTemplate {
  id: string
  name: string
  description: string
  icon: string
  color: string
  bgColor: string
  badge?: string
  event_type: TriggerEventType
  conditions?: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
  suggested_name: string
  plan_required?: 'pro' | 'business'
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'welcome-whatsapp',
    name: 'Boas-vindas no WhatsApp',
    description: 'Envia mensagem automática quando um novo lead é capturado.',
    icon: '👋',
    color: 'text-green-600 dark:text-green-400',
    bgColor: 'bg-green-500/10',
    badge: 'Popular',
    event_type: 'lead_created',
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Olá, {nome}! 👋\n\nVi que você tem interesse nos nossos serviços e gostaria de saber mais sobre como posso ajudar!\n\nQual o melhor momento para conversarmos? 📅',
    },
    suggested_name: 'Boas-vindas no WhatsApp',
  },
  {
    id: 'welcome-email',
    name: 'Boas-vindas por Email',
    description: 'Envia email de apresentação quando um lead é criado.',
    icon: '📧',
    color: 'text-brand-blue',
    bgColor: 'bg-brand-blue/10',
    event_type: 'lead_created',
    action_type: 'send_email',
    action_payload: {
      subject: 'Olá, {nome}! Bem-vindo(a) 👋',
      message: '<p>Olá, {nome}!</p><p>Que ótimo ter você aqui!</p>',
    },
    suggested_name: 'Boas-vindas por Email',
  },
  {
    id: 'followup-form',
    name: 'Follow-up após formulário',
    description: 'Envia WhatsApp quando alguém preenche seu formulário de captura.',
    icon: '📋',
    color: 'text-teal-600 dark:text-teal-400',
    bgColor: 'bg-teal-500/10',
    badge: 'Popular',
    event_type: 'form_submitted',
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Oi, {nome}! Acabei de receber seu contato pelo formulário. 😊\n\nQual seria o melhor horário para conversarmos?',
    },
    suggested_name: 'Resposta imediata ao formulário',
  },
  {
    id: 'tag-hot-lead',
    name: 'Marcar lead quente',
    description: 'Adiciona tag "quente" automaticamente quando um lead chega com score alto.',
    icon: '🔥',
    color: 'text-orange-600 dark:text-orange-400',
    bgColor: 'bg-orange-500/10',
    event_type: 'lead_created',
    conditions: { min_score: 70 },
    action_type: 'add_tag',
    action_payload: { tag: 'quente' },
    suggested_name: 'Tag: lead quente (score 70+)',
  },
  {
    id: 'qualify-status',
    name: 'Mover para qualificado',
    description: 'Quando uma tag "interesse" é adicionada, move o lead para "Qualificado".',
    icon: '✅',
    color: 'text-green-600 dark:text-green-400',
    bgColor: 'bg-green-500/10',
    event_type: 'tag_added',
    conditions: { tag: 'interesse' },
    action_type: 'change_status',
    action_payload: { status: 'qualificado' },
    suggested_name: 'Lead com interesse → Qualificado',
  },
  {
    id: 'reactivation-whatsapp',
    name: 'Reativação de lead frio',
    description: 'Envia WhatsApp quando lead é marcado como "descartado" para uma última tentativa.',
    icon: '♻️',
    color: 'text-amber-600 dark:text-amber-400',
    bgColor: 'bg-amber-500/10',
    event_type: 'lead_status_changed',
    conditions: { to_status: 'descartado' },
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Oi, {nome}! Tudo bem?\n\nSei que o momento pode não ter sido ideal antes, mas queria saber se ainda podemos ajudar de alguma forma. 😊',
    },
    suggested_name: 'Última tentativa — lead descartado',
  },
  {
    id: 'webhook-new-lead',
    name: 'Notificar sistema externo',
    description: 'Envia dados do novo lead para seu CRM, Zapier ou Make via webhook.',
    icon: '🔗',
    color: 'text-slate-600 dark:text-slate-400',
    bgColor: 'bg-slate-500/10',
    event_type: 'lead_created',
    action_type: 'send_webhook',
    action_payload: {
      url: '',
      payload: { lead_id: '{lead_id}', name: '{nome}', email: '{email}', phone: '{telefone}' },
    },
    suggested_name: 'Webhook: novo lead para CRM',
  },
  {
    id: 'followup-no-response',
    name: 'Lembrete de follow-up',
    description: 'Envia WhatsApp de acompanhamento quando lead fica "Em Contato" sem resposta.',
    icon: '⏰',
    color: 'text-violet-600 dark:text-violet-400',
    bgColor: 'bg-violet-500/10',
    event_type: 'lead_status_changed',
    conditions: { to_status: 'em_contato' },
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Oi, {nome}! 👋 Passando para saber se você teve a chance de analisar nossa proposta.\n\nPosso ajudar com alguma dúvida?',
    },
    suggested_name: 'Follow-up: lead em contato',
  },
]
