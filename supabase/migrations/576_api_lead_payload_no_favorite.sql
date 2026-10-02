-- Migration 576: api_lead_payload() deixa de enviar `is_favorite` nos webhooks.
--
-- CAUSA RAIZ (achado ao construir o módulo de leads da API, 2026-10-02): a coluna
-- leads.is_favorite é MORTA desde a migration 152 -- favorito é POR USUÁRIO
-- (tabela lead_favorites). O payload dos webhooks (migration 572) mandava essa
-- coluna morta, sempre `false`, enquanto GET /v1/leads devolve o favorito real
-- do dono do token: o mesmo lead aparecia com valores diferentes na API e no
-- webhook. Webhook é evento da ORGANIZAÇÃO, não de um usuário -- então o campo
-- simplesmente sai do payload (e de LEAD_PUBLIC_COLUMNS, que é espelho dele).
--
-- ARMADILHA DO CLAUDE.md: o corpo abaixo é a definição VIVA inteira (572) menos
-- a linha de is_favorite. Mesma assinatura => ACL preservado (service_role-only).

CREATE OR REPLACE FUNCTION public.api_lead_payload(l public.leads)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'id', l.id,
    'name', l.name,
    'email', l.email,
    'phone', l.phone,
    'category', l.category,
    'address', l.address,
    'city', l.city,
    'state', l.state,
    'website', l.website,
    'rating', l.rating,
    'review_count', l.review_count,
    'business_status', l.business_status,
    'cnpj', l.cnpj,
    'company_name', l.company_name,
    'company_size', l.company_size,
    'company_cnae', l.company_cnae,
    'company_state', l.company_state,
    'company_status', l.company_status,
    'company_legal_nature', l.company_legal_nature,
    'company_founded_at', l.company_founded_at,
    'company_capital_social', l.company_capital_social,
    'company_tax_regime', l.company_tax_regime,
    'source', l.source,
    'source_id', l.source_id,
    'status', l.status,
    'tags', to_jsonb(coalesce(l.tags, ARRAY[]::text[])),
    'notes', l.notes,
    'custom_fields', coalesce(l.custom_fields, '{}'::jsonb),
    'lead_score', l.lead_score,
    'assigned_to', l.assigned_to,
    'created_by', l.created_by,
    'whatsapp_valid', l.whatsapp_valid,
    'whatsapp_validated_at', l.whatsapp_validated_at,
    'unsubscribed_email', l.unsubscribed_email,
    'unsubscribed_whatsapp', l.unsubscribed_whatsapp,
    'unsubscribed_at', l.unsubscribed_at,
    'unsubscribed_reason', l.unsubscribed_reason,
    'consent_given', l.consent_given,
    'consent_at', l.consent_at,
    'created_at', l.created_at
  );
$$;

NOTIFY pgrst, 'reload schema';
