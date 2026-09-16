-- Migration 498 — cron diário do snapshot de billing. Mesmo padrão de
-- trigger_radar_scans() (migration 468): lê 'storage_supabase_url' e
-- 'cron_secret' do Vault — o MESMO cron_secret usado por todo o resto do
-- sistema, não um segredo novo.
CREATE OR REPLACE FUNCTION public.trigger_billing_snapshot()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    RAISE WARNING '[trigger_billing_snapshot] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;
  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_billing_snapshot] Vault sem cron_secret — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/billing-snapshot',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"cron": true}'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_billing_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_billing_snapshot() TO service_role;

-- 05:10 UTC — depois do fechamento do dia em São Paulo (UTC-3, ou seja
-- 02:10 local) e antes do cron de limpeza de dados das 06:30 UTC
-- (dizpara-data-cleanup, migration 077/427).
--
-- Busca o jobid por nome primeiro (nunca cron.unschedule('nome' text) — é
-- no-op silencioso neste projeto, ver CLAUDE.md) — aqui é só segurança
-- porque o job ainda não existe, mas segue o padrão pra qualquer reaplicação
-- futura desta migration não duplicar.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-billing-snapshot';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-billing-snapshot',
  '10 5 * * *',
  $cron_cmd$ SELECT public.trigger_billing_snapshot(); $cron_cmd$
);
