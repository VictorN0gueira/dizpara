import type { InteractiveMessage } from '@/shared/lib/interactive/types'

export type Plan = 'basico' | 'inicial' | 'pro' | 'business'
export type TriggerEventType = 'lead_created' | 'lead_status_changed' | 'scheduled' | 'form_submitted' | 'tag_added' | 'message_received'
export type TriggerActionType = 'send_whatsapp' | 'send_email' | 'add_tag' | 'change_status' | 'remove_tag' | 'add_note' | 'send_webhook' | 'assign_to_group' | 'update_score' | 'ai_qualify_lead'
export type CustomFieldType = 'text' | 'number' | 'date' | 'boolean' | 'select'
export type MessageDirection = 'inbound' | 'outbound'
export type MessageStatus = 'pending' | 'delivered' | 'read' | 'failed'
export type OrgRole = 'owner' | 'admin' | 'member'
export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'canceling' | 'incomplete' | 'incomplete_expired' | 'unpaid' | 'paused'
export type EmailProvider = 'smtp' | 'gmail' | 'outlook'
export type WhatsAppStatus = 'disconnected' | 'qr_pending' | 'connected' | 'error'
// 'vendido' é permitido no banco desde a migration 410 (bug latente: faltava
// aqui). Os 5 são os estágios de SISTEMA do pipeline dinâmico (migration
// 546/547) -- um lead pode estar num estágio CUSTOMIZADO da org também,
// por isso DbLead.status (abaixo) é `string`, não `LeadStatus`. Use
// LeadStatus só onde a âncora de sistema é intencional (ex.: mapear
// intenção da IA -> status, filtros fixos de sistema).
export type LeadStatus = 'novo' | 'em_contato' | 'qualificado' | 'descartado' | 'vendido'
export type CampaignChannel = 'email' | 'whatsapp'
export type CampaignStatus = 'rascunho' | 'agendada' | 'enviando' | 'concluida' | 'pausada' | 'erro'
export type SendSpeed = 'muito_lento' | 'lento' | 'medio' | 'rapido'
export type CampaignType = 'prospecting' | 'marketing' | 'sequence'
export type RecipientStatus = 'pendente' | 'processando' | 'enviado' | 'falhou' | 'pulado' | 'abriu' | 'clicou'
export type CampaignStepStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'error'
export type StepDelayCondition = 'always' | 'if_not_opened' | 'if_not_clicked' | 'if_not_replied'
export type LogLevel = 'info' | 'warn' | 'error'
export type NotificationType = 'info' | 'success' | 'warning' | 'error'
// Bloco C da API oficial do WhatsApp (migration 516/521) -- valores reais do
// CHECK constraint de whatsapp_templates, confirmados lendo o schema (não
// adivinhados). 'SERVICE' existe em whatsapp_conversation_prices/
// whatsapp_official_usage_log mas NUNCA em whatsapp_templates.category --
// só MARKETING/UTILITY/AUTHENTICATION são categorias válidas de TEMPLATE
// (a Meta não permite criar template de categoria SERVICE).
export type WhatsAppTemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
export type WhatsAppUsageCategory = WhatsAppTemplateCategory | 'SERVICE'
export type WhatsAppTemplateStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled'
export type WhatsAppTemplateParameterFormat = 'POSITIONAL' | 'NAMED'

export interface DbOrganization {
  id: string
  name: string
  slug: string
  plan: Plan
  leads_used: number
  leads_limit: number
  extra_leads: number
  extra_ai_qualifications: number
  leads_cycle_start: string | null
  suspended_at: string | null
  suspended_reason: string | null
  suspended_by: string | null
  next_cleanup_at: string | null
  cleanup_email_sent_at: string | null
  created_at: string
  updated_at: string
  // Mensagens interativas (migration 307) — feature flag de rollout controlado
  interactive_messages_enabled: boolean
  // Cota de campanhas WhatsApp disparadas por ciclo (migrations 279/375) —
  // type drift real: colunas existem desde a 279, nunca foram adicionadas aqui.
  whatsapp_campaigns_used: number
  whatsapp_campaign_limit: number
  // Contexto de negócio para IA de qualificação (migration 457) — ver
  // docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegments: string[] | null
  business_subsegment_custom: string | null
  business_description: string | null
  // Kill-switch do canal oficial da Meta (migration 522, Bloco E) — bloqueio
  // administrativo que barra só o ENVIO (checkOfficialWhatsAppEligibility),
  // nunca a conexão em si. Adicionado à interface pro frontend do usuário
  // comum poder avisar o bloqueio ANTES de tentar disparar, em vez de só
  // descobrir depois pelo error_kind='meta_org_blocked' no destinatário
  // falho — RLS de organizations já libera leitura da própria org
  // (org_isolation_read: id = my_org_id()), e get_my_org_context() já
  // devolve a linha inteira via to_jsonb(o), então não precisou de RPC nova.
  official_whatsapp_blocked: boolean
  official_whatsapp_blocked_reason: string | null
  // Limites customizados por org (migration 536) -- plano Business "sob
  // medida": NULL = usa o padrão do plan_resource_limit() do plano; um
  // número = override definido pelo superadmin pra essa org específica.
  // get_my_org_context() já devolve a linha inteira via to_jsonb(o), então
  // não precisou de RPC nova (mesmo padrão de official_whatsapp_blocked
  // acima).
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
  // IA qualificadora por ferramentas (migration 550) -- toggle mestre;
  // escrito só via RPC set_ai_pipeline_tools_enabled (UPDATE direto em
  // organizations é fechado desde a migration 035). get_my_org_context()
  // já devolve a linha inteira via to_jsonb(o).
  ai_pipeline_tools_enabled: boolean
}

export interface DbPlatformAdmin {
  user_id: string
  granted_by: string | null
  granted_at: string
  notes: string | null
}

export type AdminAction =
  | 'update_org_plan'
  | 'update_org_leads'
  | 'create_user_org'
  | 'suspend_org'
  | 'unsuspend_org'
  | 'grant_admin'
  | 'revoke_admin'
  | 'rename_org'
  | 'reset_org_leads_cycle'
  | 'delete_org'
  | 'update_user_profile'
  | 'reset_user_password'
  | 'delete_user'
  // Novas ações admin
  | 'extend_grace_period'
  | 'reset_ai_quota'
  | 'disconnect_wa_instances'
  | 'grant_trial'
  | 'create_org_member'
  | 'adjust_whatsapp_campaign_limit'
  | 'reset_whatsapp_campaign_quota'
  | 'grant_refund_exception'
  | 'update_org_storage_cap'
  | 'update_org_resource_limits'
  | 'recount_leads_stored'
  | 'set_wa_warmup_level'
  // Fase 9 do plano Anti-ban v3
  | 'set_wa_risk_profile'
  | 'clear_wa_throttle'
  | 'get_wa_instance_health'
  | 'get_wa_instance_events'
  | 'get_wa_ip_pool_status'
  // Correção pós-plano (2026-07-31): reconciliação de conexão sob demanda
  | 'force_recheck_wa_connection'
  // Ultimate Code Review Fase 6: cota extra manual persistente (leads/IA)
  | 'grant_extra_leads'
  | 'grant_extra_ai_qualifications'
  | 'revoke_extra_leads'
  | 'revoke_extra_ai_qualifications'
  // Transferir membro entre orgs
  | 'transfer_member'
  // Bloco E: kill-switch administrativo do canal WhatsApp Oficial (Meta)
  | 'set_official_whatsapp_blocked'
  // Bloco 7 (Fase 2): reconciliação de webhook Meta via painel admin
  | 'reconcile_meta_webhook'
  // Fase 10 do plano mestre do servidor MCP (2026-10-21): controle de abuso
  // sobre tokens de API/conexões MCP/webhooks de uma org
  | 'admin_revoke_connection'
  | 'admin_disable_webhook_endpoint'
  | 'admin_set_org_mcp_enabled'

