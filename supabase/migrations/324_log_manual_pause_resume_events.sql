-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 8.3 da auditoria completa (2026-07-28): campaignEventMeta.tsx declara
-- 'campaign_paused_by_user' e 'campaign_resumed' na timeline da campanha, mas
-- nenhum código real jamais emitia esses tipos — pausar/retomar manualmente
-- pelo botão não deixava rastro nenhum na timeline (gap documentado em
-- docs/superpowers/plans/2026-07-21-campaign-backends-instrumentation.md,
-- nunca implementado). pause_campaign/resume_campaign são RPCs SQL chamadas
-- direto do frontend — não passam por Edge Function, então o log precisa
-- entrar no próprio corpo da função, não em campaign-events.ts (Deno).
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.pause_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  -- Verificar papel: apenas admin/owner podem pausar campanhas
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem pausar campanhas';
  END IF;

  SELECT status, org_id
  INTO v_status, v_org_id
  FROM public.campaigns
  WHERE id = p_id
    AND org_id = public.my_org_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status NOT IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Só é possível pausar campanhas em envio ou agendadas (atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status       = 'pausada',
      pause_reason = 'user',
      updated_at   = now()
  WHERE id = p_id;

  INSERT INTO public.campaign_events (campaign_id, org_id, event_type, severity, message)
  VALUES (p_id, v_org_id, 'campaign_paused_by_user', 'info', 'Pausada manualmente pelo usuário');

  RETURN 'pausada';
END;
$$;

CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  SELECT status, org_id INTO v_status, v_org_id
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

  INSERT INTO public.campaign_events (campaign_id, org_id, event_type, severity, message)
  VALUES (p_id, v_org_id, 'campaign_resumed', 'info', 'Retomada manualmente pelo usuário');

  RETURN 'ok';
END;
$$;

NOTIFY pgrst, 'reload schema';
