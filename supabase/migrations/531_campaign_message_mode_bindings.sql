-- Migration 531 — Fase 3: message_mode + template_bindings em campanha/passo
-- de sequência, message_variant no destinatário, e 3 pause_reason novos.
--
-- pause_reason vivo confirmado em 2026-09-25 (pg_get_constraintdef): 8
-- valores -- 'user','daily_limit','rate_limit','error','no_engagement',
-- 'org_suspended','wa_disconnected','quality_degraded'. Esta migration
-- cola os 8 + adiciona 3, nunca reescreve com uma lista antiga (armadilha
-- já documentada no CLAUDE.md).

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS message_mode text,
  ADD COLUMN IF NOT EXISTS template_bindings jsonb;
ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_message_mode_check CHECK (message_mode IS NULL OR message_mode IN ('template', 'free', 'combined')),
  ADD CONSTRAINT campaigns_template_bindings_check CHECK (template_bindings IS NULL OR jsonb_typeof(template_bindings) = 'object');

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS message_mode text,
  ADD COLUMN IF NOT EXISTS template_bindings jsonb;
ALTER TABLE public.campaign_steps
  ADD CONSTRAINT campaign_steps_message_mode_check CHECK (message_mode IS NULL OR message_mode IN ('template', 'free', 'combined')),
  ADD CONSTRAINT campaign_steps_template_bindings_check CHECK (template_bindings IS NULL OR jsonb_typeof(template_bindings) = 'object');

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS message_variant text;
ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT campaign_recipients_message_variant_check CHECK (message_variant IS NULL OR message_variant IN ('template', 'free'));

ALTER TABLE public.campaigns DROP CONSTRAINT campaigns_pause_reason_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check CHECK (
  pause_reason IS NULL OR pause_reason = ANY (ARRAY[
    'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement', 'org_suspended',
    'wa_disconnected', 'quality_degraded',
    'template_pending', 'template_unavailable', 'meta_billing'
  ])
);

COMMENT ON COLUMN public.campaigns.message_mode IS 'Fase 3: NULL = legado (inferido: tem template -> template, senão free). template=sempre paga; free=só dentro da janela 24h; combined=livre dentro/template fora.';
COMMENT ON COLUMN public.campaigns.template_bindings IS 'Fase 3: TemplateBindings v1 -- ver _shared/whatsapp/template-bindings.ts (Bloco 2)';
COMMENT ON COLUMN public.campaign_recipients.message_variant IS 'Fase 3: qual variante foi de fato usada no envio deste destinatário (combined pode variar por lead)';
