// Representação PÚBLICA de um lead na API (GET /leads, respostas de escrita) e
// nos webhooks.
//
// FONTE ÚNICA no banco: `api_lead_payload()` (migration 572) monta o mesmo
// objeto pros eventos lead.* -- esta lista TEM QUE ter as mesmas colunas, na
// mesma ordem (há teste de paridade em lead-fields.test.ts que lê o SQL).
// Assim o objeto que o integrador recebe em GET /leads é idêntico ao do
// webhook lead.created.
//
// `is_favorite` NÃO está aqui: favorito é POR USUÁRIO (lead_favorites; a coluna
// leads.is_favorite é morta desde a migration 152) e o payload espelha o webhook,
// que é da organização (migration 576). As respostas da API sobrepõem o favorito
// do dono do token (routes/leads-db.ts).
//
// Excluídos de propósito (nunca saem pela API):
//   score_factors, base_score, behavioral_score_delta   -- internos do scoring
//   ai_notes                                           -- anotações da IA
//   consent_ip, consent_user_agent, consent_notice_version -- evidência LGPD
//                                                         (dado do titular)
//   photo_url, photo_reference                         -- pode apontar pra terceiro
//   radar_status, radar_monitor_id, contact_pause_*, contact_flag_*,
//   processing_at, lgpd_erased_at, email_source, phone_digits

export const LEAD_PUBLIC_COLUMNS = [
  'id',
  'name',
  'email',
  'phone',
  'category',
  'address',
  'city',
  'state',
  'website',
  'rating',
  'review_count',
  'business_status',
  'cnpj',
  'company_name',
  'company_size',
  'company_cnae',
  'company_state',
  'company_status',
  'company_legal_nature',
  'company_founded_at',
  'company_capital_social',
  'company_tax_regime',
  'source',
  'source_id',
  'status',
  'tags',
  'notes',
  'custom_fields',
  'lead_score',
  'assigned_to',
  'created_by',
  'whatsapp_valid',
  'whatsapp_validated_at',
  'unsubscribed_email',
  'unsubscribed_whatsapp',
  'unsubscribed_at',
  'unsubscribed_reason',
  'consent_given',
  'consent_at',
  'created_at',
] as const

export type LeadPublicColumn = typeof LEAD_PUBLIC_COLUMNS[number]

/** String pronta pro `.select(...)` do PostgREST. */
export const LEAD_SELECT = LEAD_PUBLIC_COLUMNS.join(',')

export type LeadPublic = Record<LeadPublicColumn, unknown>
