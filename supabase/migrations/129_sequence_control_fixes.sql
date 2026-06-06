-- Migration 129: Corrigir restart_campaign e resume_campaign para sequências
--
--   1. restart_campaign não resetava total_failed nos campaign_steps
--      → timeline mostrava contagens de falhas antigas após reiniciar
--
--   2. resume_campaign não resetava steps 'running' de volta para 'pending'
--      → após pausa no meio de um step, o advance-sequence cron não reprocessava
--      → o step ficava travado em 'running' para sempre

-- ============================================================
-- 1. restart_campaign: adiciona total_failed = 0 no reset de steps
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

  -- 1. Reseta TODOS os recipients (inclusive error_kind)
  UPDATE public.campaign_recipients
  SET status     = 'pendente',
      sent_at    = NULL,
      error_msg  = NULL,
      error_kind = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- 2. Reseta campaign_steps — inclui total_failed (corrige bug da migration 127)
  UPDATE public.campaign_steps
  SET status       = 'pending',
      started_at   = NULL,
      completed_at = NULL,
      total_sent   = 0,
      total_failed = 0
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

-- ============================================================
-- 2. resume_campaign: reseta steps 'running' para 'pending'
--    Sem isso, um step que estava em execução quando a campanha
--    foi pausada fica preso em 'running' — o cron nunca o
--    reprocessa porque get_ready_sequence_steps filtra por 'pending'.
-- ============================================================
CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status      = 'enviando',
      pause_reason = NULL
  WHERE id = p_id;

  -- Reseta steps travados em 'running' para 'pending' para que o
  -- advance-sequence cron os processe novamente.
  -- Destinatários já inseridos (pendente/processando) permanecem intactos —
  -- o claim atômico garante que não serão duplicados.
  UPDATE public.campaign_steps
  SET status     = 'pending',
      started_at = NULL
  WHERE campaign_id = p_id
    AND status = 'running';

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.restart_campaign(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.resume_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.restart_campaign(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid) TO authenticated;
