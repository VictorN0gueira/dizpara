-- INCIDENTE EM PRODUÇÃO (2026-08-01): criar um monitor do Radar sempre
-- falhava com "Limite de 0 monitor(es) ativo(s) do Radar atingido para o
-- plano <qualquer>" — em QUALQUER plano, mesmo sem nenhum monitor ativo.
--
-- Causa raiz: a migration 191 estendeu plan_resource_limit() com um CASE
-- para 'radar_monitors' (básico=1, inicial=3, pro=10, business=9999). A
-- migration 230, ao adicionar 'flow_automations', fez CREATE OR REPLACE
-- FUNCTION reescrevendo o corpo inteiro SEM copiar o CASE de
-- 'radar_monitors' da 191 — CREATE OR REPLACE substitui a função inteira,
-- não faz merge. Daquele deploy em diante, plan_resource_limit(plano,
-- 'radar_monitors') sempre caiu no ELSE 0, e enforce_radar_monitor_limit()
-- (migration 191) bloqueava a criação do PRIMEIRO monitor de qualquer org
-- (v_count=0 >= v_limit=0 já é verdadeiro). A migration 417 (hoje) reescreveu
-- a função de novo pra adicionar 'triggers' e cometeu o MESMO erro,
-- perpetuando o bug em vez de corrigi-lo por não ter visto este achado a
-- tempo — corrigido nesta migration junto com a causa original.
--
-- Fix: reescreve plan_resource_limit uma última vez incluindo TODOS os
-- recursos vigentes (email_configs, whatsapp_instances, flow_automations,
-- triggers, radar_monitors) numa função só, canônica. Qualquer migration
-- futura que adicionar um novo recurso DEVE copiar este CASE inteiro — não
-- escrever um novo do zero.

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
    ELSE 0
  END;
$$;

GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;
