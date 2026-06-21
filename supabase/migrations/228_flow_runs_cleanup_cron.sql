-- Remove job anterior se existir (idempotente)
SELECT cron.unschedule('cleanup-flow-runs') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-flow-runs'
);

-- Agenda limpeza a cada 3 dias: apaga runs com mais de 72h de todas as orgs
SELECT cron.schedule(
  'cleanup-flow-runs',
  '0 3 */3 * *',
  $cron$
  DELETE FROM public.flow_automation_runs
  WHERE started_at < now() - INTERVAL '72 hours';
  $cron$
);