export interface DbAdminAuditLog {
  id: string
  admin_id: string
  action: AdminAction
  target_org_id: string | null
  target_user_id: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  metadata: Record<string, unknown> | null
  ip_address: string | null
  created_at: string
}

export type PermissionKey =
  | 'can_access_connections'
  | 'can_access_billing'
  | 'can_access_automations'
  | 'can_manage_campaigns'
  | 'can_manage_forms'
  | 'can_access_radar'
  | 'can_access_pipeline'
  | 'can_access_calendar'
  | 'can_access_smart_lists'
  | 'can_export_leads'
  | 'can_delete_leads'
  // API pública (tokens e webhooks). Owner/admin: true; member: false por padrão
  // -- fica FORA da lista MEMBER_DEFAULT_TRUE de OrgContext.hasPermission, do
  // has_permission() em SQL e de _shared/permissions.ts, então nenhuma delas
  // precisa de regra nova.
  | 'can_manage_api_tokens'
  // "Enriquecer pelo site" (migration 607). Owner/admin: true; member: TRUE por padrão (como as demais permissões de uso do dia a dia) —
  // por isso entra nas listas MEMBER_DEFAULT_TRUE de OrgContext.hasPermission, do has_permission() em SQL e de _shared/permissions.ts.
  | 'can_enrich_leads'

export interface DbProfile {
  id: string
  org_id: string
  name: string
  role: OrgRole
  avatar_url: string | null
  accepted_terms_at: string | null
  terms_version: string | null
  permissions: Partial<Record<PermissionKey, boolean>>
  theme_preference: 'light' | 'dark' | null
  email_marketing_opt_in: boolean
  created_at: string
  updated_at: string
}

export interface DbSubscription {
  id: string
  org_id: string
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  status: SubscriptionStatus
  plan: Plan
  current_period_start: string | null
  current_period_end: string | null
  grace_period_end: string | null
  cancel_at_period_end: boolean
  // Preço RECORRENTE real da assinatura (migration 588), gravado pelo stripe-webhook
  // a partir do price no Stripe. Opcionais/null: antes do primeiro evento do webhook
  // a tela cai no mapa de preços de venda do plano. Fonte única do valor mostrado
  // em "Plano atual" e na estimativa de reembolso (quem assinou num price legado
  // paga menos que o preço de venda atual).
  price_amount_cents?: number | null
  price_currency?: string | null
  price_interval?: string | null
  created_at: string
  updated_at: string
}

export interface DbEmailConfig {
  id: string
  org_id: string
  name: string
  provider: EmailProvider
  smtp_host: string | null
  smtp_port: number | null
  smtp_user: string | null
  smtp_password: string | null
  from_name: string
  from_email: string
  gmail_refresh_token: string | null
  is_verified: boolean
  created_at: string
}

export interface DbWhatsAppInstance {
  id: string
  org_id: string
  instance_name: string
  phone_number: string | null
  status: WhatsAppStatus
  // Nullable desde a migration 515 -- instância provider='meta_official' não
  // usa Evolution, então não tem URL/key.
  evolution_url: string | null
  evolution_key: string | null
  qr_code: string | null
  connected_at: string | null
  webhook_registered: boolean
  created_at: string
  // Fase 3/4 do plano Anti-ban v3 (migrations 348/349)
  risk_profile: 'conservador' | 'equilibrado' | 'agressivo' | 'livre'
  throttle_reason: string | null
  throttle_until: string | null
  // Fase 0 da API oficial do WhatsApp (migration 515/516) -- distingue o
  // provedor da instância; os campos abaixo só têm valor quando 'meta_official'.
  provider: 'evolution' | 'meta_official'
  waba_id: string | null
  phone_number_id: string | null
  display_phone_number: string | null
  quality_rating: string | null
  messaging_limit_tier: string | null
  // Apelido puramente visual (migration 520) -- nunca enviado pra Evolution/Meta.
  display_name: string | null
  // Bloco D da API oficial do WhatsApp -- coexistência (migration 523).
  // Tri-state: true=coexistência confirmada com a Meta (nunca chamar
  // /register nesse número), false=Cloud API pura confirmada, null=ainda
  // não determinado. platform_type espelha o campo homônimo da Graph API.
  is_on_biz_app: boolean | null
  platform_type: string | null
  // Fase 3 (Bloco 1, migration 532) -- saúde/pagamento derivados de
  // health_status da Graph API. billing_status NÃO é tempo real (pode ficar
  // horas desatualizado, achado ao vivo 2026-09-24/25) -- tratar como aviso.
  billing_status: 'unknown' | 'ok' | 'missing' | 'limited' | 'blocked'
  billing_checked_at: string | null
  waba_currency: string | null
  waba_health: Record<string, unknown> | null
}

// 'website' = achado nas páginas públicas do próprio site do lead (enriquecimento pelo site, migrations 605–607)
export type LeadEmailSource = 'google_maps' | 'manual' | 'csv' | 'rdap' | 'website' | null

export interface ScoreFactor {
  factor: string   // ex: 'rating_excellent', 'has_email'
  delta: number    // contribuição (positiva ou negativa)
  count?: number   // opcional — usado em 'category_match'
}

export type ScoringSensitivity = 'conservador' | 'equilibrado' | 'agressivo'

// Espelho de AiNoteEntry em supabase/functions/_shared/ai-notes.ts — manter em sincronia.
export interface AiNoteEntry {
  data: string
  origem: 'perfil' | 'resposta_whatsapp' | 'gatilho' | 'legado'
  classificacao: string | null
  sentimento: 'positivo' | 'neutro' | 'negativo' | null
  confianca: number | null
  pontos_fortes: string[]
  pontos_atencao: string[]
  recomendacao: string | null
  altera_pipeline: boolean
  texto_legado: string | null
}

export interface DbLead {
  id: string
  org_id: string
  name: string
  email: string | null
  email_source: LeadEmailSource
  phone: string | null
  category: string | null
  address: string | null
  city: string | null
  state: string | null
  website: string | null
  // Enriquecimento pelo site do lead (migrations 605–607). OPCIONAIS: as listas não selecionam estas colunas; só o modal do lead as lê.
  instagram_url?: string | null
  facebook_url?: string | null
  linkedin_url?: string | null
  whatsapp_link?: string | null
  site_enriched_at?: string | null
  site_enriched_result?: string | null
  rating: number | null
  review_count: number | null
  business_status: string | null
  source: string
  source_id: string | null
  tags: string[]
  // Pipeline dinâmico (migration 546/547): pode ser um dos 5 estágios de
  // sistema (LeadStatus) ou o slug de um estágio CUSTOMIZADO da org -- por
  // isso `string`, não `LeadStatus`. Resolver label/cor sempre via
  // getStatusConfig() (src/shared/lib/leadStatusConfig.ts), nunca indexando
  // um Record<LeadStatus,...> direto com este campo.
  status: string
  custom_fields: Record<string, unknown>
  photo_url: string | null
  lead_score: number | null
  score_factors: ScoreFactor[] | null
  score_updated_at: string | null
  // Favoritos + contato manual + notas (migration 039)
  is_favorite: boolean
  favorited_at: string | null
  notes: string | null
  // Anotações automáticas da IA — separadas das notas pessoais (migration 310)
  ai_notes: AiNoteEntry[] | null
  // Opt-out / blacklist (migration 044)
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
  unsubscribed_at: string | null
  unsubscribed_reason: 'opt_out' | 'hard_bounce' | 'spam_report' | 'manual' | null
  // Pausa/sinalização automática de pedido de parada (migration 290, Fase 2.4)
  contact_pause_at: string | null
  contact_pause_reason: string | null
  contact_flag_at: string | null
  contact_flag_reason: string | null
  // CNPJ enrichment (migration 047)
  cnpj: string | null
  company_name: string | null
  company_size: string | null
  company_cnae: string | null
  company_state: string | null
  company_status: string | null
  // CNPJ enrichment — campos extras (migration 292)
  company_legal_nature: string | null
  company_founded_at: string | null
  company_capital_social: number | null
  company_tax_regime: string | null
  // LGPD consent (migration 093)
  consent_given: boolean
  consent_at: string | null
  // Multi-usuário (migration 137)
  assigned_to: string | null
  created_by: string | null
  // Radar de Oportunidades (migration 191)
  radar_status: 'pendente' | 'aceito' | 'arquivado' | null
  radar_monitor_id: string | null
  // Validação de WhatsApp (migration 176)
  whatsapp_valid: boolean | null
  whatsapp_validated_at: string | null
  // Lock de processamento assíncrono (migration 109)
  processing_at: string | null
  // LGPD — apagamento de dados (migration 086)
  lgpd_erased_at: string | null
  created_at: string
}

