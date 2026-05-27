-- Migration 081: Rate limiting por instância no WhatsApp webhook.
--
-- Um atacante (ou Evolution API misconfigured) pode inundar o endpoint
-- com mensagens fabricadas para qualquer instância, consumindo CPU e
-- disparando automações desnecessárias. O limite de 120 requests/minuto
-- por instância é generoso para uso legítimo mas bloqueia floods.

CREATE TABLE IF NOT EXISTS public.webhook_rate_counters (
  instance_id  UUID         NOT NULL,
  window_start TIMESTAMPTZ  NOT NULL,
  count        INTEGER      NOT NULL DEFAULT 0,
  CONSTRAINT webhook_rate_counters_pkey PRIMARY KEY (instance_id, window_start)
);

ALTER TABLE public.webhook_rate_counters DISABLE ROW LEVEL SECURITY;

-- Incrementa o contador da janela atual (1 minuto) e retorna true se
-- ainda está dentro do limite.
CREATE OR REPLACE FUNCTION public.check_webhook_rate_limit(
  p_instance_id    UUID,
  p_limit          INTEGER DEFAULT 120,
  p_window_seconds INTEGER DEFAULT 60
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_window TIMESTAMPTZ;
  v_count  INTEGER;
BEGIN
  -- Trunca ao minuto atual (janela deslizante simples)
  v_window := date_trunc('minute', NOW());

  INSERT INTO webhook_rate_counters (instance_id, window_start, count)
    VALUES (p_instance_id, v_window, 1)
    ON CONFLICT (instance_id, window_start) DO UPDATE
      SET count = webhook_rate_counters.count + 1
    RETURNING count INTO v_count;

  RETURN v_count <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.check_webhook_rate_limit(UUID, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_webhook_rate_limit(UUID, INTEGER, INTEGER) TO service_role;

-- Limpa janelas antigas a cada hora (mantém últimos 5 minutos)
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-webhook-rate-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-webhook-rate-cleanup',
  '*/30 * * * *',
  $$ DELETE FROM public.webhook_rate_counters WHERE window_start < NOW() - INTERVAL '5 minutes'; $$
);
