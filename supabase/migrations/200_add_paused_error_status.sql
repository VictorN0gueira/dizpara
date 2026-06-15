-- Adiciona status 'paused_error' para instâncias que falharam por erro de conexão/circuit-breaker.
-- Necessário para que send-whatsapp possa marcar instâncias desconectadas sem violar o CHECK.
BEGIN;

ALTER TABLE public.campaign_instance_configs
  DROP CONSTRAINT campaign_instance_configs_status_check;

ALTER TABLE public.campaign_instance_configs
  ADD CONSTRAINT campaign_instance_configs_status_check
    CHECK (status IN ('active', 'paused_limit', 'paused_user', 'paused_error'));

COMMIT;