export interface DbCampaign {
  id: string
  org_id: string
  name: string
  channel: CampaignChannel
  status: CampaignStatus
  subject: string | null
  body_html: string | null
  body_text: string | null
  email_config_id: string | null
  whatsapp_instance_id: string | null
  // Vinculo campanha->template aprovado da Meta (migration 525, Fase 2
  // Bloco 2) -- so faz sentido quando o canal final usa uma instancia
  // provider='meta_official'; null pra Evolution/e-mail ou quando a
  // campanha Meta usa texto livre (janela de 24h).
  whatsapp_template_id: string | null
  scheduled_at: string | null
  started_at: string | null
  completed_at: string | null
  total_recipients: number
  sent_count: number
  failed_count: number
  media_url: string | null
  media_type: string | null
  // Anti-ban settings
  send_speed: SendSpeed
  daily_limit: number | null
  random_interval: boolean
  work_hours_start: string | null
  work_hours_end: string | null
  end_at: string | null
  send_optout_footer: boolean
  sent_today: number
  sent_today_date: string | null
  pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | 'org_suspended' | 'wa_disconnected' | 'quality_degraded' | 'template_pending' | 'template_unavailable' | 'meta_billing' | null
  body_variants: { body: string; interactive?: InteractiveMessage | null }[] | null
  ab_winner_variant: number | null
  ab_test_sample_pct: number
  ab_test_eval_hours: number
  ab_winner_selected_at: string | null
  open_count: number
  click_count: number
  campaign_type: CampaignType
  // Multi-usuário (migration 138)
  created_by: string | null
  started_by: string | null
  created_at: string
  updated_at: string
  next_batch_at: string | null
  notes: string | null
  mention_all_groups: boolean
  // Mensagens interativas (migration 307)
  interactive: InteractiveMessage | null
  // Campanhas recorrentes (migration 449)
  schedule_id: string | null
  occurrence_number: number | null
  audience_snapshot: Record<string, unknown> | null
  // Fase 3 (Bloco 1, migration 531) -- null = legado (inferido: tem
  // whatsapp_template_id -> 'template', senão 'free'). Ver
  // _shared/whatsapp/template-bindings.ts (Bloco 2) pro shape de v1.
  message_mode: 'template' | 'free' | 'combined' | null
  template_bindings: Record<string, unknown> | null
}

export type CampaignScheduleFreq = 'daily' | 'weekly' | 'monthly'
export type CampaignScheduleAudienceKind = 'smart_list' | 'lead_group' | 'manual' | 'whatsapp_groups'
export type CampaignScheduleDisabledReason =
  | 'user' | 'max_occurrences' | 'ends_at' | 'consecutive_failures' | 'consecutive_skips' | 'plan_downgrade'

export interface DbCampaignSchedule {
  id: string
  org_id: string
  created_by: string | null
  name: string
  notes: string | null
  freq: CampaignScheduleFreq
  interval_n: number
  by_weekday: number | null
  by_monthday: number | null
  at_time: string
  timezone: string
  starts_on: string
  ends_at: string | null
  max_occurrences: number | null
  enabled: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_outcome: string | null
  last_message: string | null
  run_count: number
  skip_count: number
  consecutive_failures: number
  consecutive_skips: number
  disabled_reason: CampaignScheduleDisabledReason | null
  notify_on_success: boolean
  audience_kind: CampaignScheduleAudienceKind
  audience_smart_list_id: string | null
  audience_filters: Record<string, unknown> | null
  audience_lead_group_id: string | null
  audience_lead_ids: string[] | null
  audience_wa_groups: Array<{ jid: string; name: string }> | null
  favorites_user_id: string | null
  audience_max_recipients: number | null
  on_audience_overflow: 'skip' | 'truncate'
  channel: 'email' | 'whatsapp'
  campaign_type: 'prospecting' | 'marketing' | 'sequence'
  whatsapp_instance_id: string | null
  email_config_id: string | null
  campaign_template: Record<string, unknown>
  steps_template: unknown[]
  instance_configs_template: unknown[]
  occurrence_end_after_hours: number | null
  est_duration_minutes: number | null
  skip_if_instance_busy: boolean
  created_at: string
  updated_at: string
}

export interface DbCampaignScheduleRun {
  id: string
  schedule_id: string
  org_id: string
  due_at: string
  ran_at: string
  outcome: string
  campaign_id: string | null
  occurrence_number: number | null
  recipients_resolved: number | null
  message: string | null
  created_at: string
}

export type RecipientErrorKind =
  // WhatsApp
  | 'invalid_number'
  | 'invalid_format'
  | 'instance_disconnected'
  | 'instance_unauthorized'
  | 'send_timeout'
  | 'interactive_degraded'
  | 'missing_phone'
  | 'unsupported_by_provider'
  // Achado ao vivo na Fase 3 (Bloco 1, 2026-09-25): send-whatsapp/index.ts e
  // send-email/index.ts gravam esses 3 valores em error_kind de verdade
  // (confirmado via grep), mas eles nunca tinham entrado neste union --
  // só apareceram porque PERMANENT_ERROR_KINDS virou Set<RecipientErrorKind>
  // e o compilador acusou o drift (mesma classe de bug já documentada no
  // CLAUDE.md, agora pega automaticamente em vez de precisar de auditoria).
  | 'lead_deleted'
  | 'lead_discarded'
  | 'invalid_phone'
  // Email
  | 'recipient_invalid'
  | 'recipient_inexistent'
  | 'recipient_blocked'
  | 'auth_failure'
  | 'quota_exceeded'
  | 'connection'
  | 'tls_error'
  | 'relay_denied'
  | 'missing_email'
  // Compartilhados
  | 'rate_limited'
  | 'server_error'
  | 'network'
  | 'deduped_today'
  | 'unknown'
  // API oficial da Meta (WhatsAppErrorKind em _shared/send-errors.ts).
  // 'billing_not_configured' foi espelhado primeiro (Bloco F, Task 2: card de
  // conexão precisa consultar com tipagem correta). Os 6 restantes foram
  // reconciliados na Task 4 (bloco de custo real + breakdown de erro do
  // CampaignDetail) -- fecha o gap rastreado em
  // project_group_unavailable_frontend_mirror_gap_2026_09_20.
  | 'billing_not_configured'
  | 'group_unavailable'
  | 'outside_24h_window'
  | 'template_invalid'
  | 'meta_quality_red'
  | 'meta_org_blocked'
  | 'meta_plan_ineligible'
  // Fase 3 (Bloco 1): mesma reconciliação de sempre -- ver
  // supabase/functions/_shared/send-errors.ts pro kind completo.
  | 'media_unavailable'
  | 'meta_marketing_limited'
  | 'marketing_opted_out'
  // BSUID (abril/2026): 131062 -- ver supabase/functions/_shared/send-errors.ts.
  | 'bsuid_unsupported'
  // Achado real (2026-10-21): destinatário é o mesmo número conectado à
  // instância remetente -- ver supabase/functions/_shared/send-errors.ts.
  | 'self_send_blocked'

