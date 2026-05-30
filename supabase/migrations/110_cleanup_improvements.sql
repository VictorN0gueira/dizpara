-- ─────────────────────────────────────────────────────────────────────────────
-- 110: Melhorias no sistema de limpeza automática de dados
--
-- Problemas corrigidos:
--   BUG 1 — campaign_recipients com sent_at IS NULL nunca eram limpos.
--            Leads pendentes em campanhas concluídas/erro ficavam para sempre.
--            NULL < timestamp = FALSE em SQL → condição nunca satisfeita.
--
-- Tabelas adicionadas à limpeza (acumulavam indefinidamente):
--   2. lead_search_cache       → entradas > 30 dias (TTL do app, mas sem purge no DB)
--   3. ai_weekly_quota         → semanas > 90 dias (histórico além de 13 semanas)
--   4. stripe_processed_events → eventos > 90 dias (Stripe não retenta além de 72h)
--   5. webhook_rate_counters   → janelas de 1 minuto com > 1 dia
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.cleanup_old_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_rec            RECORD;
  v_whatsapp_msgs      INTEGER := 0;
  v_campaign_logs      INTEGER := 0;
  v_campaign_recip     INTEGER := 0;
  v_notifications      INTEGER := 0;
  v_email_links        INTEGER := 0;
  v_scheduled          INTEGER := 0;
  v_search_cache       INTEGER := 0;
  v_ai_quota           INTEGER := 0;
  v_stripe_events      INTEGER := 0;
  v_rate_counters      INTEGER := 0;
  v_orgs_processed     INTEGER := 0;
  v_orgs_skipped       INTEGER := 0;
  v_n                  INTEGER;
BEGIN
  -- ── Loop por org elegível; SKIP LOCKED ignora orgs já travadas por outro processo ──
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

    -- ── whatsapp_messages: 60 dias ───────────────────────────────────────────
    DELETE FROM public.whatsapp_messages
    WHERE id IN (
      SELECT id FROM public.whatsapp_messages
      WHERE org_id = v_org_rec.id
        AND created_at < NOW() - INTERVAL '60 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_whatsapp_msgs := v_whatsapp_msgs + v_n;

    -- ── campaign_logs: campanhas concluídas/erro > 90 dias ───────────────────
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

    -- ── campaign_recipients: campanhas concluídas/erro > 90 dias ────────────
    -- BUG CORRIGIDO: sent_at IS NULL (pendentes em campanhas com erro) também
    -- são limpos usando created_at como fallback. A condição anterior
    -- (cr.sent_at < NOW() - INTERVAL '90 days') era NULL=false para estes registros.
    DELETE FROM public.campaign_recipients
    WHERE id IN (
      SELECT cr.id FROM public.campaign_recipients cr
      JOIN public.campaigns c ON c.id = cr.campaign_id
      WHERE c.org_id = v_org_rec.id
        AND c.status IN ('concluida', 'erro')
        AND (
          cr.sent_at < NOW() - INTERVAL '90 days'
          OR (cr.sent_at IS NULL AND cr.created_at < NOW() - INTERVAL '90 days')
        )
      LIMIT 5000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_campaign_recip := v_campaign_recip + v_n;

    -- ── notifications: lidas >30d ou qualquer >90d ───────────────────────────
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

    -- ── email_tracking_links: 90 dias ────────────────────────────────────────
    DELETE FROM public.email_tracking_links
    WHERE id IN (
      SELECT id FROM public.email_tracking_links
      WHERE org_id = v_org_rec.id
        AND created_at < NOW() - INTERVAL '90 days'
      LIMIT 3000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_email_links := v_email_links + v_n;

    -- ── scheduled_searches: concluídas/falha/canceladas > 60 dias ───────────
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

    -- ── lead_search_cache: entradas > 30 dias (TTL do app) ──────────────────
    -- O app já ignora entradas com ageDays >= 30, mas nunca as purga do banco.
    -- Em orgs ativas com muitas buscas, essa tabela pode crescer indefinidamente.
    DELETE FROM public.lead_search_cache
    WHERE id IN (
      SELECT id FROM public.lead_search_cache
      WHERE org_id = v_org_rec.id
        AND searched_at < NOW() - INTERVAL '30 days'
      LIMIT 2000
    );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_search_cache := v_search_cache + v_n;

    -- ── ai_weekly_quota: semanas com mais de 90 dias ─────────────────────────
    -- Cada semana adiciona 1 linha por org. Sem limpeza, uma org ativa acumula
    -- 52 linhas por ano. Manter 13 semanas (90 dias) é mais que suficiente.
    DELETE FROM public.ai_weekly_quota
    WHERE org_id = v_org_rec.id
      AND week_start < CURRENT_DATE - INTERVAL '90 days';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_ai_quota := v_ai_quota + v_n;

    -- Avança next_cleanup_at e reseta tracking de email para esta org
    UPDATE public.organizations
      SET next_cleanup_at       = NOW() + INTERVAL '60 days',
          cleanup_email_sent_at = NULL
      WHERE id = v_org_rec.id;

    v_orgs_processed := v_orgs_processed + 1;
  END LOOP;

  -- ── Limpeza global (não é por org — executada uma vez ao final) ──────────

  -- stripe_processed_events: registros de idempotência > 90 dias.
  -- Stripe não retenta webhooks além de 72h; manter 90 dias é uma folga generosa.
  -- Sem limpeza, essa tabela cresce indefinidamente (1 linha por evento Stripe).
  DELETE FROM public.stripe_processed_events
  WHERE processed_at < NOW() - INTERVAL '90 days'
  RETURNING 1;
  GET DIAGNOSTICS v_stripe_events = ROW_COUNT;

  -- webhook_rate_counters: janelas de 1 minuto com mais de 1 dia.
  -- Contadores são keyed por (instance_id, window_start). Janelas de 1 minuto
  -- de ontem não têm utilidade — ocupam espaço e nunca mais serão consultadas.
  DELETE FROM public.webhook_rate_counters
  WHERE window_start < NOW() - INTERVAL '1 day';
  GET DIAGNOSTICS v_rate_counters = ROW_COUNT;

  RETURN jsonb_build_object(
    'orgs_processed',               v_orgs_processed,
    'orgs_skipped_active_campaign', v_orgs_skipped,
    'whatsapp_messages',            v_whatsapp_msgs,
    'campaign_logs',                v_campaign_logs,
    'campaign_recipients',          v_campaign_recip,
    'notifications',                v_notifications,
    'email_tracking_links',         v_email_links,
    'scheduled_searches',           v_scheduled,
    'search_cache',                 v_search_cache,
    'ai_weekly_quota_rows',         v_ai_quota,
    'stripe_events',                v_stripe_events,
    'rate_counters',                v_rate_counters,
    'ran_at',                       NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_old_data() TO service_role;
