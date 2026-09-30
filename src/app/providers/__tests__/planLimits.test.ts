import { describe, it, expect } from 'vitest'
import {
  WHATSAPP_LIMITS,
  EMAIL_LIMITS,
  MONITOR_LIMITS,
  FLOW_AUTOMATIONS_LIMITS,
  TRIGGERS_LIMITS,
  CAMPAIGN_SCHEDULES_LIMITS,
  TEMPLATE_LIMITS,
  OFFICIAL_AUTOMATION_LIMITS,
} from '../OrgContext'

// Paridade entre as constantes do frontend e a função SQL plan_resource_limit()
// (supabase/migrations/452_campaign_schedules_plan_limit.sql, o CASE mais
// recente que a redefine). Os dois lados são mantidos manualmente em sync há
// anos — cada constante no OrgContext tem um comentário "manter em sync com
// migration NNN" — mas nada nunca verificou isso automaticamente.
//
// Migrations 230 e 417 já apagaram por engano recursos de outros planos ao
// fazer CREATE OR REPLACE sem colar o CASE inteiro (plan_resource_limit é um
// único CASE gigante). Migration 455 é um incidente real e mais recente do
// MESMO tipo de dessincronia entre camadas: seed_default_triggers cria 4
// automações de onboarding por org nova, mas nada contava isso corretamente
// contra o limite de 'triggers' do plano básico — o site parou de aceitar
// cadastro novo por 18 dias até alguém achar manualmente. Este teste existe
// pra pegar a PRÓXIMA vez que os dois lados divergirem, antes de virar
// incidente em produção.
//
// Fonte de verdade do lado SQL: copiado à mão da migration acima. Se você
// alterar plan_resource_limit(), atualize os valores abaixo NA MESMA hora —
// este teste não lê o banco (não há acesso a Postgres no ambiente de CI).
//
// whatsapp_instances.inicial subiu de 1 para 2 e os 3 recursos novos
// (whatsapp_templates, whatsapp_official_instances, official_automations)
// foram acrescentados pela migration 524 (WhatsApp API Oficial, Fase 2,
// Bloco 1) — valores confirmados ao vivo contra plan_resource_limit().
//
// Migration 535 (2026-09-30, pedido do usuário: remover restrição de tipo
// nativa/oficial em conexões WhatsApp) removeu o recurso
// 'whatsapp_official_instances' inteiramente (o sub-limite por tipo deixou
// de existir) e subiu whatsapp_instances.pro de 3 para 5 — valores
// confirmados ao vivo contra plan_resource_limit() antes de editar este
// teste.
const SQL_PLAN_RESOURCE_LIMIT = {
  email_configs: { basico: 1, inicial: 2, pro: 5, business: 10 },
  whatsapp_instances: { basico: 0, inicial: 2, pro: 5, business: 5 },
  flow_automations: { basico: 1, inicial: 5, pro: 10, business: 25 },
  triggers: { basico: 1, inicial: 5, pro: 10, business: 25 },
  radar_monitors: { basico: 1, inicial: 3, pro: 10, business: 9999 },
  campaign_schedules: { basico: 1, inicial: 3, pro: 10, business: 25 },
  whatsapp_templates: { basico: 0, inicial: 10, pro: 30, business: 100 },
  official_automations: { basico: 0, inicial: 2, pro: 5, business: 15 },
} as const

describe('paridade OrgContext <-> plan_resource_limit (SQL)', () => {
  it('EMAIL_LIMITS bate com plan_resource_limit(plan, \'email_configs\')', () => {
    expect(EMAIL_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.email_configs)
  })

  it('WHATSAPP_LIMITS bate com plan_resource_limit(plan, \'whatsapp_instances\')', () => {
    expect(WHATSAPP_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.whatsapp_instances)
  })

  it('FLOW_AUTOMATIONS_LIMITS bate com plan_resource_limit(plan, \'flow_automations\')', () => {
    expect(FLOW_AUTOMATIONS_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.flow_automations)
  })

  it('TRIGGERS_LIMITS bate com plan_resource_limit(plan, \'triggers\')', () => {
    expect(TRIGGERS_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.triggers)
  })

  it('MONITOR_LIMITS bate com plan_resource_limit(plan, \'radar_monitors\')', () => {
    expect(MONITOR_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.radar_monitors)
  })

  it('CAMPAIGN_SCHEDULES_LIMITS bate com plan_resource_limit(plan, \'campaign_schedules\')', () => {
    expect(CAMPAIGN_SCHEDULES_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.campaign_schedules)
  })

  it('TEMPLATE_LIMITS bate com plan_resource_limit(plan, \'whatsapp_templates\')', () => {
    expect(TEMPLATE_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.whatsapp_templates)
  })

  it('OFFICIAL_AUTOMATION_LIMITS bate com plan_resource_limit(plan, \'official_automations\')', () => {
    expect(OFFICIAL_AUTOMATION_LIMITS).toEqual(SQL_PLAN_RESOURCE_LIMIT.official_automations)
  })
})