export interface DbCampaignRecipient {
  id: string
  org_id: string
  campaign_id: string
  lead_id: string | null
  recipient_type: 'lead' | 'wa_group'
  group_jid: string | null
  group_name: string | null
  step_id: string | null
  status: RecipientStatus
  sent_at: string | null
  error_msg: string | null
  error_kind: RecipientErrorKind | null
  variant_index: number | null
  whatsapp_instance_id: string | null
  retry_count: number
  retry_after: string | null
  attempted_at: string | null
  claimed_at: string | null
  replied_at: string | null
  created_at: string
  // Mensagens interativas (migration 307)
  interactive_kind: string | null
  interactive_degraded: boolean
  interactive_degraded_reason: string | null
  // Fase 3 (Bloco 1, migration 531) -- qual variante foi de fato usada no
  // envio deste destinatário (combined pode variar por lead).
  message_variant: 'template' | 'free' | null
  // migration 347 -- id da mensagem (wamid/keyId) devolvido pelo provider no
  // envio; usado pra correlacionar recibo de entrega/leitura e, a partir do
  // Bloco 7 da Fase 3, pra resolver a origem de um clique via `context.id`
  // do payload da Meta (Nível 1 da cascata em meta-whatsapp-webhook).
  wa_message_id: string | null
}

// migration 307 -- métrica de clique em botão/lista de uma interativa
// (Bloco 4 da migration, Fase 8 da feature original). Só INSERT via
// service_role (webhooks) -- RLS só permite SELECT pra authenticated.
export interface DbCampaignButtonEvent {
  id: string
  org_id: string
  campaign_id: string
  recipient_id: string | null
  button_id: string
  button_label: string
  declared_intent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano' | 'parar' | null
  clicked_at: string
}

export type InstanceLimitAction = 'wait' | 'redistribute'
export type InstanceConfigStatus = 'active' | 'paused_limit' | 'paused_user' | 'paused_error'

export interface DbCampaignInstanceConfig {
  id: string
  campaign_id: string
  step_id: string | null
  instance_id: string
  split_pct: number
  sort_order: number
  on_limit_action: InstanceLimitAction
  next_batch_at: string | null
  status: InstanceConfigStatus
  created_at: string
  // Join: disponível quando select inclui whatsapp_instances(*)
  whatsapp_instances?: {
    id: string
    instance_name: string
    phone_number: string | null
  }
}

export interface DbCampaignStep {
  id: string
  campaign_id: string
  org_id: string
  step_order: number
  channel: CampaignChannel
  subject: string | null
  body_html: string | null
  body_text: string | null
  media_url: string | null
  media_type: string | null
  email_config_id: string | null
  whatsapp_instance_id: string | null
  // Vinculo passo->template aprovado da Meta (migration 525, Fase 2 Bloco 2)
  // -- mesma semantica de DbCampaign.whatsapp_template_id, por passo de
  // sequencia.
  whatsapp_template_id: string | null
  delay_hours: number
  delay_condition: StepDelayCondition
  status: CampaignStepStatus
  started_at: string | null
  completed_at: string | null
  total_sent: number
  total_failed: number
  retry_count: number
  created_at: string
  updated_at: string
  // Mensagens interativas (migration 307)
  interactive: InteractiveMessage | null
  // Fase 3 (Bloco 1, migration 531) -- mesma semântica de DbCampaign, por
  // passo de sequência.
  message_mode: 'template' | 'free' | 'combined' | null
  template_bindings: Record<string, unknown> | null
}

export interface DbLeadGroup {
  id: string
  org_id: string
  name: string
  description: string | null
  color: string
  icon: string
  created_at: string
  updated_at: string
}

export interface DbWhatsappGroupAdmin {
  jid: string
  is_super_admin: boolean
}

export interface DbWhatsappGroup {
  id: string
  org_id: string
  instance_id: string
  group_jid: string
  name: string
  picture_url: string | null
  participant_count: number | null
  is_announce: boolean
  is_favorite: boolean
  last_synced_at: string
  created_at: string
  updated_at: string
  description: string | null
  group_created_at: string | null
  owner_jid: string | null
  admins: DbWhatsappGroupAdmin[]
  is_restricted: boolean
  invite_code: string | null
  invite_fetched_at: string | null
}

// Retorno da RPC whatsapp_group_campaign_stats (migration 277) — usada pelo
// contador de campanhas nos cards da lista e pelos KPIs do detalhe do grupo.
export interface WhatsappGroupCampaignStats {
  group_jid: string
  campaign_count: number
  last_sent_at: string | null
  sent_count: number
  failed_count: number
}

export interface DbLeadGroupMember {
  id: string
  group_id: string
  lead_id: string
  org_id: string
  added_at: string
}

