-- Migration 342: Fase 4 da auditoria de veracidade/LGPD (2026-07-30) —
-- implementar os direitos do Art. 18 que ainda não tinham mecanismo nenhum.
--
-- Estado antes desta migration:
--   - Só existia eliminação (Art. 18 IV), via `erase_lead_data` — e mesmo essa
--     ficava incompleta (não limpava vários campos identificáveis) e só
--     localizava o titular por e-mail (um lead capturado só com telefone era
--     impossível de apagar).
--   - Correção (III), oposição (§2) e revogação de consentimento (9º) não
--     tinham NENHUM mecanismo, apesar de prometidos em Privacidade.tsx.

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. data_subject_requests: suportar os 4 tipos de solicitação + telefone como
--    identificador alternativo + texto livre pra correção.
-- ══════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.data_subject_requests
  ADD COLUMN IF NOT EXISTS request_type text NOT NULL DEFAULT 'erase'
    CHECK (request_type IN ('erase', 'rectify', 'object', 'revoke')),
  ADD COLUMN IF NOT EXISTS phone   text,
  ADD COLUMN IF NOT EXISTS details text;

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. erase_lead_data: completar a anonimização. Antes deixava identificável
--    address/city/state/website/cnpj/company_*/photo_url/ai_notes/rating/
--    email_source, e nunca limpava ai_agent_messages (a linha do lead nunca é
--    deletada, então o `ON DELETE CASCADE` daquela tabela nunca dispara).
--
--    Fora de escopo aqui (decisão registrada): apagar o ARQUIVO da foto no
--    bucket `lead-photos` requer uma chamada HTTP à Storage API, que uma
--    função SQL não faz diretamente — fica pra Fase 5, que já vai reescrever
--    esse bucket (hoje público, sem escopo de org) e é o momento certo de
--    tratar arquivos de lead apagado junto.
-- ══════════════════════════════════════════════════════════════════════════════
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
  v_groups_removed  INTEGER;
  v_ai_msgs_deleted INTEGER;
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
    lgpd_erased_at          = NOW()
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object(
    'ok',                 true,
    'lead_id',            p_lead_id,
    'messages_deleted',   v_msgs_deleted,
    'tracking_deleted',   v_links_deleted,
    'groups_removed',     v_groups_removed,
    'ai_messages_deleted', v_ai_msgs_deleted,
    'erased_at',          NOW()
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. Widen do CHECK de unsubscribed_reason (mesmo padrão da migration 091) —
--    os 2 direitos novos abaixo também usam esse campo pra marcar o motivo.
-- ══════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unsubscribed_reason_check;

ALTER TABLE public.leads
  ADD CONSTRAINT leads_unsubscribed_reason_check
    CHECK (unsubscribed_reason IN (
      'opt_out', 'hard_bounce', 'spam_report', 'manual', 'lgpd_erasure',
      'lgpd_objection',   -- Art. 18 §2 — oposição a tratamento por legítimo interesse
      'lgpd_revocation'   -- revogação do consentimento (Art. 8º §5) que embasou a captura
    ));

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. object_to_lead_processing — Art. 18 §2 (oposição a legítimo interesse).
--    Não apaga dado (a base legal da CAPTURA pode ter sido legítimo interesse,
--    não consentimento — apagar tudo seria além do que o titular pediu); só
--    para qualquer contato futuro, mesmo mecanismo (unsubscribed_*) já
--    respeitado no disparo de campanhas.
-- ══════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.object_to_lead_processing(
  p_lead_id UUID,
  p_requesting_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND org_id = p_requesting_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  UPDATE public.leads SET
    unsubscribed_whatsapp = TRUE,
    unsubscribed_email    = TRUE,
    unsubscribed_at       = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason   = 'lgpd_objection'
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object('ok', true, 'lead_id', p_lead_id);
END;
$$;

-- ══════════════════════════════════════════════════════════════════════════════
-- 5. revoke_lead_consent — revogação do consentimento (Art. 9º) que embasou a
--    submissão via formulário público. `consent_given` vira false (o registro
--    histórico do que foi aceito, incluindo IP/user-agent/versão — migration
--    341 — não é alterado: é prova do que aconteceu, não do estado atual).
-- ══════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.revoke_lead_consent(
  p_lead_id UUID,
  p_requesting_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND org_id = p_requesting_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  UPDATE public.leads SET
    consent_given         = FALSE,
    unsubscribed_whatsapp = TRUE,
    unsubscribed_email    = TRUE,
    unsubscribed_at       = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason   = 'lgpd_revocation'
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object('ok', true, 'lead_id', p_lead_id);
END;
$$;
