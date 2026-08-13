-- 454_fire_campaign_schedule_now.sql
--
-- Achado real na Tarefa 19 (CampaignScheduleDetail.tsx, botão "Disparar
-- agora"): create_campaign_schedule_occurrence (migration 451) é
-- REVOKE ALL FROM authenticated/anon -- GRANT só pra service_role, de
-- propósito (é a RPC atômica chamada pelo cron/edge function, não deve ser
-- invocável por qualquer usuário autenticado com um schedule_id arbitrário
-- de outra org). Chamar essa RPC direto do browser retornaria
-- "permission denied for function".
--
-- Este wrapper segue o MESMO padrão de authz já usado por restart_campaign/
-- pause_campaign/resume_campaign (my_org_id() + my_org_role() checados
-- dentro da função, SECURITY DEFINER, GRANT só pra authenticated) -- confirma
-- que o schedule pertence à org do usuário e que o papel é owner/admin antes
-- de repassar pra RPC atômica de verdade.

CREATE OR REPLACE FUNCTION public.fire_campaign_schedule_now(p_schedule_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org_id uuid;
  v_caller_org_id uuid := public.my_org_id();
  v_role text := public.my_org_role();
BEGIN
  IF v_caller_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING ERRCODE = 'check_violation';
  END IF;

  SELECT org_id INTO v_org_id FROM public.campaign_schedules WHERE id = p_schedule_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Recorrência não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_org_id <> v_caller_org_id THEN
    RAISE EXCEPTION 'Sem permissão para esta recorrência' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas owner/admin podem disparar recorrências manualmente' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN public.create_campaign_schedule_occurrence(p_schedule_id, now());
END $$;

REVOKE ALL ON FUNCTION public.fire_campaign_schedule_now(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fire_campaign_schedule_now(uuid) TO authenticated;
