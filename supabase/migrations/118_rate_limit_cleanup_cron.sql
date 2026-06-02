-- Limpeza automática da tabela rate_limit_counters (criada na migration 116).
-- A cleanup_old_data não a cobria (tabela nova). Janelas de rate-limit têm 60s de
-- TTL funcional — manter por 1 hora é folga suficiente. Cron a cada 30min.
SELECT cron.schedule(
  'dizpara-rate-limit-cleanup',
  '*/30 * * * *',
  $$ DELETE FROM public.rate_limit_counters WHERE window_start < NOW() - INTERVAL '1 hour'; $$
) ON CONFLICT DO NOTHING;
