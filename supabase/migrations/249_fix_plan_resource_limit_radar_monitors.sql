-- Migration 249: restaura o caso 'radar_monitors' em plan_resource_limit()
--
-- A migration 191 adicionou 'radar_monitors' a plan_resource_limit() via
-- CREATE OR REPLACE FUNCTION. Uma migration posterior (230, flow_automations)
-- também fez CREATE OR REPLACE FUNCTION nessa mesma função, mas partindo de
-- uma versão anterior à 191 — sobrescrevendo e perdendo o caso radar_monitors
-- sem querer. Resultado: plan_resource_limit(qualquer_plano, 'radar_monitors')
-- caía no ELSE 0, e o trigger trg_enforce_radar_monitor_limit bloqueava a
-- criação de QUALQUER monitor do Radar em QUALQUER plano (0 >= 0).
--
-- Valores alinhados com MONITOR_LIMITS em src/contexts/OrgContext.tsx.

CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
RETURNS integer
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $function$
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
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    ELSE 0
  END;
$function$;
