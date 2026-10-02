-- 562_volume_caps_sao_paulo_month_boundary.sql
--
-- Achado real (auto-revisão antes da 4ª rodada de auditoria, 2026-10-02): as
-- 3 RPCs de teto de volume mensal criadas nesta mesma sessão (migrations
-- 558/560/561) calculavam `v_month := date_trunc('month', now())::date` --
-- o banco roda em UTC (confirmado ao vivo: `SHOW timezone` = 'UTC'), então
-- o mês "vira" à meia-noite UTC, que é 21h do dia anterior em São Paulo
-- (UTC-3, sem horário de verão desde 2019). Resultado: o teto mensal
-- resetava ~3h ANTES da virada de mês real pro cliente -- nunca perigoso
-- (reseta cedo demais, nunca tarde demais, então nunca permite exceder o
-- teto por mais tempo), mas inconsistente com o padrão já estabelecido no
-- projeto pra limites mensais sensíveis ao fuso (nextMonthStartSaoPauloIso,
-- pipeline-followup-handlers.ts).
--
-- Fix: trunca o mês a partir do horário de São Paulo
-- (`now() AT TIME ZONE 'America/Sao_Paulo'`), não do UTC cru. Mesmas 3
-- funções, só a linha de v_month muda -- resto idêntico à versão aplicada
-- nas migrations 558/560/561 (confirmado colando a definição viva via
-- pg_get_functiondef antes de reescrever, lição do CLAUDE.md).
CREATE OR REPLACE FUNCTION public.claim_pipeline_followup_volume_slot(p_org_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_plan text;
  v_limit integer;
  v_month date := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_new_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'pipeline_followup_volume_monthly');

  INSERT INTO public.pipeline_followup_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.pipeline_followup_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    UPDATE public.pipeline_followup_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_automation_send_volume_slot(p_org_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_plan text;
  v_limit integer;
  v_month date := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_new_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'automation_send_volume_monthly');

  INSERT INTO public.automation_send_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.automation_send_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    UPDATE public.automation_send_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_flow_send_volume_slot(p_org_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_plan text;
  v_limit integer;
  v_month date := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_new_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  v_limit := public.plan_resource_limit(coalesce(v_plan, ''), 'flow_send_volume_monthly');

  INSERT INTO public.flow_send_volume_counter (org_id, month_start, sent_count, updated_at)
  VALUES (p_org_id, v_month, 1, now())
  ON CONFLICT (org_id, month_start)
    DO UPDATE SET sent_count = public.flow_send_volume_counter.sent_count + 1, updated_at = now()
  RETURNING sent_count INTO v_new_count;

  IF v_new_count > v_limit THEN
    UPDATE public.flow_send_volume_counter
      SET sent_count = sent_count - 1, updated_at = now()
      WHERE org_id = p_org_id AND month_start = v_month;
    RETURN false;
  END IF;

  RETURN true;
END;
$function$;
