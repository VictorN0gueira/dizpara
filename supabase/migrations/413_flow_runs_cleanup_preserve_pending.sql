-- Ultimate Code Review — achado real, descoberto na verificação ao vivo da
-- Fase 25 (adjacente a 25.6, mas mais grave — correção de dados, não LGPD).
--
-- cleanup-flow-runs (migration 228) apaga TODO flow_automation_runs com
-- started_at > 72h atrás, SEM FILTRAR POR STATUS. started_at é quando o run
-- COMEÇOU, não quando está agendado pra retomar — um fluxo com nó "Aguardar"
-- configurado pra qualquer valor acima de 72h (DelayPanel não tem teto
-- máximo, aceita "Aguardar 30 Dias" sem aviso) tem seu run 'pending' apagado
-- pelo cron ANTES de retomar. A automação simplesmente para — sem erro, sem
-- notificação, sem nenhum rastro. O cron roda a cada 3 dias, então mesmo um
-- delay de 4-5 dias já é apagado antes de completar o ciclo.
--
-- Confirmado ao vivo: cron.job em produção reflete exatamente esse SQL sem
-- filtro de status (verificado via psql). Não havia runs 'pending' na tabela
-- no momento da verificação (sistema pré-lançamento) — a exposição é
-- estrutural, não um incidente já observado.
--
-- Fix: só apaga runs em estado TERMINAL (success/error/skipped — os 3
-- valores terminais reais do CHECK constraint, migration 227). Runs
-- 'pending'/'running' nunca são apagados por idade — só saem da tabela
-- quando terminam de verdade.

SELECT cron.unschedule('cleanup-flow-runs') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-flow-runs'
);

SELECT cron.schedule(
  'cleanup-flow-runs',
  '0 3 */3 * *',
  $cron$
  DELETE FROM public.flow_automation_runs
  WHERE started_at < now() - INTERVAL '72 hours'
    AND status IN ('success', 'error', 'skipped');
  $cron$
);
