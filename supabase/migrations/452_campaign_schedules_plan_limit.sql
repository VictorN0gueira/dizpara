-- 452_campaign_schedules_plan_limit.sql
--
-- ⚠️ Este CREATE OR REPLACE precisa conter o CASE INTEIRO copiado de
-- 419_fix_plan_resource_limit_radar_monitors.sql, com só o ramo
-- 'campaign_schedules' acrescentado. NÃO escrever apenas o ramo novo --
-- CREATE OR REPLACE substitui o corpo inteiro da função. As migrations 230 e
-- 417 já causaram incidente em produção exatamente por esse erro.

CREATE OR REPLACE FUNCTION public.plan_resource_limit(
  p_plan     TEXT,
  p_resource TEXT
) RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    ELSE 0
  END;
$$;

GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- Trigger de enforcement, padrão de enforce_flow_automations_limit(): conta só
-- schedules ATIVOS (enabled=true); encerrados/pausados não ocupam vaga.
CREATE OR REPLACE FUNCTION public.enforce_campaign_schedules_limit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_plan  text;
  v_limit int;
  v_count int;
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;

  SELECT plan INTO v_plan FROM public.subscriptions WHERE org_id = NEW.org_id LIMIT 1;
  v_limit := public.plan_resource_limit(COALESCE(v_plan,'basico'), 'campaign_schedules');

  SELECT count(*) INTO v_count
    FROM public.campaign_schedules
   WHERE org_id = NEW.org_id AND enabled = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % recorrências atingido para o plano.', v_limit
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:campaign_schedules';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_enforce_campaign_schedules_limit ON public.campaign_schedules;
CREATE TRIGGER trg_enforce_campaign_schedules_limit
  BEFORE INSERT OR UPDATE ON public.campaign_schedules
  FOR EACH ROW EXECUTE FUNCTION public.enforce_campaign_schedules_limit();
