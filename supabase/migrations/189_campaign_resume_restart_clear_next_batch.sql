-- ─────────────────────────────────────────────────────────────────────────────
-- 189: Limpar next_batch_at em resume_campaign e restart_campaign
--
-- PROBLEMA (double-dispatch / reenvio):
--   resume_campaign e restart_campaign alteram o status da campanha mas NÃO
--   limpam next_batch_at (nem next_batch_step_id / pause_reason / consecutive_failures).
--
--   • resume_campaign: o frontend dispara send-whatsapp/send-email imediatamente
--     após a RPC. Em paralelo, o cron `next_batch` encontra a campanha com
--     status='enviando' AND next_batch_at <= now() e dispara um SEGUNDO envio
--     concorrente. O claim atômico (SKIP LOCKED) protege o mesmo recipient, mas
--     as duas invocações concorrentes alimentam a race do contador sent_today e
--     geram lotes paralelos não previstos (risco de estourar limite diário/ban).
--
--   • restart_campaign: reseta recipients para 'pendente' e status para 'rascunho'
--     mas mantém next_batch_at/next_batch_step_id/pause_reason/consecutive_failures
--     antigos. A campanha reiniciada pode ser pega pelo cron antes do usuário clicar
--     "Disparar", ou herdar o circuit-breaker (consecutive_failures) de antes.
--
-- FIX: ambas as RPCs higienizam os campos de agendamento e controle.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── resume_campaign ──────────────────────────────────────────────────────────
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

  -- Limpa next_batch_at/next_batch_step_id para que o cron next_batch NÃO dispare
  -- um envio concorrente enquanto o frontend já dispara o envio imediato do resume.
  UPDATE public.campaigns
  SET status = 'enviando',
      pause_reason = NULL,
      next_batch_at = NULL,
      next_batch_step_id = NULL
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

-- ── restart_campaign ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
RETURNS int                        -- número de recipients resetados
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

  -- Não permite reiniciar enquanto roda — pause antes
  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING errcode = 'check_violation';
  END IF;

  -- Reseta TODOS os recipients (não só os falhos)
  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Reseta a campanha. Além de contadores/timestamps, higieniza os campos de
  -- agendamento e controle para que a campanha reiniciada NÃO seja pega pelo cron
  -- antes do usuário clicar "Disparar" e não herde o circuit-breaker antigo.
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
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN v_reset_count;
END;
$$;

-- Permissões (idênticas às originais)
REVOKE ALL ON FUNCTION public.resume_campaign(uuid)  FROM public, anon;
REVOKE ALL ON FUNCTION public.restart_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.restart_campaign(uuid) TO authenticated;
