-- 586: LGPD -- erase_lead_data também limpa o source_id dos leads de formulário
--
-- CAUSA RAIZ (revisão de segurança independente, 2026-10-03): a anonimização (erase_lead_data, migrations 316/330/342/
-- 480/577) zera nome, e-mail, telefone etc., mas NÃO tocava em `leads.source_id`. Nos leads de formulário
-- (`source = 'form'`) ele guarda `form_<id do formulário>_<chave de dedup>`, e a chave de dedup é o E-MAIL (ou o
-- telefone) da pessoa: o dado pessoal continuava no banco, em texto, depois do apagamento. Efeito colateral: se o
-- titular reenviasse o formulário, o lookup por source_id reaproveitava o lead anonimizado (a resposta nova era
-- descartada em silêncio e as automações rodavam num lead "Dados removidos").
--
-- FIX: a função passa a zerar `source_id` quando `source = 'form'` (nas demais origens ele identifica empresa/lugar,
-- não pessoa, e a deduplicação precisa dele). A definição abaixo é a VIVA (pg_get_functiondef em 2026-10-03) mais
-- UMA coluna no UPDATE (marcada "NOVO (586)") -- nada da lógica anterior foi removido (armadilha do CREATE OR REPLACE).
-- Backfill: leads de formulário já anonimizados e ainda com source_id (em 2026-10-03: 0 linhas em produção).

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
    'erased_at',          NOW()
  );
END;
$function$;

-- Assinatura inalterada: o REPLACE preserva a ACL, mas ela é reafirmada (padrão do projeto: nomear as 3 roles).
REVOKE ALL ON FUNCTION public.erase_lead_data(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_lead_data(uuid, uuid) TO service_role;

UPDATE public.leads
   SET source_id = NULL
 WHERE source = 'form' AND lgpd_erased_at IS NOT NULL AND source_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
