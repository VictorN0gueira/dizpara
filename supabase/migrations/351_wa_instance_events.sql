-- Fase 7 do plano Anti-ban v3: histórico do chip — "o usuário sabe de tudo".
-- Hoje o que acontece com um chip está espalhado entre notificações efêmeras
-- e org_activity_log (genérico, compartilhado com toda a plataforma). Esta
-- tabela é append-only e específica de WhatsApp — mesmo padrão exato de
-- terms_acceptances (migration 339): RLS de leitura só da própria org,
-- INSERT só por service_role, sem UPDATE/DELETE pra ninguém.

BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_instance_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_id  uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  event_type   text NOT NULL,
  detail       jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wa_instance_events_instance
  ON public.whatsapp_instance_events (instance_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_instance_events_org
  ON public.whatsapp_instance_events (org_id, created_at DESC);

ALTER TABLE public.whatsapp_instance_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "wa_instance_events_select_own_org" ON public.whatsapp_instance_events;
CREATE POLICY "wa_instance_events_select_own_org"
  ON public.whatsapp_instance_events
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());
-- Sem policy de INSERT/UPDATE/DELETE para authenticated/anon — só service_role
-- (que bypassa RLS) grava, via log_wa_instance_event abaixo.

-- Helper de escrita, mesmo padrão de log_org_event (170_org_activity_log.sql):
-- SECURITY DEFINER, engole erro (nunca derruba a transação chamadora), só
-- service_role executa.
CREATE OR REPLACE FUNCTION public.log_wa_instance_event(
  p_org_id      uuid,
  p_instance_id uuid,
  p_event_type  text,
  p_detail      jsonb DEFAULT '{}'
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
BEGIN
  INSERT INTO public.whatsapp_instance_events (org_id, instance_id, event_type, detail)
  VALUES (p_org_id, p_instance_id, p_event_type, COALESCE(p_detail, '{}'));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[log_wa_instance_event] falhou (event_type=%): %', p_event_type, SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.log_wa_instance_event(uuid, uuid, text, jsonb) FROM PUBLIC, authenticated, anon;
-- service_role já tem acesso por padrão (mesma nota de log_org_event).

-- Estende o trigger de troca de risk_profile (migration 348) pra também
-- gravar na linha do tempo específica do chip, agora que a tabela existe —
-- o plano (3.3) já previa isso: "evento na linha do tempo (Fase 7)".
-- org_activity_log continua recebendo o evento genérico (não removido).
CREATE OR REPLACE FUNCTION public.log_wa_risk_profile_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.risk_profile IS DISTINCT FROM OLD.risk_profile THEN
    PERFORM public.log_org_event(
      NEW.org_id, auth.uid(), 'wa_risk_profile_changed', NEW.instance_name,
      jsonb_build_object('from', OLD.risk_profile, 'to', NEW.risk_profile, 'instance_id', NEW.id)
    );
    PERFORM public.log_wa_instance_event(
      NEW.org_id, NEW.id, 'risk_profile_changed',
      jsonb_build_object('from', OLD.risk_profile, 'to', NEW.risk_profile)
    );
  END IF;
  RETURN NEW;
END;
$$;

-- Retenção — mesmo padrão de gate por organizations.next_cleanup_at das
-- demais tabelas (migration 335/343), 180 dias (mais longo que o padrão de
-- 90 — este é especificamente o histórico que o usuário consulta pra
-- entender o que aconteceu com o número, vale reter mais tempo).
CREATE OR REPLACE FUNCTION public.cleanup_old_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_whatsapp_msgs   INTEGER := 0;
  v_campaign_logs   INTEGER := 0;
  v_campaign_recip  INTEGER := 0;
  v_notifications   INTEGER := 0;
  v_email_links     INTEGER := 0;
  v_scheduled       INTEGER := 0;
  v_rate_limits     INTEGER := 0;
  v_orgs_processed  INTEGER := 0;
  v_orgs_skipped    INTEGER := 0;
  v_ai_messages     INTEGER := 0;
  v_campaign_events INTEGER := 0;
  v_form_events     INTEGER := 0;
  v_wa_instance_events INTEGER := 0;
BEGIN
  DELETE FROM rate_limit_counters
  WHERE window_start < NOW() - INTERVAL '7 days';
  GET DIAGNOSTICS v_rate_limits = ROW_COUNT;

  SELECT COUNT(*) INTO v_orgs_skipped
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = o.id AND c.status = 'enviando'
      );

  SELECT COUNT(*) INTO v_orgs_processed
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = o.id AND c.status = 'enviando'
      );

  IF v_orgs_processed = 0 THEN
    RETURN jsonb_build_object(
      'orgs_processed', 0,
      'orgs_skipped_active_campaign', v_orgs_skipped,
      'rate_limit_counters', v_rate_limits,
      'ran_at', NOW()
    );
  END IF;

  DELETE FROM whatsapp_messages
  WHERE id IN (
    SELECT wm.id FROM whatsapp_messages wm
    JOIN organizations o ON o.id = wm.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND wm.created_at < NOW() - INTERVAL '60 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_whatsapp_msgs = ROW_COUNT;

  DELETE FROM campaign_logs
  WHERE id IN (
    SELECT cl.id FROM campaign_logs cl
    JOIN campaigns c ON c.id = cl.campaign_id
    JOIN organizations o ON o.id = c.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns ca WHERE ca.org_id = o.id AND ca.status = 'enviando')
      AND c.status IN ('concluida', 'erro')
      AND cl.created_at < NOW() - INTERVAL '90 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_campaign_logs = ROW_COUNT;

  DELETE FROM campaign_recipients
  WHERE id IN (
    SELECT cr.id FROM campaign_recipients cr
    JOIN campaigns c ON c.id = cr.campaign_id
    JOIN organizations o ON o.id = c.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns ca WHERE ca.org_id = o.id AND ca.status = 'enviando')
      AND c.status IN ('concluida', 'erro')
      AND cr.sent_at < NOW() - INTERVAL '90 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_campaign_recip = ROW_COUNT;

  DELETE FROM notifications
  WHERE id IN (
    SELECT n.id FROM notifications n
    JOIN organizations o ON o.id = n.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND (
        (n.read = true AND n.created_at < NOW() - INTERVAL '30 days')
        OR n.created_at < NOW() - INTERVAL '90 days'
      )
    LIMIT 3000
  );
  GET DIAGNOSTICS v_notifications = ROW_COUNT;

  DELETE FROM email_tracking_links
  WHERE id IN (
    SELECT etl.id FROM email_tracking_links etl
    JOIN organizations o ON o.id = etl.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND etl.created_at < NOW() - INTERVAL '90 days'
    LIMIT 3000
  );
  GET DIAGNOSTICS v_email_links = ROW_COUNT;

  DELETE FROM scheduled_searches
  WHERE id IN (
    SELECT ss.id FROM scheduled_searches ss
    JOIN organizations o ON o.id = ss.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND ss.status IN ('completed', 'failed', 'canceled')
      AND ss.created_at < NOW() - INTERVAL '60 days'
    LIMIT 1000
  );
  GET DIAGNOSTICS v_scheduled = ROW_COUNT;

  DELETE FROM ai_agent_messages
  WHERE id IN (
    SELECT am.id FROM ai_agent_messages am
    JOIN organizations o ON o.id = am.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND am.created_at < NOW() - INTERVAL '90 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_ai_messages = ROW_COUNT;

  DELETE FROM campaign_events
  WHERE id IN (
    SELECT ce.id FROM campaign_events ce
    JOIN organizations o ON o.id = ce.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND ce.created_at < NOW() - INTERVAL '90 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_campaign_events = ROW_COUNT;

  DELETE FROM form_events
  WHERE id IN (
    SELECT fe.id FROM form_events fe
    JOIN organizations o ON o.id = fe.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND fe.created_at < NOW() - INTERVAL '90 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_form_events = ROW_COUNT;

  -- whatsapp_instance_events: 180 dias (Fase 7 do plano Anti-ban v3) — mais
  -- longo que o padrão de 90 porque é o histórico que o próprio usuário
  -- consulta pra entender o que aconteceu com o número.
  DELETE FROM whatsapp_instance_events
  WHERE id IN (
    SELECT wie.id FROM whatsapp_instance_events wie
    JOIN organizations o ON o.id = wie.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND wie.created_at < NOW() - INTERVAL '180 days'
    LIMIT 5000
  );
  GET DIAGNOSTICS v_wa_instance_events = ROW_COUNT;

  UPDATE organizations
    SET next_cleanup_at      = NOW() + INTERVAL '60 days',
        cleanup_email_sent_at = NULL
    WHERE next_cleanup_at <= NOW()
      AND NOT EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = organizations.id AND c.status = 'enviando'
      );

  RETURN jsonb_build_object(
    'orgs_processed',              v_orgs_processed,
    'orgs_skipped_active_campaign', v_orgs_skipped,
    'whatsapp_messages',           v_whatsapp_msgs,
    'campaign_logs',               v_campaign_logs,
    'campaign_recipients',         v_campaign_recip,
    'notifications',               v_notifications,
    'email_tracking_links',        v_email_links,
    'scheduled_searches',          v_scheduled,
    'ai_agent_messages',           v_ai_messages,
    'campaign_events',             v_campaign_events,
    'form_events',                 v_form_events,
    'whatsapp_instance_events',    v_wa_instance_events,
    'rate_limit_counters',         v_rate_limits,
    'ran_at',                      NOW()
  );
END;
$$;

COMMIT;
