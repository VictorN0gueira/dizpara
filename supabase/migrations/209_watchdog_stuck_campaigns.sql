-- =============================================================================
-- Migration 209: Watchdog para campanhas travadas em 'enviando'
-- Criado em: 2026-06-17
-- Problema: Campanhas podem ficar presas em status='enviando' com next_batch_at=NULL
--           quando a Edge Function trava/crasha logo no início (antes de setar
--           next_batch_at). O cron de 'next_batch' nunca as pega porque filtra
--           por next_batch_at IS NOT NULL.
-- Solução:  Cron a cada 5 min que chama auto-resume-campaigns com trigger='watchdog'.
--           A Edge Function seta next_batch_at=now() nas campanhas presas há >30min,
--           tornando-as elegíveis para o cron de next_batch no próximo minuto.
-- Padrão:   Mesmo padrão dos jobs 041 e 105 — vault.decrypted_secrets.
-- =============================================================================

-- Função que dispara o watchdog via pg_net
-- Reutiliza os vault secrets existentes:
--   'auto_resume_url'         = https://<ref>.supabase.co/functions/v1/auto-resume-campaigns
--   'internal_function_token' = token criado na migration 032
CREATE OR REPLACE FUNCTION public.trigger_watchdog_stuck_campaigns()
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

  IF v_url IS NULL OR length(v_url) = 0 THEN
    RAISE LOG '[watchdog] Vault secret "auto_resume_url" ausente, pulando';
    RETURN;
  END IF;

  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE LOG '[watchdog] Vault secret "internal_function_token" ausente, pulando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url      := v_url,
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{"trigger":"watchdog"}'::jsonb,
    timeout_milliseconds := 10000
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_watchdog_stuck_campaigns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_watchdog_stuck_campaigns() TO service_role;

-- Agendar watchdog a cada 5 minutos
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'watchdog-stuck-campaigns') THEN
    PERFORM cron.unschedule('watchdog-stuck-campaigns');
  END IF;
  PERFORM cron.schedule(
    'watchdog-stuck-campaigns',
    '*/5 * * * *',
    'SELECT public.trigger_watchdog_stuck_campaigns();'
  );
END $cron_setup$;
