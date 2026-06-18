-- =============================================================================
-- Migration 212: Relatório semanal por email via pg_cron
-- Criado em: 2026-06-17
-- Agenda:    Todo segunda-feira às 12:00 UTC (09:00 BRT)
-- Padrão:    Mesmo padrão das migrations 041, 105, 209 — vault.decrypted_secrets.
--
-- Vault secrets necessários (criar via Supabase Dashboard → Edge Functions → Secrets
-- OU via supabase vault create --name ...):
--
--   'weekly_report_url'      = https://<project-ref>.supabase.co/functions/v1/weekly-report
--   'internal_function_token' = já criado na migration 032 (reutilizado)
-- =============================================================================

-- Função que dispara o relatório semanal via pg_net
CREATE OR REPLACE FUNCTION public.trigger_weekly_report()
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
  FROM vault.decrypted_secrets WHERE name = 'weekly_report_url' LIMIT 1;

  SELECT decrypted_secret INTO v_token
  FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR length(v_url) = 0 THEN
    RAISE LOG '[weekly-report] Vault secret "weekly_report_url" ausente, pulando';
    RETURN;
  END IF;

  IF v_token IS NULL OR length(v_token) = 0 THEN
    RAISE LOG '[weekly-report] Vault secret "internal_function_token" ausente, pulando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url      := v_url,
    headers  := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    ),
    body     := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_weekly_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_weekly_report() TO service_role;

-- Agendar toda segunda-feira às 12:00 UTC (09:00 BRT)
DO $cron_setup$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-weekly-report') THEN
    PERFORM cron.unschedule('dizpara-weekly-report');
  END IF;
  PERFORM cron.schedule(
    'dizpara-weekly-report',
    '0 12 * * 1',
    'SELECT public.trigger_weekly_report();'
  );
END $cron_setup$;
