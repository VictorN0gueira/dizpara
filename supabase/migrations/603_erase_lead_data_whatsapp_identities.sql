-- 603_erase_lead_data_whatsapp_identities.sql
--
-- BSUID -- LGPD: erase_lead_data passa a apagar as identidades BSUID do lead e
-- as mensagens que carregam esses BSUIDs (inclusive com lead_id NULL).
-- Spec: docs/superpowers/specs/2026-10-05-bsuid-adaptacao-design.md (§5.1/§5.8)
-- Plano: docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md (Task 6)
--
-- ATENÇÃO (3ª instância documentada da armadilha do CREATE OR REPLACE FUNCTION
-- no CLAUDE.md): esta função acumula lógica de VÁRIAS migrations (086, 294,
-- 295, 316, 318, 330, 342, 476, 480, 577, 586). Por isso o corpo abaixo NÃO foi
-- reescrito de cópia: partiu da definição VIVA do banco (pg_get_functiondef
-- em 2026-10-07) e recebeu SOMENTE acréscimos -- 2 variáveis, 1 bloco de 2
-- DELETEs logo depois do DELETE original de mensagens, 2 chaves no jsonb de
-- retorno. Nenhuma linha existente foi removida nem alterada (conferido com
-- diff contra a definição viva). A assinatura, o retorno, SECURITY DEFINER e
-- o search_path são idênticos, então CREATE OR REPLACE preserva dono e ACL; a
-- migration, porém, REAFIRMA o ACL no fim (REVOKE nomeando PUBLIC, anon e
-- authenticated + GRANT só ao service_role, como a 586) e confere o estado FINAL
-- absoluto: a função é SECURITY DEFINER e aceita um p_requesting_org_id
-- arbitrário, então se o ACL vivo estivesse errado ela o CORRIGE em vez de
-- preservar o erro (revisão da Task 30).
--
-- Pré-requisito: migration 602 (lead_whatsapp_identities, contact_bsuid). Há uma
-- GUARDA no topo: sem a 602, o CREATE OR REPLACE de plpgsql passaria (tabela e
-- coluna só são resolvidas em execução) e TODA chamada de erase_lead_data --
-- inclusive o cron anonymize_inactive_leads, que a chama em laço sem handler --
-- passaria a falhar, quebrando o direito de apagamento (LGPD).
--
-- COMO APLICAR: `psql -v ON_ERROR_STOP=1` (ver a 602). Sem BEGIN/COMMIT no arquivo.

DO $$
BEGIN
  IF to_regclass('public.lead_whatsapp_identities') IS NULL THEN
    RAISE EXCEPTION '603: aplique a 602 antes -- a tabela public.lead_whatsapp_identities não existe';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'whatsapp_messages'
         AND column_name IN ('contact_bsuid', 'contact_parent_bsuid')) <> 2 THEN
    RAISE EXCEPTION '603: aplique a 602 antes -- faltam whatsapp_messages.contact_bsuid/contact_parent_bsuid';
  END IF;
END $$;

CREATE TEMP TABLE _erase_acl_before AS
SELECT r AS role_name, has_function_privilege(r, 'public.erase_lead_data(uuid,uuid)', 'EXECUTE') AS can_execute
FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) AS r;

