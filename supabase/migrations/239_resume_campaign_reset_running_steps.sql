-- ─────────────────────────────────────────────────────────────────────────────
-- 239: resume_campaign deve resetar campaign_steps em 'running' para 'pending'
--
-- PROBLEMA: A função resume_campaign (migration 189) só atualiza a tabela
-- campaigns — não toca campaign_steps. Quando uma sequência é pausada com um
-- step já marcado como 'running' (advance-sequence o estava processando), o
-- resume deixa o step preso em 'running' indefinidamente.
--
-- O advance-sequence busca steps apenas com status 'pending' via
-- get_ready_sequence_steps RPC. Steps em 'running' nunca voltam ao ciclo →
-- a sequência trava silenciosamente após qualquer pausa/retomada.
--
-- FIX: Após validar o status da campanha, reseta steps em 'running' para
-- 'pending' (zerando também started_at) para que o próximo tick do cron
-- advance-sequence os reprocesse. Steps em outros estados finais
-- ('completed', 'skipped', 'error', 'pending') são preservados.
-- ─────────────────────────────────────────────────────────────────────────────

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

  -- Reseta steps presos em 'running' para 'pending' para que o advance-sequence
  -- os reprocesse no próximo tick. Steps em 'completed'/'skipped'/'error' são
  -- preservados — eles já concluíram e não devem ser reexecutados.
  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  -- Limpa next_batch_at/next_batch_step_id para evitar disparo duplo pelo cron
  -- next_batch enquanto o frontend já invoca o envio imediato após o resume.
  UPDATE public.campaigns
  SET status       = 'enviando',
      pause_reason = NULL,
      next_batch_at = NULL,
      next_batch_step_id = NULL
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.resume_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid) TO authenticated;
