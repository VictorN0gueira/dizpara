-- Migration 077: Retenção de dados por org com aviso antecipado
-- Cada org tem seu próprio next_cleanup_at — nenhum usuário tem dados
-- apagados antes de completar seu ciclo completo de 60 dias.
--
-- Jobs criados:
--   dizpara-data-cleanup         → 03:30 BRT (06:30 UTC)  — limpa orgs vencidas
--   dizpara-cleanup-warning      → 09:00 BRT (12:00 UTC)  — notif in-app 10 dias antes
--   dizpara-cleanup-email-warning → 09:05 BRT (12:05 UTC) — email 3 dias antes

-- ── 1. Colunas em organizations ───────────────────────────────────────────
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS next_cleanup_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cleanup_email_sent_at TIMESTAMPTZ;

-- Orgs existentes: primeira limpeza em 60 dias a partir de agora
UPDATE organizations
  SET next_cleanup_at = NOW() + INTERVAL '60 days'
  WHERE next_cleanup_at IS NULL;

-- Novas orgs: padrão automático de 60 dias
ALTER TABLE organizations
  ALTER COLUMN next_cleanup_at SET DEFAULT (NOW() + INTERVAL '60 days');

-- ── 2. Função principal de limpeza ────────────────────────────────────────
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
  v_orgs_processed  INTEGER := 0;
  v_orgs_skipped    INTEGER := 0;
BEGIN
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
    'ran_at',                      NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_old_data() TO service_role;

-- ── 3. Notificação in-app (10 dias antes) ────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_upcoming_cleanup()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
BEGIN
  INSERT INTO notifications (org_id, title, body, type, link, metadata, read)
  SELECT
    o.id,
    'Limpeza de dados em ' || EXTRACT(DAY FROM (o.next_cleanup_at - NOW()))::int || ' dias',
    'Seus logs históricos (mensagens WhatsApp, registros de campanhas) serão limpos em ' ||
      TO_CHAR(o.next_cleanup_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') ||
      ' às 03:30h. Seus leads não são afetados.',
    'warning',
    '/leads',
    jsonb_build_object(
      'cleanup_10d', true,
      'next_cleanup_at', o.next_cleanup_at,
      'days_remaining', EXTRACT(DAY FROM (o.next_cleanup_at - NOW()))::int
    ),
    false
  FROM organizations o
  WHERE o.next_cleanup_at BETWEEN NOW() + INTERVAL '9 days' AND NOW() + INTERVAL '10 days'
    AND NOT EXISTS (
      SELECT 1 FROM notifications n
      WHERE n.org_id = o.id
        AND (n.metadata->>'cleanup_10d')::boolean = true
        AND n.created_at > o.next_cleanup_at - INTERVAL '15 days'
    );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_upcoming_cleanup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notify_upcoming_cleanup() TO service_role;

-- ── 4. Aviso por email (3 dias antes) ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trigger_cleanup_email_warnings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r         RECORD;
  v_url     TEXT;
  v_token   TEXT;
  v_count   INTEGER := 0;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'transactional_url' LIMIT 1;
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_url IS NULL OR length(v_url) = 0 OR v_token IS NULL OR length(v_token) = 0 THEN
    RAISE WARNING '[trigger_cleanup_email_warnings] vault secrets ausentes (transactional_url / internal_function_token)';
    RETURN 0;
  END IF;

  FOR r IN
    SELECT o.id AS org_id, o.next_cleanup_at
    FROM organizations o
    WHERE o.next_cleanup_at BETWEEN NOW() + INTERVAL '2 days' AND NOW() + INTERVAL '3 days'
      AND (
        o.cleanup_email_sent_at IS NULL
        OR o.cleanup_email_sent_at < o.next_cleanup_at - INTERVAL '7 days'
      )
  LOOP
    BEGIN
      PERFORM net.http_post(
        url     := v_url,
        headers := jsonb_build_object(
          'Content-Type',    'application/json',
          'X-Internal-Token', v_token
        ),
        body    := jsonb_build_object(
          'type',         'cleanup_warning',
          'org_id',       r.org_id::text,
          'cleanup_date', r.next_cleanup_at::text
        )::text
      );

      UPDATE organizations
        SET cleanup_email_sent_at = NOW()
        WHERE id = r.org_id;

      v_count := v_count + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[trigger_cleanup_email_warnings] erro ao enviar para org %: %', r.org_id, SQLERRM;
    END;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_cleanup_email_warnings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.trigger_cleanup_email_warnings() TO service_role;

-- ── 5. Jobs pg_cron ────────────────────────────────────────────────────────
DO $$
BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-data-cleanup');        EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN PERFORM cron.unschedule('dizpara-cleanup-warning');     EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN PERFORM cron.unschedule('dizpara-cleanup-email-warning'); EXCEPTION WHEN OTHERS THEN NULL; END;
END;
$$;

-- Limpeza: 03:30 BRT = 06:30 UTC
SELECT cron.schedule('dizpara-data-cleanup', '30 6 * * *',
  $$ SELECT public.cleanup_old_data(); $$);

-- Notificação in-app: 09:00 BRT = 12:00 UTC
SELECT cron.schedule('dizpara-cleanup-warning', '0 12 * * *',
  $$ SELECT public.notify_upcoming_cleanup(); $$);

-- Email de aviso: 09:05 BRT = 12:05 UTC
SELECT cron.schedule('dizpara-cleanup-email-warning', '5 12 * * *',
  $$ SELECT public.trigger_cleanup_email_warnings(); $$);
