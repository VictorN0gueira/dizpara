-- Migration 082: Corrige TOCTOU na função cleanup_old_data().
--
-- Problema original: a checagem NOT EXISTS(campaigns WHERE status='enviando')
-- e os DELETEs subsequentes NÃO eram atômicos. Uma campanha podendo iniciar
-- entre o check e o DELETE excluiria mensagens de uma campanha ativa.
--
-- Solução: loop por org com FOR UPDATE SKIP LOCKED. O lock na linha da org
-- é adquirido antes do check de campanha ativa, garantindo que qualquer
-- código que também precisaria alterar next_cleanup_at teria que esperar.
-- SKIP LOCKED evita deadlock quando dois crons rodam em paralelo (por atraso).

CREATE OR REPLACE FUNCTION public.cleanup_old_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_rec         RECORD;
  v_whatsapp_msgs   INTEGER := 0;
  v_campaign_logs   INTEGER := 0;
  v_campaign_recip  INTEGER := 0;
  v_notifications   INTEGER := 0;
  v_email_links     INTEGER := 0;
  v_scheduled       INTEGER := 0;
  v_orgs_processed  INTEGER := 0;
  v_orgs_skipped    INTEGER := 0;
  v_n               INTEGER;
BEGIN
  -- Loop por org elegível; SKIP LOCKED ignora orgs já travadas por outro processo
  FOR v_org_rec IN
    SELECT id FROM public.organizations
    WHERE next_cleanup_at <= NOW()
    ORDER BY next_cleanup_at
    FOR UPDATE SKIP LOCKED
  LOOP
    -- Verifica campanha ativa DENTRO do lock da org (elimina TOCTOU)
    IF EXISTS (
      SELECT 1 FROM public.campaigns
      WHERE org_id = v_org_rec.id AND status = 'enviando'
    ) THEN
      v_orgs_skipped := v_orgs_skipped + 1;
      CONTINUE;
    END IF;

    -- whatsapp_messages: 60 dias
    DELETE FROM public.whatsapp_messages
    WHERE id IN (
      SELECT id FROM public.whatsapp_messages
      WHERE org_id = v_org_rec.id
        AND created_at < NOW() - INTERVAL '60 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_whatsapp_msgs := v_whatsapp_msgs + v_n;

    -- campaign_logs: campanhas concluídas/erro > 90 dias
    DELETE FROM public.campaign_logs
    WHERE id IN (
      SELECT cl.id FROM public.campaign_logs cl
      JOIN public.campaigns c ON c.id = cl.campaign_id
      WHERE c.org_id = v_org_rec.id
        AND c.status IN ('concluida', 'erro')
        AND cl.created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_campaign_logs := v_campaign_logs + v_n;

    -- campaign_recipients: campanhas concluídas/erro > 90 dias
    DELETE FROM public.campaign_recipients
    WHERE id IN (
      SELECT cr.id FROM public.campaign_recipients cr
      JOIN public.campaigns c ON c.id = cr.campaign_id
      WHERE c.org_id = v_org_rec.id
        AND c.status IN ('concluida', 'erro')
        AND cr.sent_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_campaign_recip := v_campaign_recip + v_n;

    -- notifications: lidas >30d ou qualquer >90d
    DELETE FROM public.notifications
    WHERE id IN (
      SELECT id FROM public.notifications
      WHERE org_id = v_org_rec.id
        AND (
          (read = true AND created_at < NOW() - INTERVAL '30 days')
          OR created_at < NOW() - INTERVAL '90 days'
        )
      LIMIT 3000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_notifications := v_notifications + v_n;

    -- email_tracking_links: 90 dias
    DELETE FROM public.email_tracking_links
    WHERE id IN (
      SELECT id FROM public.email_tracking_links
      WHERE org_id = v_org_rec.id
        AND created_at < NOW() - INTERVAL '90 days'
      LIMIT 3000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_email_links := v_email_links + v_n;

    -- scheduled_searches: concluídas/falha/canceladas > 60 dias
    DELETE FROM public.scheduled_searches
    WHERE id IN (
      SELECT id FROM public.scheduled_searches
      WHERE org_id = v_org_rec.id
        AND status IN ('completed', 'failed', 'canceled')
        AND created_at < NOW() - INTERVAL '60 days'
      LIMIT 1000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_scheduled := v_scheduled + v_n;

    -- Avança next_cleanup_at e reseta tracking de email para esta org
    UPDATE public.organizations
      SET next_cleanup_at       = NOW() + INTERVAL '60 days',
          cleanup_email_sent_at = NULL
      WHERE id = v_org_rec.id;

    v_orgs_processed := v_orgs_processed + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'orgs_processed',               v_orgs_processed,
    'orgs_skipped_active_campaign', v_orgs_skipped,
    'whatsapp_messages',            v_whatsapp_msgs,
    'campaign_logs',                v_campaign_logs,
    'campaign_recipients',          v_campaign_recip,
    'notifications',                v_notifications,
    'email_tracking_links',         v_email_links,
    'scheduled_searches',           v_scheduled,
    'ran_at',                       NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_old_data() TO service_role;