export interface DbNotification {
  id: string
  org_id: string
  user_id: string | null
  title: string
  body: string
  type: NotificationType
  read: boolean
  link: string | null
  category: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export interface TriggerAction {
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
}

export interface DbLeadCustomFieldDefinition {
  id: string
  org_id: string
  name: string
  key: string
  field_type: CustomFieldType
  options: string[] | null
  sort_order: number
  created_at: string
}

export type ScheduledSearchStatus = 'pending' | 'running' | 'completed' | 'failed' | 'canceled'

export interface DbScheduledSearch {
  id: string
  org_id: string
  created_by: string | null
  query: string
  location: string
  max_results: number
  scheduled_at: string
  status: ScheduledSearchStatus
  started_at: string | null
  completed_at: string | null
  error_msg: string | null
  inserted_count: number
  skipped_count: number
  api_calls_used: number
  inserted_lead_ids: string[]
  viewed_at: string | null
  created_at: string
}

export interface DbWhatsAppMessage {
  id: string
  org_id: string
  instance_id: string | null
  lead_id: string | null
  // BSUID (migration 602, abril/2026): `phone` é NULL na mensagem de um contato que
  // ocultou o telefone (usuário com username) -- aí `contact_bsuid` identifica o contato.
  phone: string | null
  contact_bsuid?: string | null
  contact_parent_bsuid?: string | null
  direction: MessageDirection
  body: string
  media_url: string | null
  media_type: string | null
  status: MessageStatus
  external_id: string | null
  sent_at: string
  created_at: string
  // Mensagens interativas (migration 307)
  interactive_reply: Record<string, unknown> | null
  interactive_sent: InteractiveMessage | null
}

// Bloco C da API oficial do WhatsApp (migration 516, parameter_format
// adicionado na 521) -- CRUD via supabase/functions/manage-whatsapp-templates.
// `components`/`variable_map` ficam como `unknown[]`/`string[]` propositalmente
// -- o shape de `components` é o formato de template da própria Graph API da
// Meta (array de objetos {type, text, example?, ...}), não um contrato nosso;
// `variable_map` é um array de nomes do vocabulário de
// src/shared/lib/messageVariables.ts (ex.: ['nome', 'empresa']), na ordem dos
// placeholders {{1}}/{{2}}... (POSITIONAL) ou {{nome}}/{{empresa}}... (NAMED).
export interface DbWhatsAppTemplate {
  id: string
  org_id: string
  instance_id: string
  meta_template_id: string | null
  name: string
  language: string
  category: WhatsAppTemplateCategory
  status: WhatsAppTemplateStatus
  rejection_reason: string | null
  components: unknown[]
  variable_map: string[]
  parameter_format: WhatsAppTemplateParameterFormat
  created_at: string
  synced_at: string | null
  // Fase 3 (Bloco 1, migration 530) -- templates ricos: mídia por
  // componente, contestação e edição.
  media_assets: Record<string, unknown>
  rejection_recommendation: string | null
  appeal_requested_at: string | null
  last_edited_at: string | null
  source: 'dizpara' | 'imported'
}

// Preço de referência por país/categoria de conversa (migration 516) --
// importado à mão pela Meta não expor cotação em tempo real; hoje só existem
// linhas pra country='BR' (migration 522). Leitura liberada pra todo
// authenticated (não é dado por-org).
export interface DbWhatsAppConversationPrice {
  id: string
  country: string
  category: WhatsAppUsageCategory
  price_usd: number
  effective_from: string
  source: string | null
  created_at: string
}

// Metering de custo real da API oficial (migration 516) -- gravado só pelo
// service_role (webhook da Meta), leitura liberada pra própria org OU
// platform admin. org_id/instance_id são nullable (ON DELETE SET NULL) --
// uma linha histórica sobrevive à exclusão da instância/org.
// Usado pelo Bloco F (Task 2, card de conexão) pra somar custo do ciclo.
// campaign_id (migration 525) permite vínculo EXATO por campanha -- usado
// pelo Bloco 5 (Fase 2) pra substituir a aproximação antiga por
// instância+período. wamid (migration 522) é a chave real de dedup sob o
// modelo de cobrança PMP (por mensagem), já que conversation_id sozinho
// deixou de ser único o suficiente.
export interface DbWhatsAppOfficialUsageLog {
  id: string
  org_id: string | null
  instance_id: string | null
  campaign_id: string | null
  conversation_id: string | null
  category: WhatsAppUsageCategory
  country: string | null
  cost_usd: number
  billable: boolean
  created_at: string
  wamid: string | null
}

export interface DbCampaignLog {
  id: string
  campaign_id: string
  org_id: string
  level: LogLevel
  message: string
  metadata: Record<string, unknown> | null
  created_at: string
}

export interface DbCampaignEvent {
  id: string
  campaign_id: string
  org_id: string
  step_id: string | null
  event_type: string
  severity: 'info' | 'warning' | 'error' | 'success'
  message: string | null
  metadata: Record<string, unknown>
  created_at: string
}

export interface DbCampaignButtonEvent {
  id: string
  org_id: string
  campaign_id: string
  recipient_id: string | null
  button_id: string
  button_label: string
  declared_intent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano' | 'parar' | null
  clicked_at: string
}

export interface SmartListRule {
  field: 'status' | 'lead_score' | 'tags' | 'city' | 'state' | 'source' |
         'has_email' | 'has_phone' | 'is_favorite' |
         'unsubscribed_email' | 'unsubscribed_whatsapp'
  op: 'eq' | 'neq' | 'gte' | 'lte' | 'contains' | 'not_contains'
  value: string
}

export interface SmartListDefinition {
  operator: 'AND'
  rules: SmartListRule[]
}

export interface DbSmartList {
  id: string
  org_id: string
  name: string
  color: string
  filters: SmartListDefinition
  // Multi-usuário (migration 138)
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface CaptureFormField {
  key: string
  label: string
  type: 'text' | 'email' | 'phone' | 'textarea' | 'select' | 'number'
       | 'rating' | 'multiple_choice' | 'yes_no' | 'date'
  required: boolean
  options?: string[]       // select e multiple_choice
  placeholder?: string
  description?: string     // help text abaixo do label
  scale?: 5 | 10           // rating: 5=estrelas, 10=NPS
  multi_select?: boolean   // multiple_choice: seleção múltipla
  max_length?: number      // text, textarea
}

export interface DbCaptureForm {
  id: string
  org_id: string
  slug: string
  title: string
  subtitle: string | null
  description: string | null
  fields: CaptureFormField[]
  theme_color: string
  background_color: string
  button_text: string
  active: boolean
  confirmation_message: string
  redirect_url: string | null
  submit_count: number
  layout: 'classic' | 'step'
  // Multi-usuário (migration 138)
  created_by: string | null
  created_at: string
  updated_at: string
}

// Eventos de conversão dos Formulários de Captura (migration 287). Tabela
// append-only: cliente só lê (SELECT), gravação é feita pela Edge Function
// track-form-event via service_role.
export interface DbFormEvent {
  id: string
  form_id: string
  org_id: string
  event_type: 'view' | 'step' | 'submit'
  step_index: number | null
  session_id: string | null
  created_at: string
}

// Retorno do RPC get_org_members
export interface DbOrgMember {
  id: string
  name: string
  email: string
  role: OrgRole
  avatar_url: string | null
  created_at: string
  permissions: Partial<Record<PermissionKey, boolean>>
}

// Convites de equipe (tabela org_invites)
export interface DbOrgInvite {
  id: string
  email: string
  role: 'admin' | 'member'
  expires_at: string
  accepted_at: string | null
  invited_by_name: string | null
  created_at: string
}

export interface DbEmailTrackingLink {
  id: string
  recipient_id: string
  campaign_id: string
  org_id: string
  original_url: string
  clicked_at: string | null
  created_at: string
}

// ── Extra domain types ────────────────────────────────────────────────────────

export interface DbTag {
  id: string
  org_id: string
  name: string
  created_at: string
}

export interface DbTrigger {
  id: string
  org_id: string
  name: string
  event_type: TriggerEventType
  conditions: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
  actions: TriggerAction[]
  enabled: boolean
  is_system: boolean
  is_seed_default: boolean
  paused_by_admin: boolean
  last_run_at: string | null
  run_count: number
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DbLeadScoringConfig {
  org_id: string
  category_keywords: string[]
  priority_tags: string[]
  sensitivity: ScoringSensitivity
  updated_at: string
}

export interface DbPipelineStage {
  id: string
  org_id: string
  // Pipeline dinâmico (migration 546/547): pode ser um dos 5 estágios de
  // sistema (LeadStatus) ou um slug customizado da org.
  status: string
  label: string
  color: string
  position: number
  is_system: boolean
  kind: 'entrada' | 'em_andamento' | 'ganho' | 'perda' | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

// Regras da IA qualificadora por estágio (migration 550). `status` é o slug
// do estágio (sistema ou customizado) -- não é FK física, ver a migration.
export interface DbAiPipelineStageRule {
  org_id: string
  status: string
  instructions: string | null
  can_move_stage: boolean
  can_tag: boolean
  can_edit_lead: boolean
  can_add_note: boolean
  created_at: string
  updated_at: string
}

// Follow-up configurável por estágio do pipeline (migration 552, Plano 3/3).
export interface DbPipelineFollowupRule {
  id: string
  org_id: string
  status: string
  trigger_type: 'immediate' | 'inactivity'
  delay_hours: number | null
  repeat_interval_hours: number | null
  max_attempts: number
  channel_type: 'email' | 'whatsapp'
  email_config_id: string | null
  instance_id: string | null
  message_body: string
  whatsapp_template_id: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface DbPipelineFollowupSchedule {
  id: string
  org_id: string
  lead_id: string
  rule_id: string
  scheduled_for: string
  attempts_sent: number
  status: 'pending' | 'sent' | 'cancelled' | 'exhausted'
  last_sent_at: string | null
  created_at: string
}

export interface DbRadarMonitor {
  id: string
  org_id: string
  created_by: string | null
  query: string
  location: string
  max_per_scan: number
  scan_interval_days: number
  active: boolean
  last_scan_at: string | null
  created_at: string
}

export interface DbLeadFavorite {
  id: string
  user_id: string
  lead_id: string
  org_id: string
  created_at: string
}

export interface DbLeadSearchHistory {
  id: string
  org_id: string
  user_id: string
  query: string
  location: string
  max_results: number
  searched_at: string
}

export interface DbFlowAutomation {
  id: string
  org_id: string
  created_by: string | null
  name: string
  description: string | null
  enabled: boolean
  nodes: unknown[]
  edges: unknown[]
  viewport: Record<string, unknown>
  trigger_type: string | null
  trigger_types: string[] | null
  run_count: number
  last_run_at: string | null
  created_at: string
  updated_at: string
}

export interface DbFlowAutomationRun {
  id: string
  flow_id: string
  org_id: string
  lead_id: string | null
  triggered_by: string
  status: 'running' | 'success' | 'error' | 'skipped' | 'pending'
  error_msg: string | null
  started_at: string
  finished_at: string | null
  duration_ms: number | null
  nodes_log: unknown[]
}

export interface DbAiAgentCredential {
  id: string
  org_id: string
  created_by: string | null
  provider: 'anthropic' | 'openai' | 'gemini' | 'groq' | 'openrouter' | 'deepseek' | 'grok'
  name: string
  vault_secret_id: string
  created_at: string
}

// Fase 26.6 (Ultimate Code Review): credencial de nó HTTP no Vault — mesmo
// padrão de DbAiAgentCredential, sem "provider" (não é atrelada a um
// serviço de IA fixo).
export interface DbHttpToolCredential {
  id: string
  org_id: string
  created_by: string | null
  label: string | null
  vault_secret_id: string
  created_at: string
}

export interface DbAiAgentMessage {
  id: string
  org_id: string
  flow_id: string
  node_id: string
  lead_id: string | null
  role: 'user' | 'assistant'
  content: string
  tokens_used: number | null
  created_at: string
}

// Migrations 431 + 439
export interface DbPlatformErrorLog {
  id: string
  function_name: string
  error_message: string
  error_context: Record<string, unknown> | null
  org_id: string | null
  severity: 'error' | 'warning'
  created_at: string
  resolved_at: string | null
  resolved_by: string | null
}

export interface DbPlatformCampaignTemplate {
  id: string
  category: 'promocao' | 'novidade' | 'atualizacao' | 'outro'
  subject: string
  title: string
  badge_text: string | null
  body_text: string
  cta_label: string | null
  cta_url: string | null
  media_url: string | null
  media_type: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DbPlatformCampaignSend {
  id: string
  template_id: string
  sent_by: string | null
  sent_at: string
  recipient_count: number
  success_count: number
  failure_count: number
}

export interface DbBlogPost {
  id: string
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  published: boolean
  source_url: string | null
  cover_image_url: string | null
  cover_image_alt: string | null
  created_at: string
  updated_at: string
}

// ── TableDef helper ───────────────────────────────────────────────────────────

type TableDef<R, I, U> = {
  Row: R & Record<string, unknown>
  Insert: I & Record<string, unknown>
  Update: U & Record<string, unknown>
  Relationships: {
    foreignKeyName: string
    columns: string[]
    isOneToOne?: boolean
    referencedRelation: string
    referencedColumns: string[]
  }[]
}

// ── RPC function definitions ──────────────────────────────────────────────────

type FnDef<A, R> = {
  Args: A
  Returns: R
}

export interface Database {
  public: {
    Tables: {
      organizations: TableDef<
        DbOrganization,
        Omit<DbOrganization, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbOrganization, 'id' | 'created_at'>>
      >
      profiles: TableDef<
        DbProfile,
        Omit<DbProfile, 'created_at' | 'updated_at'>,
        Partial<Omit<DbProfile, 'id' | 'created_at'>>
      >
      subscriptions: TableDef<
        DbSubscription,
        Omit<DbSubscription, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbSubscription, 'id' | 'created_at'>>
      >
      email_configs: TableDef<
        DbEmailConfig,
        Partial<Omit<DbEmailConfig, 'id' | 'created_at'>>,
        Partial<Omit<DbEmailConfig, 'id' | 'created_at'>>
      >
      whatsapp_instances: TableDef<
        DbWhatsAppInstance,
        Partial<Omit<DbWhatsAppInstance, 'id' | 'created_at'>>,
        Partial<Omit<DbWhatsAppInstance, 'id' | 'created_at'>>
      >
      whatsapp_groups: TableDef<
        DbWhatsappGroup,
        Partial<Omit<DbWhatsappGroup, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbWhatsappGroup, 'id' | 'created_at'>>
      >
      // Bloco F (Task 1) -- registrado aqui pra .from('whatsapp_templates')/
      // .from('whatsapp_conversation_prices') tiparem update/select de verdade
      // em vez de cair no fallback genérico do supabase-js (que resolve
      // Update pra `never` quando a tabela não está mapeada nesta interface).
      whatsapp_templates: TableDef<
        DbWhatsAppTemplate,
        Partial<Omit<DbWhatsAppTemplate, 'id' | 'created_at'>>,
        Partial<Omit<DbWhatsAppTemplate, 'id' | 'created_at'>>
      >
      whatsapp_conversation_prices: TableDef<
        DbWhatsAppConversationPrice,
        Partial<Omit<DbWhatsAppConversationPrice, 'id' | 'created_at'>>,
        Partial<Omit<DbWhatsAppConversationPrice, 'id' | 'created_at'>>
      >
      // Bloco F (Task 2) -- registrado pra .from('whatsapp_official_usage_log')
      // tipar o select do card de custo do ciclo; tabela é só-leitura pro
      // frontend (sem policy de INSERT/UPDATE/DELETE pra authenticated), mas
      // sem o registro aqui o Insert/Update caem no fallback `never` mesmo
      // assim -- mantém o mesmo Row pros três só por consistência com as
      // outras TableDef desta interface.
      whatsapp_official_usage_log: TableDef<
        DbWhatsAppOfficialUsageLog,
        Partial<Omit<DbWhatsAppOfficialUsageLog, 'id' | 'created_at'>>,
        Partial<Omit<DbWhatsAppOfficialUsageLog, 'id' | 'created_at'>>
      >
      leads: TableDef<
        DbLead,
        Partial<Omit<DbLead, 'id' | 'created_at'>>,
        Partial<Omit<DbLead, 'id' | 'created_at'>>
      >
      campaigns: TableDef<
        DbCampaign,
        Partial<Omit<DbCampaign, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbCampaign, 'id' | 'created_at'>>
      >
      campaign_recipients: TableDef<
        DbCampaignRecipient,
        Partial<Omit<DbCampaignRecipient, 'id' | 'created_at'>>,
        Partial<Omit<DbCampaignRecipient, 'id' | 'created_at'>>
      >
      campaign_button_events: TableDef<
        DbCampaignButtonEvent,
        Partial<Omit<DbCampaignButtonEvent, 'id' | 'clicked_at'>>,
        Partial<Omit<DbCampaignButtonEvent, 'id' | 'clicked_at'>>
      >
      campaign_steps: TableDef<
        DbCampaignStep,
        Partial<Omit<DbCampaignStep, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbCampaignStep, 'id' | 'created_at'>>
      >
      campaign_instance_configs: TableDef<
        DbCampaignInstanceConfig,
        Partial<Omit<DbCampaignInstanceConfig, 'id' | 'created_at'>>,
        Partial<Omit<DbCampaignInstanceConfig, 'id' | 'created_at'>>
      >
      campaign_schedules: TableDef<
        DbCampaignSchedule,
        Partial<Omit<DbCampaignSchedule, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbCampaignSchedule, 'id' | 'created_at'>>
      >
      campaign_schedule_runs: TableDef<
        DbCampaignScheduleRun,
        Omit<DbCampaignScheduleRun, 'id' | 'created_at'>,
        Partial<Omit<DbCampaignScheduleRun, 'id' | 'created_at'>>
      >
      campaign_logs: TableDef<
        DbCampaignLog,
        Omit<DbCampaignLog, 'id' | 'created_at'>,
        Partial<Omit<DbCampaignLog, 'id' | 'created_at'>>
      >
      lead_groups: TableDef<
        DbLeadGroup,
        Omit<DbLeadGroup, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbLeadGroup, 'id' | 'created_at'>>
      >
      lead_group_members: TableDef<
        DbLeadGroupMember,
        Omit<DbLeadGroupMember, 'id' | 'added_at'>,
        Partial<Omit<DbLeadGroupMember, 'id' | 'added_at'>>
      >
      lead_custom_field_definitions: TableDef<
        DbLeadCustomFieldDefinition,
        Omit<DbLeadCustomFieldDefinition, 'id' | 'created_at'>,
        Partial<Omit<DbLeadCustomFieldDefinition, 'id' | 'created_at'>>
      >
      lead_scoring_config: TableDef<
        DbLeadScoringConfig,
        DbLeadScoringConfig,
        Partial<DbLeadScoringConfig>
      >
      lead_favorites: TableDef<
        DbLeadFavorite,
        Omit<DbLeadFavorite, 'id' | 'created_at'>,
        Partial<Omit<DbLeadFavorite, 'id' | 'created_at'>>
      >
      lead_search_history: TableDef<
        DbLeadSearchHistory,
        Omit<DbLeadSearchHistory, 'id'>,
        Partial<Omit<DbLeadSearchHistory, 'id'>>
      >
      notifications: TableDef<
        DbNotification,
        Omit<DbNotification, 'id' | 'created_at' | 'read'>,
        Partial<Omit<DbNotification, 'id' | 'created_at'>>
      >
      email_tracking_links: TableDef<
        DbEmailTrackingLink,
        Omit<DbEmailTrackingLink, 'id' | 'created_at'>,
        Partial<Omit<DbEmailTrackingLink, 'id' | 'created_at'>>
      >
      smart_lists: TableDef<
        DbSmartList,
        Partial<Omit<DbSmartList, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbSmartList, 'id' | 'created_at'>>
      >
      capture_forms: TableDef<
        DbCaptureForm,
        Partial<Omit<DbCaptureForm, 'id' | 'created_at' | 'updated_at' | 'submit_count'>>,
        Partial<Omit<DbCaptureForm, 'id' | 'created_at'>>
      >
      form_events: TableDef<
        DbFormEvent,
        Omit<DbFormEvent, 'id' | 'created_at'>,
        Partial<Omit<DbFormEvent, 'id' | 'created_at'>>
      >
      tags: TableDef<
        DbTag,
        Partial<Omit<DbTag, 'id' | 'created_at'>>,
        Partial<Omit<DbTag, 'id' | 'created_at'>>
      >
      triggers: TableDef<
        DbTrigger,
        Partial<Omit<DbTrigger, 'id' | 'created_at' | 'updated_at'>>,
        Partial<Omit<DbTrigger, 'id' | 'created_at'>>
      >
      pipeline_stages: TableDef<
        DbPipelineStage,
        // Achado do review de TypeScript: um Partial genérico (como
        // tags/triggers acima) tornava org_id/label opcionais também --
        // essas duas colunas NÃO têm default no banco, só status/is_system/
        // kind/deleted_at têm (trigger/default, migration 546). Tipo
        // cirúrgico: só as colunas com default real ficam opcionais.
        Omit<DbPipelineStage, 'id' | 'created_at' | 'updated_at' | 'status' | 'is_system' | 'kind' | 'deleted_at'>
          & Partial<Pick<DbPipelineStage, 'status' | 'is_system' | 'kind' | 'deleted_at'>>,
        Partial<Omit<DbPipelineStage, 'id' | 'created_at'>>
      >
      // Sem registro aqui, .from('ai_pipeline_stage_rules') cairia no
      // fallback genérico do supabase-js (Update resolve pra `never`).
      // Achado MEDIUM da review (Task 22): as 4 flags + instructions têm
      // DEFAULT real no banco (migration 550) -- só as colunas cirúrgicas
      // ficam opcionais no Insert, mesmo padrão já usado acima em
      // pipeline_stages (comentário "Achado do review de TypeScript").
      ai_pipeline_stage_rules: TableDef<
        DbAiPipelineStageRule,
        Omit<DbAiPipelineStageRule, 'created_at' | 'updated_at' | 'instructions' | 'can_move_stage' | 'can_tag' | 'can_edit_lead' | 'can_add_note'>
          & Partial<Pick<DbAiPipelineStageRule, 'instructions' | 'can_move_stage' | 'can_tag' | 'can_edit_lead' | 'can_add_note'>>,
        Partial<Omit<DbAiPipelineStageRule, 'org_id' | 'status' | 'created_at'>>
      >
      pipeline_followup_rules: TableDef<
        DbPipelineFollowupRule,
        Omit<DbPipelineFollowupRule, 'id' | 'created_at' | 'updated_at' | 'max_attempts' | 'is_active'>
          & Partial<Pick<DbPipelineFollowupRule, 'max_attempts' | 'is_active'>>,
        Partial<Omit<DbPipelineFollowupRule, 'id' | 'org_id' | 'created_at'>>
      >
      // Schedule só é lido pelo cliente (motor escreve via service_role) --
      // mas registra Insert/Update mesmo assim por completude de tipo,
      // nunca efetivamente chamado do frontend.
      pipeline_followup_schedule: TableDef<
        DbPipelineFollowupSchedule,
        Omit<DbPipelineFollowupSchedule, 'id' | 'created_at'>,
        Partial<Omit<DbPipelineFollowupSchedule, 'id' | 'org_id' | 'created_at'>>
      >
      radar_monitors: TableDef<
        DbRadarMonitor,
        Omit<DbRadarMonitor, 'id' | 'created_at' | 'last_scan_at'>,
        Partial<Omit<DbRadarMonitor, 'id' | 'created_at'>>
      >
      scheduled_searches: TableDef<
        DbScheduledSearch,
        Partial<Omit<DbScheduledSearch, 'id' | 'created_at'>>,
        Partial<Omit<DbScheduledSearch, 'id' | 'created_at'>>
      >
      org_invites: TableDef<
        DbOrgInvite,
        Omit<DbOrgInvite, 'id' | 'created_at'>,
        Partial<Omit<DbOrgInvite, 'id' | 'created_at'>>
      >
      platform_admins: TableDef<
        DbPlatformAdmin,
        DbPlatformAdmin,
        Partial<DbPlatformAdmin>
      >
      admin_audit_log: TableDef<
        DbAdminAuditLog,
        Omit<DbAdminAuditLog, 'id' | 'created_at'>,
        Partial<Omit<DbAdminAuditLog, 'id' | 'created_at'>>
      >
      flow_automations: TableDef<
        DbFlowAutomation,
        Partial<Omit<DbFlowAutomation, 'id' | 'created_at' | 'updated_at' | 'run_count'>>,
        Partial<Omit<DbFlowAutomation, 'id' | 'created_at'>>
      >
      flow_automation_runs: TableDef<
        DbFlowAutomationRun,
        Omit<DbFlowAutomationRun, 'id' | 'started_at'>,
        Partial<Omit<DbFlowAutomationRun, 'id' | 'started_at'>>
      >
      platform_error_log: TableDef<
        DbPlatformErrorLog,
        Omit<DbPlatformErrorLog, 'id' | 'created_at'>,
        Partial<Omit<DbPlatformErrorLog, 'id' | 'created_at'>>
      >
      platform_campaign_templates: TableDef<
        DbPlatformCampaignTemplate,
        Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbPlatformCampaignTemplate, 'id' | 'created_at' | 'updated_at'>>
      >
      platform_campaign_sends: TableDef<
        DbPlatformCampaignSend,
        Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>,
        Partial<Omit<DbPlatformCampaignSend, 'id' | 'sent_at'>>
      >
      blog_posts: TableDef<
        DbBlogPost,
        Omit<DbBlogPost, 'id' | 'created_at' | 'updated_at'>,
        Partial<Omit<DbBlogPost, 'id' | 'created_at' | 'updated_at'>>
      >
    }
    Views: Record<string, never>
    Functions: {
      campaign_stats: FnDef<Record<string, never>, { totalEnviados: number; totalFailed: number; concluidas: number } | null>
      lead_score_stats: FnDef<Record<string, never>, { hot: number; warm: number; cold: number; total: number; avg: number } | null>
      get_leads_by_day_30: FnDef<Record<string, never>, { date: string; leads: number }[]>
      get_leads_by_state_30: FnDef<Record<string, never>, { state: string; count: number }[]>
      get_my_ai_quota: FnDef<Record<string, never>, { count: number; limit: number; plan: string; pct: number; resets_in?: number } | null>
      // Agregado anônimo (migration 609) -- zero org_id/user_id, qualquer org vê o mesmo ranking.
      // Migration 610 (achado MEDIUM do security-reviewer): a contagem exata
      // saiu do retorno -- com poucos clientes ativos, consultar repetidamente
      // revelava qual cidade um concorrente específico buscou e quando. A UI
      // nunca mostrou esse número.
      get_top_cities_this_month: FnDef<{ p_limit?: number }, { codigo_ibge: string }[]>
      get_my_org_context: FnDef<Record<string, never>, { profile: DbProfile | null; org: DbOrganization | null; subscription: DbSubscription | null } | null>
      // Veredito do banco sobre o pagamento: 'ok' | 'payment_overdue' | 'canceled' | 'suspended' | 'no_subscription'.
      // Para usuário logado só aceita a PRÓPRIA org (qualquer outra devolve 'no_subscription'). Tipado como string:
      // a tela trata valor desconhecido como bloqueado (paymentGate.ts).
      check_subscription_active: FnDef<{ p_org_id: string }, string>
      is_platform_admin: FnDef<Record<string, never>, boolean>
      recalculate_all_lead_scores: FnDef<Record<string, never>, number>
      toggle_lead_favorite: FnDef<{ p_lead_id: string }, boolean>
      rename_tag: FnDef<{ p_old: string; p_new: string }, void>
      delete_tag: FnDef<{ p_tag: string }, void>
      pause_campaign: FnDef<{ p_id: string }, string>
      resume_campaign: FnDef<{ p_id: string }, void>
      restart_campaign: FnDef<{ p_id: string }, number>
      delete_campaign: FnDef<{ p_campaign_id: string }, void>
      delete_custom_field_definition: FnDef<{ p_field_id: string }, { ok: boolean; error?: string; leads_cleaned?: number }>
      delete_pipeline_stage: FnDef<{ p_org_id: string; p_status: string; p_reassign_to: string }, { success: boolean; leads_reassigned: number }>
      update_campaign_instance_split: FnDef<{
        p_campaign_id: string
        p_entries: { instance_id: string; split_pct: number; sort_order: number }[]
        p_on_limit_action: InstanceLimitAction
        p_step_id: string | null
      }, void>
      radar_accept_opportunity: FnDef<{ p_lead_ids: string[] }, void>
      radar_archive_opportunity: FnDef<{ p_lead_ids: string[] }, void>
      radar_monitor_stats: FnDef<Record<string, never>, {
        monitor_id: string; found: number; accepted: number; archived: number; pending: number; accept_rate: number
      }[]>
      update_org_name: FnDef<{ p_new_name: string }, void>
      update_org_business_segment: FnDef<{ p_segment: string }, { ok: boolean; org_id: string }>
      update_org_business_context: FnDef<{
        p_segment: string | null
        p_segment_custom: string | null
        p_subsegments: string[] | null
        p_subsegment_custom: string | null
        p_description: string | null
      }, { ok: boolean; org_id: string }>
      bulk_add_tags_to_leads: FnDef<{ p_lead_ids: string[]; p_tags: string[] }, void>
      bulk_add_tags: FnDef<{ p_lead_ids: string[]; p_tags: string[] }, number>
      bulk_remove_tags: FnDef<{ p_lead_ids: string[]; p_tags: string[] }, number>
      get_analytics_ai_qualify: FnDef<Record<string, never>, unknown>
      get_analytics_funnel: FnDef<Record<string, never>, unknown>
      get_analytics_kpis: FnDef<Record<string, never>, unknown>
      get_analytics_leads_over_time: FnDef<Record<string, never>, unknown>
      get_analytics_sources: FnDef<Record<string, never>, unknown>
      get_analytics_reply_rate: FnDef<Record<string, never>, unknown>
      get_analytics_team: FnDef<Record<string, never>, unknown>
      get_analytics_top_campaigns: FnDef<Record<string, never>, unknown>
      get_instance_campaign_stats: FnDef<Record<string, never>, unknown>
      get_instance_health: FnDef<Record<string, never>, unknown>
      campaign_error_breakdown: FnDef<{ p_campaign_id: string }, { error_kind: string; count: number }[]>
      campaign_interactive_summary: FnDef<{ p_campaign_id: string }, { sent_count: number; degraded_count: number; clicked_count: number }[]>
      campaign_button_breakdown: FnDef<{ p_campaign_id: string }, { button_label: string; declared_intent: string | null; count: number }[]>
      get_leads_contacted_today: FnDef<{ p_lead_ids: string[]; p_instance_id: string }, { lead_id: string }[]>
      campaign_benchmark: FnDef<{ p_campaign_id: string }, {
        sample_size: number | null
        avg_delivery_rate: number | null
        avg_failure_rate: number | null
        avg_open_rate: number | null
        avg_click_rate: number | null
        avg_duration_seconds: number | null
        rank: number | null
        total_ranked: number | null
      }>
      channel_best_send_hour: FnDef<{ p_channel: string }, {
        best_hour: number | null
        reply_rate: number | null
        sample_size: number | null
      }>
      whatsapp_group_campaign_stats: FnDef<{ p_instance_id: string }, WhatsappGroupCampaignStats[]>
      // Fase 26.1 (Ultimate Code Review): incrementa campaigns.total_recipients
      // de forma atômica — usada quando recipients são inseridos numa campanha
      // JÁ CRIADA (Radar.tsx "aceitar e enviar"; advance-sequence do lado do
      // backend usa a mesma RPC via service_role).
      increment_campaign_total_recipients: FnDef<{ p_campaign_id: string; p_org_id: string; p_delta: number }, void>
      // Materializa uma ocorrência de campaign_schedule (migration 451).
      // ATENÇÃO: REVOKE ALL FROM authenticated/anon, GRANT só a service_role
      // -- só o cron/Edge Function pode chamar de fato. O tipo existe aqui pra
      // qualquer chamada (mesmo que hoje só sirva de referência/erro esperado)
      // tipar sem `as never`/`as any`.
      create_campaign_schedule_occurrence: FnDef<{ p_schedule_id: string; p_due_at: string }, {
        outcome: 'created' | 'skipped_overlap' | 'skipped_audience_overflow' | 'skipped_empty_audience' | 'error'
        message?: string
        campaign_id?: string
        occurrence_number?: number
        recipients_resolved?: number
      }>
      // Wrapper autorizado (migration 454) pro botão "Disparar agora" em
      // CampaignScheduleDetail.tsx: confere org_id/owner-admin e repassa pra
      // create_campaign_schedule_occurrence acima. GRANT a authenticated.
      fire_campaign_schedule_now: FnDef<{ p_schedule_id: string }, {
        outcome: 'created' | 'skipped_overlap' | 'skipped_audience_overflow' | 'skipped_empty_audience' | 'error'
        message?: string
        campaign_id?: string
        occurrence_number?: number
        recipients_resolved?: number
      }>
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
