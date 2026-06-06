-- Migration 127: Duas correções críticas para campanhas de sequência
--
--   1. CHECK constraint de campaign_type nunca incluiu 'sequence' (migration 075)
--      → INSERT de campanha sequência falha com constraint violation
--   2. restart_campaign não reseta campaign_steps
--      → após restart, steps ficam em 'completed', get_ready_sequence_steps nunca retorna nada
--
--   (Nota: get_ready_sequence_steps com plan gate já foi aplicado na migration 126)

-- ============================================================
-- 1. Expandir CHECK constraint de campaign_type
-- ============================================================
ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS campaigns_campaign_type_check;

ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_campaign_type_check
  CHECK (campaign_type IN ('prospecting', 'marketing', 'sequence'));

COMMENT ON COLUMN public.campaigns.campaign_type IS
  'prospecting = dispara automações e move Kanban | marketing = só envia e rastreia entrega | sequence = sequência multicanal com steps';

-- ============================================================
-- 2. Corrigir restart_campaign: resetar campaign_steps
--    Sem esse fix, sequências nunca disparam após restart porque
--    get_ready_sequence_steps exige cs.status = 'pending'
-- ============================================================
CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid := public.my_org_id();
  v_reset_count int;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING ERRCODE = 'check_violation';
  END IF;

  SELECT status INTO v_status FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING ERRCODE = 'check_violation';
  END IF;

  -- 1. Reseta TODOS os recipients (inclusive error_kind que a versão anterior não limpava)
  UPDATE public.campaign_recipients
  SET status     = 'pendente',
      sent_at    = NULL,
      error_msg  = NULL,
      error_kind = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- 2. Reseta campaign_steps para que get_ready_sequence_steps encontre steps 'pending'
  UPDATE public.campaign_steps
  SET status       = 'pending',
      started_at   = NULL,
      completed_at = NULL,
      total_sent   = 0
  WHERE campaign_id = p_id;

  -- 3. Reseta a campanha
  UPDATE public.campaigns
  SET status       = 'rascunho',
      sent_count   = 0,
      failed_count = 0,
      started_at   = NULL,
      completed_at = NULL,
      sent_today   = 0,
      updated_at   = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN v_reset_count;
END;
$$;

REVOKE ALL ON FUNCTION public.restart_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.restart_campaign(uuid) TO authenticated;
