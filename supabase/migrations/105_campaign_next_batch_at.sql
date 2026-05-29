-- ─────────────────────────────────────────────────────────────────────────────
-- 105: Agendamento de próximo lote — velocidades longas (4-20 min)
-- Problema: Edge Functions têm timeout de 150s — não podem esperar 4-20 min.
-- Solução: após enviar um lote, registrar next_batch_at e retornar.
--          Cron por minuto chama auto-resume-campaigns que retoma o lote.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Coluna de agendamento na tabela campaigns
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS next_batch_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_campaigns_next_batch
  ON public.campaigns (next_batch_at)
  WHERE status = 'enviando' AND next_batch_at IS NOT NULL;

-- 2. Função que dispara auto-resume-campaigns para lotes agendados
--    (reutiliza os vault secrets existentes de trigger_auto_resume_campaigns)
CREATE OR REPLACE FUNCTION public.trigger_resume_next_batch()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, vault
AS $$
DECLARE
  v_url   text;
  v_token text;
BEGIN
  SELECT decrypted_secret INTO v_url
  FROM vault.decrypted_secrets WHERE name = 'auto_resume_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR v_token IS NULL THEN
    RETURN; -- secrets não configurados, ignora silenciosamente
  END IF;

  PERFORM net.http_post(
    url      := v_url,
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{"trigger":"next_batch"}'::jsonb,
    timeout_milliseconds := 10000
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.trigger_resume_next_batch() TO service_role;

-- 3. Cron: toda minuto verifica campanhas com next_batch_at chegando
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-resume-next-batch') THEN
    PERFORM cron.unschedule('dizpara-resume-next-batch');
  END IF;
  PERFORM cron.schedule(
    'dizpara-resume-next-batch',
    '* * * * *',
    'SELECT public.trigger_resume_next_batch();'
  );
END $cron_setup$;
