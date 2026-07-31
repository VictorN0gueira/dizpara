-- Ultimate Code Review — Fase 4.3 (ALTO): cleanup_old_data() promete
-- retenção que nunca cumpre.
--
-- Dois bugs reais na função (corpo mais recente: migration 351):
--
-- 1. Cada DELETE tem `LIMIT 5000` (ou 3000/1000) **global**, não por org, e
--    a seguir o UPDATE final empurra `next_cleanup_at = NOW() + 60 dias`
--    para TODAS as orgs elegíveis (`next_cleanup_at <= NOW()`), **independente
--    de quanto cada uma teve de fato apagado**. Uma org com 200k mensagens
--    antigas pode não receber nada do budget global de 5000/dia (outras orgs
--    "roubam" o LIMIT primeiro) e ainda assim é marcada como "limpa por mais
--    60 dias" — a retenção anunciada nunca é atingida e a tabela cresce sem
--    teto pra essa org.
--
-- 2. `campaign_recipients` só expurga `cr.sent_at < NOW() - 90d` — recipients
--    que nunca chegaram a ser enviados (`falhou`/`pulado`, `sent_at IS NULL`)
--    nunca são apagados, porque `NULL < qualquer_coisa` é NULL (falso) em SQL,
--    não importa há quanto tempo a linha existe.
--
-- Fix:
--   (2) troca `cr.sent_at` por `COALESCE(cr.sent_at, cr.created_at)` — linhas
--       nunca enviadas passam a expurgar pela idade de criação.
--   (1) antes do UPDATE final, calcula quais orgs elegíveis AINDA têm linhas
--       pendentes em qualquer uma das 10 tabelas de purge (mesmo critério de
--       cada DELETE, sem o LIMIT) — só essas orgs ficam de fora do avanço de
--       `next_cleanup_at`. A cron roda diariamente (077, 06:30 UTC), então uma
--       org com backlog grande é reprocessada todo dia até esvaziar de vez;
--       só aí seus próximos 60 dias de trégua começam a valer.

CREATE OR REPLACE FUNCTION public.cleanup_old_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_whatsapp_msgs      INTEGER := 0;
  v_campaign_logs      INTEGER := 0;
  v_campaign_recip     INTEGER := 0;
  v_notifications      INTEGER := 0;
  v_email_links        INTEGER := 0;
  v_scheduled          INTEGER := 0;
  v_rate_limits        INTEGER := 0;
  v_orgs_processed     INTEGER := 0;
  v_orgs_skipped       INTEGER := 0;
  v_orgs_advanced      INTEGER := 0;
  v_ai_messages        INTEGER := 0;
  v_campaign_events    INTEGER := 0;
  v_form_events        INTEGER := 0;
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

  -- Fix (2): COALESCE(sent_at, created_at) — recipients nunca enviados
  -- (falhou/pulado, sent_at IS NULL) agora expurgam pela idade de criação.
  DELETE FROM campaign_recipients
  WHERE id IN (
    SELECT cr.id FROM campaign_recipients cr
    JOIN campaigns c ON c.id = cr.campaign_id
    JOIN organizations o ON o.id = c.org_id
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns ca WHERE ca.org_id = o.id AND ca.status = 'enviando')
      AND c.status IN ('concluida', 'erro')
      AND COALESCE(cr.sent_at, cr.created_at) < NOW() - INTERVAL '90 days'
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

  -- Fix (1): só avança next_cleanup_at pra orgs SEM backlog remanescente em
  -- nenhuma das 10 tabelas de purge (mesmo critério de cada DELETE acima,
  -- sem o LIMIT) — uma org que ainda tem linhas elegíveis continua com
  -- next_cleanup_at <= NOW() e volta a ser processada na próxima execução
  -- diária, até esvaziar de verdade.
  WITH orgs_with_backlog AS (
    SELECT DISTINCT o.id
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.org_id = o.id AND c.status = 'enviando')
      AND (
        EXISTS (
          SELECT 1 FROM whatsapp_messages wm
          WHERE wm.org_id = o.id AND wm.created_at < NOW() - INTERVAL '60 days'
        )
        OR EXISTS (
          SELECT 1 FROM campaign_logs cl
          JOIN campaigns c ON c.id = cl.campaign_id
          WHERE c.org_id = o.id AND c.status IN ('concluida', 'erro')
            AND cl.created_at < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM campaign_recipients cr
          JOIN campaigns c ON c.id = cr.campaign_id
          WHERE c.org_id = o.id AND c.status IN ('concluida', 'erro')
            AND COALESCE(cr.sent_at, cr.created_at) < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM notifications n
          WHERE n.org_id = o.id
            AND ((n.read = true AND n.created_at < NOW() - INTERVAL '30 days')
                 OR n.created_at < NOW() - INTERVAL '90 days')
        )
        OR EXISTS (
          SELECT 1 FROM email_tracking_links etl
          WHERE etl.org_id = o.id AND etl.created_at < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM scheduled_searches ss
          WHERE ss.org_id = o.id AND ss.status IN ('completed', 'failed', 'canceled')
            AND ss.created_at < NOW() - INTERVAL '60 days'
        )
        OR EXISTS (
          SELECT 1 FROM ai_agent_messages am
          WHERE am.org_id = o.id AND am.created_at < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM campaign_events ce
          WHERE ce.org_id = o.id AND ce.created_at < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM form_events fe
          WHERE fe.org_id = o.id AND fe.created_at < NOW() - INTERVAL '90 days'
        )
        OR EXISTS (
          SELECT 1 FROM whatsapp_instance_events wie
          WHERE wie.org_id = o.id AND wie.created_at < NOW() - INTERVAL '180 days'
        )
      )
  )
  UPDATE organizations
    SET next_cleanup_at      = NOW() + INTERVAL '60 days',
        cleanup_email_sent_at = NULL
    WHERE next_cleanup_at <= NOW()
      AND NOT EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = organizations.id AND c.status = 'enviando'
      )
      AND id NOT IN (SELECT id FROM orgs_with_backlog);
  GET DIAGNOSTICS v_orgs_advanced = ROW_COUNT;

  RETURN jsonb_build_object(
    'orgs_processed',              v_orgs_processed,
    'orgs_advanced',                v_orgs_advanced,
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

REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_old_data() TO service_role;
