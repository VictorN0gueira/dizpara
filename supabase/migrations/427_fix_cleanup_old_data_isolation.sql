-- Achado 30.3 (Ultimate Code Review, MÉDIO): cleanup_old_data() roda como
-- transação única sem isolamento por tabela — se qualquer um dos 10 DELETEs
-- falhar no meio (deadlock, timeout, etc.), o Postgres desfaz TODOS os já
-- executados nesta mesma chamada, e o UPDATE final de next_cleanup_at
-- também nunca roda — a org fica elegível de novo no próximo cron e a
-- MESMA falha se repete sem progresso incremental (o DELETE que já tinha
-- funcionado é refeito do zero, o que falhou continua falhando).
--
-- Fix: cada DELETE passa a rodar dentro do seu próprio bloco
-- BEGIN...EXCEPTION WHEN OTHERS...END. Isso cria um SAVEPOINT implícito por
-- bloco — se um DELETE específico lançar erro, só ELE é desfeito (rollback
-- pro savepoint) e o erro é registrado via RAISE WARNING; os outros 9
-- DELETEs (e o UPDATE final de next_cleanup_at) seguem rodando normalmente
-- na MESMA transação e são commitados juntos quando a função retorna sem
-- erro não-tratado. Progresso passa a ser incremental de verdade.
--
-- (COALESCE(sent_at, created_at) pra campaign_recipients já foi corrigido
-- na migration 368 — não repetido aqui.)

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
  BEGIN
    DELETE FROM rate_limit_counters
    WHERE window_start < NOW() - INTERVAL '7 days';
    GET DIAGNOSTICS v_rate_limits = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar rate_limit_counters: %', SQLERRM;
  END;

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

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar whatsapp_messages: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_logs: %', SQLERRM;
  END;

  BEGIN
    -- COALESCE(sent_at, created_at) — recipients nunca enviados (falhou/
    -- pulado, sent_at IS NULL) expurgam pela idade de criação (migration 368).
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_recipients: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar notifications: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar email_tracking_links: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar scheduled_searches: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar ai_agent_messages: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar campaign_events: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar form_events: %', SQLERRM;
  END;

  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar whatsapp_instance_events: %', SQLERRM;
  END;

  -- Só avança next_cleanup_at pra orgs SEM backlog remanescente em nenhuma
  -- das 10 tabelas de purge (mesmo critério de cada DELETE acima, sem o
  -- LIMIT) — uma org que ainda tem linhas elegíveis (por LIMIT ter cortado
  -- OU por um DELETE ter falhado acima) continua com next_cleanup_at <= NOW()
  -- e volta a ser processada na próxima execução diária.
  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao avançar next_cleanup_at: %', SQLERRM;
  END;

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
