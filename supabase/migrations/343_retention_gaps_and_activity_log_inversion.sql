-- Migration 343: Fase 5 da auditoria de veracidade/LGPD (2026-07-30) —
-- retenção para tabelas sem prazo + inversão do modelo de org_activity_log.
--
-- Achados do plano RE-VERIFICADOS contra o código real antes de implementar
-- (achados que não se confirmaram foram corrigidos aqui, não implementados
-- às cegas):
--   - `data_subject_requests` JÁ tem retenção de 30 dias (migration 223,
--     cron `cleanup-data-subject-requests`, confirmado ATIVO em produção).
--     O achado original estava desatualizado/incorreto — nada a fazer.
--   - `whatsapp_group_members` NÃO EXISTE como tabela — a lista de admins do
--     grupo é um array JSON na própria `whatsapp_groups.admins`
--     (_shared/whatsapp-groups-sync.ts). Achado original impreciso.
--   - `subscription_refunds` (nome real da tabela citada como
--     "subscription_cancellations") é uma lista de reincidência ANTI-ABUSO
--     **vitalícia por design** (cancel-subscription: 1ª vez sempre livre, da
--     2ª em diante — por org OU por cartão — nunca mais tem reembolso).
--     Aplicar um purge aqui NÃO seria um fix de retenção, seria QUEBRAR a
--     defesa anti-abuso que a tabela existe pra sustentar — um usuário mal-
--     intencionado só esperaria a janela de purge passar pra abusar de novo.
--     Mantido como está (mesma lógica de retenção indefinida por legítimo
--     interesse já usada pra bloqueio de fraude/segurança em outros pontos
--     do produto) — falta só DIVULGAR esse tratamento na Privacidade (Fase 6).
--   - `knowledge_base_documents`/`knowledge_base_chunks` são a BASE DE
--     CONHECIMENTO que o cliente configura pro próprio agente de IA — dado de
--     CONFIGURAÇÃO ativa da feature, não log/rastro que envelhece (mesma
--     categoria de `leads`/`campaigns`, que também não têm purge por idade).
--     Apagar por idade quebraria a feature em uso. Fica como decisão de
--     produto pendente, mesmo padrão já registrado pra `leads` (Fase 3.6 da
--     auditoria anterior) — não implementado sem decisão explícita do usuário.
--
-- Implementado abaixo (achados que SE confirmaram e são seguros de corrigir):
--   1. Retenção de 90 dias para ai_agent_messages/campaign_events/form_events
--      (nenhuma tinha NENHUM purge) — mesmo padrão gated por next_cleanup_at
--      das demais tabelas de `cleanup_old_data()` (migration 335).
--   2. org_activity_log: inverte o modelo de retenção. Hoje são 2 jobs com
--      LISTA FECHADA de event_type — qualquer tipo novo (e já apareceram 2
--      nesta própria sessão: terms_accepted, lgpd_rectification_requested,
--      sem contar account_data_exported, que o próprio achado original já
--      apontava) cai fora das duas listas e nunca é expurgado. Substituído
--      por um único job: 60 dias por padrão, 365 dias só pra uma lista
--      explícita de tipos financeiros/de auditoria de equipe — um tipo novo
--      que ninguém lembrar de adicionar à lista longa cai no padrão seguro
--      (60 dias), nunca em "para sempre".

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. org_activity_log — inversão do modelo de retenção
-- ══════════════════════════════════════════════════════════════════════════════
SELECT cron.unschedule('cleanup-activity-log-operational') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-activity-log-operational'
);
SELECT cron.unschedule('cleanup-activity-log-audit') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-activity-log-audit'
);
SELECT cron.unschedule('dizpara-activity-log-cleanup') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'dizpara-activity-log-cleanup'
);

SELECT cron.schedule(
  'cleanup-org-activity-log',
  '0 3 * * *',
  $cron$
  DELETE FROM public.org_activity_log
  WHERE (
    -- Lista de auditoria (financeiro + gestão de equipe): 365 dias.
    -- Tipo novo que não for adicionado aqui cai no padrão de 60 dias abaixo —
    -- nunca mais em "sem expurgo nenhum", que era o bug real.
    (event_type IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '365 days')
    OR
    -- Padrão pra todo o resto: 60 dias.
    (event_type NOT IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '60 days')
  );
  $cron$
);

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. cleanup_old_data(): adiciona os 3 achados que SE confirmaram —
--    ai_agent_messages, campaign_events, form_events nunca tinham NENHUM purge.
--    Mesmo gate por next_cleanup_at das demais tabelas (migration 335) — reusa
--    o cálculo de elegibilidade já existente na função, sem duplicar lógica.
-- ══════════════════════════════════════════════════════════════════════════════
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

  -- ai_agent_messages: 90 dias — conteúdo integral de conversa lead↔agente de
  -- IA, nunca tinha NENHUM purge (achado real da Fase 5.1).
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

  -- campaign_events: 90 dias — timeline de eventos de campanha.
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

  -- form_events: 90 dias — analytics de visita/passo/envio de formulário público.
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
    'rate_limit_counters',         v_rate_limits,
    'ran_at',                      NOW()
  );
END;
$$;
