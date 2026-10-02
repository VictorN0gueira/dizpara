-- Migration 570: cron do dispatcher de webhooks de saída + expurgo das entregas.
--
-- 1) `dispatch_api_webhooks()` roda a cada 30s via pg_cron e acorda a Edge
--    Function `api-webhook-dispatcher` (que faz claim → assina HMAC → POST →
--    grava resultado). Só faz a chamada HTTP se houver algo a entregar
--    (EXISTS barato nos índices parciais da 568), então em regime ocioso o
--    custo é um SELECT a cada 30s, zero chamada de rede.
--
-- 2) `cleanup_old_data()` ganha o expurgo de api_webhook_deliveries: entregas
--    concluídas ('delivered') após 7 dias, qualquer outra após 30. A tabela é
--    de escrita pesada (um evento × N endpoints), então a retenção é mais curta
--    que a dos demais logs. Mesmo padrão "ungated + LIMIT 5000 por subquery" de
--    rate_limit_counters/transactional_send_log (não depende de next_cleanup_at
--    por org: é log de infraestrutura, não dado de negócio).
--
--    ARMADILHA DO CLAUDE.md (CREATE OR REPLACE perde lógica): o corpo abaixo é
--    a definição VIVA inteira (pg_get_functiondef em 2026-10-02) mais SÓ duas
--    adições: o bloco de purge e a chave `api_webhook_deliveries` nos DOIS
--    jsonb de retorno (o do "nada a fazer" e o final). CREATE OR REPLACE com a
--    mesma assinatura preserva o ACL existente, então não há GRANT/REVOKE aqui.
--
-- 3) Reagendamento seguro: `cron.unschedule(text)` é no-op silencioso quando
--    chamado fora do role que criou o job (CLAUDE.md, migrations 494/499) --
--    busca o jobid pelo nome e usa `cron.unschedule(bigint)`.

CREATE OR REPLACE FUNCTION public.dispatch_api_webhooks()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  -- Nada vencido, nada preso: não chama a Edge Function à toa.
  IF NOT EXISTS (
       SELECT 1
         FROM public.api_webhook_deliveries d
         JOIN public.api_webhook_endpoints e ON e.id = d.endpoint_id
        WHERE d.status = 'pending' AND d.next_retry_at <= now() AND e.status = 'active'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.api_webhook_deliveries
        WHERE status = 'delivering' AND claimed_at < now() - interval '5 minutes'
     ) THEN
    RETURN;
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE WARNING '[dispatch_api_webhooks] vault sem storage_supabase_url/internal_function_token -- pulando esta rodada';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/api-webhook-dispatcher',
    body    := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_token),
    -- O dispatcher processa em lotes por até ~45s; folga pra resposta.
    timeout_milliseconds := 60000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_api_webhooks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_api_webhooks() TO service_role;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'api-webhook-dispatch';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;
END $$;

SELECT cron.schedule('api-webhook-dispatch', '30 seconds', 'SELECT public.dispatch_api_webhooks();');

CREATE OR REPLACE FUNCTION public.cleanup_old_data()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_whatsapp_msgs          INTEGER := 0;
  v_campaign_logs          INTEGER := 0;
  v_campaign_recip         INTEGER := 0;
  v_notifications          INTEGER := 0;
  v_email_links            INTEGER := 0;
  v_scheduled              INTEGER := 0;
  v_rate_limits            INTEGER := 0;
  v_orgs_processed         INTEGER := 0;
  v_orgs_skipped           INTEGER := 0;
  v_orgs_advanced          INTEGER := 0;
  v_ai_messages            INTEGER := 0;
  v_campaign_events        INTEGER := 0;
  v_form_events            INTEGER := 0;
  v_wa_instance_events     INTEGER := 0;
  v_transactional_send_log INTEGER := 0;
  v_api_webhook_deliveries INTEGER := 0;
BEGIN
  BEGIN
    DELETE FROM rate_limit_counters
    WHERE window_start < NOW() - INTERVAL '7 days';
    GET DIAGNOSTICS v_rate_limits = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar rate_limit_counters: %', SQLERRM;
  END;

  -- Novo (migration 508): mesmo padrão ungated de rate_limit_counters acima
  -- -- log de observabilidade só-superadmin, não dado por-org. LIMIT via
  -- subquery (mesmo padrão dos 10 blocos gateados abaixo, não do bloco de
  -- rate_limit_counters que virou modelo pro "sem gate de org" mas não pro
  -- "sem LIMIT") -- achado real da revisão de qualidade: sem cap, um cron
  -- parado por um tempo (já aconteceu neste projeto por outros motivos)
  -- varreria um backlog grande de uma vez só, travando a transação por mais
  -- tempo que o necessário.
  BEGIN
    DELETE FROM transactional_send_log
    WHERE id IN (
      SELECT id FROM transactional_send_log
      WHERE created_at < NOW() - INTERVAL '90 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_transactional_send_log = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar transactional_send_log: %', SQLERRM;
  END;

  -- Novo (migration 570): fila/log de entregas de webhook de saída. Ungated e
  -- com LIMIT por subquery, pelas mesmas razões do bloco acima. Concluídas
  -- ('delivered') vivem 7 dias; qualquer outra (esgotada, ou pendente de um
  -- endpoint pausado/desativado) vive 30.
  BEGIN
    DELETE FROM api_webhook_deliveries
    WHERE id IN (
      SELECT id FROM api_webhook_deliveries
      WHERE (status = 'delivered' AND created_at < NOW() - INTERVAL '7 days')
         OR created_at < NOW() - INTERVAL '30 days'
      LIMIT 5000
    );
    GET DIAGNOSTICS v_api_webhook_deliveries = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cleanup_old_data] falha ao purgar api_webhook_deliveries: %', SQLERRM;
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
      'transactional_send_log', v_transactional_send_log,
      'api_webhook_deliveries', v_api_webhook_deliveries,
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
    'transactional_send_log',      v_transactional_send_log,
    'api_webhook_deliveries',      v_api_webhook_deliveries,
    'ran_at',                      NOW()
  );
END;
$function$;

NOTIFY pgrst, 'reload schema';
