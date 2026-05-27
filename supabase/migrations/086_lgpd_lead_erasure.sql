-- Migration 086: Função LGPD — erasure de dados pessoais do lead sob solicitação.
--
-- LGPD Art. 18 garante ao titular o direito de solicitar eliminação dos dados pessoais.
-- Esta função anonimiza o lead (preserva o ID para integridade referencial) e deleta
-- todos os dados operacionais associados.
--
-- O que é anonimizado/deletado:
--   • Campos PII do lead: nome, email, telefone, empresa, notas, campos customizados
--   • whatsapp_messages: todo o histórico de conversa do lead
--   • email_tracking_links: pixels e links de rastreamento de email
--   • O lead é marcado com lgpd_erased_at e opted-out de todos os canais
--
-- O que é preservado (necessário para integridade/compliance):
--   • ID do lead (FKs em campaign_recipients, etc. continuam válidas)
--   • campaign_recipients: registros de envio (dados não-pessoais: status, sent_at)
--   • Histórico de auditoria
--
-- Segurança:
--   • Verifica que o lead pertence à org solicitante (evita deleção cross-tenant)
--   • SECURITY DEFINER com search_path = public
--   • Acessível por authenticated (role de usuário logado)

-- ── Coluna lgpd_erased_at em leads (se não existir) ──────────────────────────
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS lgpd_erased_at TIMESTAMPTZ;

-- ── Função de erasure ─────────────────────────────────────────────────────────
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
    company               = NULL,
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

REVOKE ALL ON FUNCTION public.erase_lead_data(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.erase_lead_data(UUID, UUID) TO authenticated;

-- ── Como usar (exemplo via Supabase client no frontend) ───────────────────────
-- const { data } = await supabase
--   .rpc('erase_lead_data', { p_lead_id: leadId, p_requesting_org_id: orgId })
-- A função valida ownership internamente — org_id precisa corresponder ao lead.
