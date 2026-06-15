-- Migration 198: Adiciona retry_count em campaign_steps
--
-- O advance-sequence não notificava o usuário quando um step de sequência
-- falhava ao invocar a edge function de envio (send-whatsapp / send-email).
-- O step voltava silenciosamente para 'pending' e podia tentar infinitamente.
--
-- Com retry_count, o advance-sequence limita a 3 tentativas e notifica o
-- usuário após esgotar as retentativas, marcando o step como 'error'.
-- O status 'error' já existe no CHECK constraint desde a migration 130.

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS retry_count INT NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.campaign_steps.retry_count IS
  'Número de tentativas de invoke da edge function de envio. Após MAX_STEP_RETRIES (3) o step é marcado como error e o usuário é notificado.';
