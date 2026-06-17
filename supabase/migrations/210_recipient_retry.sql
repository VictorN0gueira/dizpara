-- =============================================================================
-- Migration 210: retry_count em campaign_recipients
-- Permite retentar erros transitórios (server_error, network, rate_limited, etc.)
-- até 3 vezes antes de marcar definitivamente como 'falhou'.
-- =============================================================================

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS retry_count smallint NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.campaign_recipients.retry_count IS
  'Número de tentativas de reenvio já realizadas para este destinatário. '
  'Incrementado a cada falha transitória. Quando retry_count >= 3 o destinatário '
  'é marcado definitivamente como falhou, independente do error_kind.';

CREATE INDEX IF NOT EXISTS campaign_recipients_retry_eligible_idx
  ON public.campaign_recipients (campaign_id, status, retry_count)
  WHERE status = 'falhou' AND retry_count < 3;
