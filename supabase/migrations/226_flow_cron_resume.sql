-- Agenda pg_cron para retomar flows com delay > 25s
-- Complementa 221_flow_triggers_and_delay.sql (cron não foi registrado na primeira execução)

SELECT cron.schedule(
  'resume-delayed-flows',
  '* * * * *',
  $cron$
  WITH cfg AS (
    SELECT
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1)      AS url,
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1)   AS token
  )
  SELECT net.http_post(
    url     := cfg.url || '/functions/v1/flow-processor',
    body    := '{"resume_pending":true}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', cfg.token)
  )
  FROM cfg
  WHERE cfg.url IS NOT NULL
    AND cfg.token IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.flow_automation_runs
      WHERE status = 'pending' AND resume_at <= now()
      LIMIT 1
    )
  $cron$
);
