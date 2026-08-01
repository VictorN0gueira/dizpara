-- ─────────────────────────────────────────────────────────────────────────────
-- 386: restart_campaign zera open_count/click_count/ab_winner_*
--
-- PROBLEMA (Ultimate Code Review, achado 7.15 — MÉDIO):
--   restart_campaign (migration 279) reseta status, sent_count, failed_count,
--   started_at, completed_at, sent_today, next_batch_at, next_batch_step_id,
--   pause_reason, consecutive_failures e whatsapp_quota_counted_at — mas
--   nunca tocou open_count, click_count, ab_winner_variant ou
--   ab_winner_selected_at. Reiniciar uma campanha mantém as métricas de
--   abertura/clique e o vencedor do teste A/B da rodada ANTERIOR, misturando
--   com os resultados da nova rodada — o card de resultados mostra números
--   que não correspondem ao que a campanha reiniciada realmente enviou.
--
-- FIX: zera os 4 campos junto com o resto do reset. ab_test_sample_pct e
--   ab_test_eval_hours (configuração do teste, não resultado) permanecem
--   intocados de propósito.
-- ─────────────────────────────────────────────────────────────────────────────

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
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  SELECT status INTO v_status FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada' USING errcode = 'no_data_found';
  END IF;

  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING errcode = 'check_violation';
  END IF;

  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  UPDATE public.campaigns
  SET status = 'rascunho',
      sent_count = 0,
      failed_count = 0,
      started_at = NULL,
      completed_at = NULL,
      sent_today = 0,
      next_batch_at = NULL,
      next_batch_step_id = NULL,
      pause_reason = NULL,
      consecutive_failures = 0,
      whatsapp_quota_counted_at = NULL,
      open_count = 0,
      click_count = 0,
      ab_winner_variant = NULL,
      ab_winner_selected_at = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN v_reset_count;
END;
$$;
