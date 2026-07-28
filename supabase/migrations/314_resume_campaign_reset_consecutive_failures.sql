-- Fase 2.2 da auditoria completa (2026-07-28): restart_campaign já zera
-- consecutive_failures (189_campaign_resume_restart_clear_next_batch.sql),
-- mas resume_campaign nunca zerou (nem na versão atual, 271_sentinel_lead_only.sql).
-- Depois de um trip do circuit-breaker, o usuário clica "Retomar" achando que
-- resolveu o problema — mas consecutive_failures continua no valor antigo
-- (>= CIRCUIT_BREAKER_THRESHOLD), então a PRIMEIRA falha seguinte, mesmo uma
-- transitória qualquer, já re-trip o breaker instantaneamente.
--
-- Também remove o re-arme condicional de sentinel_baseline_sent/_at: a Fase
-- 2.4 (migration 315) troca a sentinela por uma janela deslizante sem estado
-- persistido, então essas duas colunas deixam de ser lidas por qualquer
-- código — mantê-las aqui só seria complexidade morta (e a SELECT de
-- v_lead_sent_count que as alimentava, idem).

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

  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  UPDATE public.campaigns
  SET status              = 'enviando',
      pause_reason        = NULL,
      next_batch_at       = NULL,
      next_batch_step_id  = NULL,
      consecutive_failures = 0
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;
