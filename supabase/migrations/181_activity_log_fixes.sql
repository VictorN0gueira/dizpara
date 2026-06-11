-- Migration 181: Correções no Activity Log
-- 1. Fix encoding do trigger leads_bulk_deleted (evita caracteres especiais no SQL literal)
-- 2. Regra de retenção diferenciada:
--    - Eventos operacionais (leads, campanhas, formulários): 60 dias
--    - Pagamentos e equipe (audit trail): 365 dias

-- ── Recria trigger com text sem acentos no SQL ─────────────────────────────
-- A entity_name para leads_bulk_deleted agora usa apenas ASCII no trigger;
-- o frontend renderiza o texto correto a partir de metadata.count.
CREATE OR REPLACE FUNCTION public._trg_log_leads_deleted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
  v_name  text;
  v_org   uuid;
BEGIN
  SELECT COUNT(*),
         MIN(COALESCE(name, email, 'Lead'))
  INTO v_count, v_name
  FROM deleted;

  IF v_count = 0 THEN RETURN NULL; END IF;

  SELECT org_id INTO v_org FROM deleted LIMIT 1;

  IF v_count = 1 THEN
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'lead_deleted', v_name, '{}'::jsonb
    );
  ELSE
    -- entity_name armazena apenas o número; o rótulo "leads excluídos" é
    -- renderizado no frontend para evitar problemas de encoding no SQL literal.
    PERFORM public.log_org_event(
      v_org, auth.uid(), 'leads_bulk_deleted',
      v_count::text,
      jsonb_build_object('count', v_count)
    );
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[_trg_log_leads_deleted] falhou: %', SQLERRM;
  RETURN NULL;
END;
$$;

-- ── Regra de retenção diferenciada ─────────────────────────────────────────
-- Remove o cron antigo (limpeza flat de 90 dias) e substitui por dois jobs:

SELECT cron.unschedule('cleanup-activity-log') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-activity-log'
);

-- Job A: eventos operacionais — 60 dias
SELECT cron.schedule(
  'cleanup-activity-log-operational',
  '0 3 * * *',
  $$
  DELETE FROM public.org_activity_log
  WHERE created_at < NOW() - INTERVAL '60 days'
    AND event_type IN (
      'campaign_created', 'campaign_sent', 'campaign_deleted',
      'leads_imported', 'lead_deleted', 'leads_bulk_deleted',
      'form_created', 'form_deleted', 'form_submitted'
    );
  $$
);

-- Job B: pagamentos e equipe — 365 dias (trilha de auditoria)
SELECT cron.schedule(
  'cleanup-activity-log-audit',
  '0 3 * * *',
  $$
  DELETE FROM public.org_activity_log
  WHERE created_at < NOW() - INTERVAL '365 days'
    AND event_type IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'member_invited', 'member_removed', 'member_role_changed'
    );
  $$
);
