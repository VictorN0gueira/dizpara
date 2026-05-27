-- Migration 092: Adiciona 'outlook' como provider válido em email_configs
-- O wizard Outlook inseria provider='outlook' mas o CHECK constraint
-- da migration 001 só permitia 'smtp' e 'gmail'.

ALTER TABLE public.email_configs
  DROP CONSTRAINT IF EXISTS email_configs_provider_check;

ALTER TABLE public.email_configs
  ADD CONSTRAINT email_configs_provider_check
    CHECK (provider IN ('smtp', 'gmail', 'outlook'));

COMMENT ON CONSTRAINT email_configs_provider_check ON public.email_configs
  IS 'Provedores válidos: smtp (genérico), gmail, outlook (pessoal e Microsoft 365)';
