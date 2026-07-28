-- Fase 3.3 da auditoria completa (2026-07-28): erase_lead_data() (migration
-- 086) tenta gravar `company = NULL`, mas essa coluna nunca existiu em
-- public.leads — o nome real é `company_name` (migration 047). A função
-- nunca teve nenhum call-site (grep confirma: zero usos em src/ e
-- supabase/functions/), então esse bug nunca foi notado rodando.
--
-- Fase 3.1 (migration 317) passa a usar esta função como fonte única de
-- anonimização em data-subject-request — corrigido aqui antes de ligar
-- o primeiro call-site real.
CREATE OR REPLACE FUNCTION public.erase_lead_data(
  p_lead_id UUID,
  p_requesting_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msgs_deleted    INTEGER;
  v_links_deleted   INTEGER;
BEGIN
  -- Verificação de ownership (evita erasure cross-tenant)
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND org_id = p_requesting_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  -- Já foi apagado anteriormente
  IF EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND lgpd_erased_at IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead já foi apagado anteriormente');
  END IF;

  -- Deletar histórico de mensagens WhatsApp
  DELETE FROM public.whatsapp_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_msgs_deleted = ROW_COUNT;

  -- Deletar links de rastreamento de email
  DELETE FROM public.email_tracking_links
  WHERE org_id = p_requesting_org_id
    AND id IN (
      SELECT etl.id FROM public.email_tracking_links etl
      JOIN public.campaign_recipients cr ON cr.id = etl.recipient_id
      WHERE cr.lead_id = p_lead_id
    );
  GET DIAGNOSTICS v_links_deleted = ROW_COUNT;

  -- Anonimizar o registro do lead (preserva ID para integridade referencial)
  UPDATE public.leads SET
    name                  = 'Dados removidos (LGPD)',
    email                 = NULL,
    phone                 = NULL,
    company_name          = NULL,
    notes                 = NULL,
    custom_fields         = '{}',
    tags                  = '{}',
    unsubscribed_whatsapp = TRUE,
    unsubscribed_email    = TRUE,
    unsubscribed_at       = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason   = 'lgpd_erasure',
    lgpd_erased_at        = NOW()
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object(
    'ok',                 true,
    'lead_id',            p_lead_id,
    'messages_deleted',   v_msgs_deleted,
    'tracking_deleted',   v_links_deleted,
    'erased_at',          NOW()
  );
END;
$$;
