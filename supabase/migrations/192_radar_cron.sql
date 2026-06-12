-- ─────────────────────────────────────────────────────────────────────────────
-- 192: Cron do Radar de Oportunidades
--
-- Agenda a varredura dos monitores. Roda a cada 30 min e processa um pequeno
-- batch de monitores "vencidos" (next_scan_at <= now). Cada monitor só fica
-- vencido 1x/semana (run-radar-scans avança next_scan_at +7d), então a frequência
-- alta apenas distribui a carga — não varre o mesmo monitor toda meia hora.
--
-- Segredo: usa current_setting('app.cron_secret') — mesmo padrão das migrations
-- 161/164 (sem service_role JWT hardcoded; ver migration 190). run-radar-scans
-- aceita CRON_SECRET no Authorization, ao lado do service_role.
--
-- Pré-requisito (já configurado no banco para os crons existentes):
--   ALTER DATABASE postgres SET app.cron_secret = '<cron-secret>';
--   ALTER DATABASE postgres SET app.supabase_url = 'https://<ref>.supabase.co';
-- ─────────────────────────────────────────────────────────────────────────────

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-run-radar-scans'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-run-radar-scans',
  '*/30 * * * *',
  $cron_cmd$
  SELECT net.http_post(
    url     := current_setting('app.supabase_url', true) || '/functions/v1/run-radar-scans',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || current_setting('app.cron_secret', true)
    ),
    body    := '{"cron": true}'::jsonb
  );
  $cron_cmd$
);