CREATE OR REPLACE FUNCTION public.erase_lead_data(p_lead_id uuid, p_requesting_org_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_msgs_deleted    INTEGER;
  v_links_deleted   INTEGER;
  v_groups_removed  INTEGER;
  v_ai_msgs_deleted INTEGER;
  v_webhooks_deleted INTEGER;
  v_idem_deleted    INTEGER;
  v_identity_msgs_deleted INTEGER := 0;
  v_identities_deleted    INTEGER;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND org_id = p_requesting_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND lgpd_erased_at IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead já foi apagado anteriormente');
  END IF;

  DELETE FROM public.whatsapp_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_msgs_deleted = ROW_COUNT;

  -- NOVO (603, BSUID): mensagens que carregam o BSUID do lead mesmo com lead_id
  -- NULL (o DELETE acima só enxerga lead_id) e as próprias identidades. Tem de
  -- vir ANTES de apagar as identidades (a busca usa os BSUIDs delas). O BSUID
  -- pai só conta quando a mensagem não tem BSUID próprio, para não varrer
  -- mensagens de outro registro da mesma pessoa que tenham o BSUID dele.
  -- Só roda se o lead TEM identidades (revisão da Task 30): quase todo lead (pré-BSUID,
  -- Evolution) não tem, e este DELETE varre as mensagens da org inteira -- a anonimização
  -- automática chama esta função até 2000x por dia.
  IF EXISTS (
    SELECT 1 FROM public.lead_whatsapp_identities i
    WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id
  ) THEN
    DELETE FROM public.whatsapp_messages m
    WHERE m.org_id = p_requesting_org_id
      AND (
        m.contact_bsuid IN (
          SELECT i.bsuid FROM public.lead_whatsapp_identities i
          WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id
        )
        OR (m.contact_bsuid IS NULL AND m.contact_parent_bsuid IN (
          SELECT i.parent_bsuid FROM public.lead_whatsapp_identities i
          WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id AND i.parent_bsuid IS NOT NULL
        ))
      );
    GET DIAGNOSTICS v_identity_msgs_deleted = ROW_COUNT;
  END IF;

  DELETE FROM public.lead_whatsapp_identities
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_identities_deleted = ROW_COUNT;

  DELETE FROM public.email_tracking_links
  WHERE org_id = p_requesting_org_id
    AND id IN (
      SELECT etl.id FROM public.email_tracking_links etl
      JOIN public.campaign_recipients cr ON cr.id = etl.recipient_id
      WHERE cr.lead_id = p_lead_id
    );
  GET DIAGNOSTICS v_links_deleted = ROW_COUNT;

  DELETE FROM public.lead_group_members
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_groups_removed = ROW_COUNT;

  -- Conteúdo integral das conversas lead↔agente de IA — nunca era removido
  -- porque a linha do lead nunca é deletada (só anonimizada).
  DELETE FROM public.ai_agent_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_ai_msgs_deleted = ROW_COUNT;

  -- Os eventos de webhook (lead.*, message.received, form.submitted) guardam o
  -- dado pessoal INTEIRO por até 30 dias, e uma entrega pode ser REENVIADA pela
  -- API depois do apagamento; as respostas idempotentes (ex.: POST /leads) ficam
  -- 24 h. Tudo que cita o lead sai junto.
  DELETE FROM public.api_webhook_deliveries
  WHERE org_id = p_requesting_org_id
    AND payload::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_webhooks_deleted = ROW_COUNT;

  DELETE FROM public.api_idempotency_keys
  WHERE org_id = p_requesting_org_id
    AND response_body::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_idem_deleted = ROW_COUNT;

  UPDATE public.leads SET
    name                    = 'Dados removidos (LGPD)',
    email                   = NULL,
    phone                   = NULL,
    email_source            = NULL,
    company_name            = NULL,
    company_size            = NULL,
    company_cnae            = NULL,
    company_state           = NULL,
    company_status          = NULL,
    company_legal_nature    = NULL,
    company_founded_at      = NULL,
    company_capital_social  = NULL,
    company_tax_regime      = NULL,
    cnpj                    = NULL,
    address                 = NULL,
    city                    = NULL,
    state                   = NULL,
    website                 = NULL,
    rating                  = NULL,
    photo_url               = NULL,
    ai_notes                = NULL,
    notes                   = NULL,
    custom_fields           = '{}',
    tags                    = '{}',
    unsubscribed_whatsapp   = TRUE,
    unsubscribed_email      = TRUE,
    unsubscribed_at         = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason     = 'lgpd_erasure',
    -- NOVO (586): nos leads de formulário o source_id é 'form_<id do formulário>_<e-mail ou telefone>' -- o dado
    -- pessoal continuava no banco depois do apagamento, e o lookup de reenvio do formulário (source_id) reaproveitava
    -- o lead anonimizado. Só source = 'form': nas outras origens o source_id é identificador da empresa/lugar.
    source_id               = CASE WHEN source = 'form' THEN NULL ELSE source_id END,
    lgpd_erased_at          = NOW()
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object(
    'ok',                 true,
    'lead_id',            p_lead_id,
    'messages_deleted',   v_msgs_deleted,
    'tracking_deleted',   v_links_deleted,
    'groups_removed',     v_groups_removed,
    'ai_messages_deleted', v_ai_msgs_deleted,
    'webhook_deliveries_deleted', v_webhooks_deleted,
    'idempotency_deleted', v_idem_deleted,
    'identity_messages_deleted', v_identity_msgs_deleted,
    'identities_deleted', v_identities_deleted,
    'erased_at',          NOW()
  );
END;
$function$
;

-- Reafirma o ACL (a 586 também terminava assim): só o service_role executa.
REVOKE ALL ON FUNCTION public.erase_lead_data(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_lead_data(uuid, uuid) TO service_role;

DO $$
DECLARE
  v_changed text;
  v_role    text;
BEGIN
  -- Informativo: o CREATE OR REPLACE preserva o ACL; se algum role mudou aqui, o ACL vivo
  -- ESTAVA diferente do esperado e foi corrigido pelo REVOKE/GRANT acima.
  SELECT string_agg(b.role_name, ', ') INTO v_changed
  FROM _erase_acl_before b
  WHERE b.can_execute IS DISTINCT FROM has_function_privilege(b.role_name, 'public.erase_lead_data(uuid,uuid)', 'EXECUTE');
  IF v_changed IS NOT NULL THEN
    RAISE NOTICE '603: o ACL de erase_lead_data foi CORRIGIDO para: %', v_changed;
  END IF;

  -- Estado final ABSOLUTO (não só o delta).
  FOREACH v_role IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.erase_lead_data(uuid,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '603: % ainda executa erase_lead_data', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.erase_lead_data(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '603: service_role perdeu EXECUTE em erase_lead_data';
  END IF;
END $$;

DROP TABLE _erase_acl_before;
