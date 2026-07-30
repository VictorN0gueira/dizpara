-- Fase 9 da auditoria completa (2026-07-30, continuação): rate_limit_counters
-- (migration 116) nunca tinha expurgo — cada chave nova (ex.: IP+form distinto
-- em submit-capture-form, ou qualquer outro chamador de check_rate_limit)
-- cria uma linha que nunca é removida, mesmo muito depois da janela de
-- rate-limit ter expirado. Diferente das outras tabelas de 077_data_retention,
-- esta é GLOBAL (sem org_id) — o purge roda incondicionalmente, não por org.
-- 7 dias é generoso o bastante acima de qualquer janela real de rate-limit
-- usada no código (segundos a poucas horas).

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
BEGIN
  -- rate_limit_counters: global (sem org_id), não depende de next_cleanup_at
  -- de nenhuma org — roda toda vez que o cron chama esta função.
  DELETE FROM rate_limit_counters
  WHERE window_start < NOW() - INTERVAL '7 days';
  GET DIAGNOSTICS v_rate_limits = ROW_COUNT;

  -- Orgs puladas por campanha ativa
  SELECT COUNT(*) INTO v_orgs_skipped
    FROM organizations o
    WHERE o.next_cleanup_at <= NOW()
      AND EXISTS (
        SELECT 1 FROM campaigns c
        WHERE c.org_id = o.id AND c.status = 'enviando'
      );

  -- Orgs elegíveis: vencidas e sem campanha ativa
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

  -- whatsapp_messages: 60 dias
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

  -- campaign_logs: 90 dias, campanhas concluídas/erro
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

  -- campaign_recipients: 90 dias, campanhas concluídas/erro
  -- IMPORTANTE: não deletar de campanhas ativas — whatsapp-webhook usa essa
  -- tabela para detectar leads de campanhas de marketing.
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

  -- notifications: lidas >30d ou qualquer >90d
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

  -- email_tracking_links: 90 dias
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

  -- scheduled_searches: 60 dias, concluídas/falhas/canceladas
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

  -- Avança next_cleanup_at e reseta tracking de email para as orgs processadas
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
    'rate_limit_counters',         v_rate_limits,
    'ran_at',                      NOW()
  );
END;
$$;
