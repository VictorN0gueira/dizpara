-- ─────────────────────────────────────────────────────────────────────────────
-- 196: Incluir os eventos do Radar na limpeza operacional do log de atividades
--
-- O cron cleanup-activity-log-operational (60 dias) deleta org_activity_log
-- filtrando por uma lista FECHADA de event_types. Os eventos do Radar
-- (criados depois) não estavam na lista — então não tinham retenção
-- operacional consistente. Aqui recriamos o cron incluindo os tipos do Radar.
--
-- Nota: os DADOS do Radar (oportunidades = leads) NÃO precisam de cron de
-- limpeza próprio — são leads pagos (consumiram cota): pendentes ficam na Caixa
-- até o cliente revisar; arquivados são mantidos de propósito (alimentam o dedup
-- por place_id, evitando recapturar e recobrar o que o cliente já recusou);
-- aceitos viram leads normais. Apagar qualquer um causaria perda ou recaptura.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('cleanup-activity-log-operational'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'cleanup-activity-log-operational',
  '0 3 * * *',
  $cron$
  DELETE FROM public.org_activity_log
  WHERE created_at < NOW() - INTERVAL '60 days'
    AND event_type IN (
      'campaign_created', 'campaign_sent', 'campaign_deleted',
      'leads_imported', 'lead_deleted', 'leads_bulk_deleted',
      'form_created', 'form_deleted', 'form_submitted',
      'radar_monitor_created', 'radar_monitor_deleted', 'radar_scan_completed',
      'radar_leads_accepted', 'radar_leads_archived', 'radar_monitors_paused_downgrade'
    );
  $cron$
);
