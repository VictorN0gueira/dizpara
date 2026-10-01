-- 553_pipeline_followup_plan_limits.sql
--
-- Migration 553: 2 chaves novas em plan_resource_limit() pro follow-up por
-- estágio (Plano 3/3) -- 'pipeline_followup_rules' (quantidade de regras
-- ATIVAS simultâneas, por org) e 'pipeline_followup_volume_monthly' (envios
-- reais de follow-up por mês, contando os caminhos immediate E inactivity
-- juntos -- ver Task 5/pipeline-followup-handlers.ts).
--
-- Números escolhidos espelhando a mesma progressão de outros limites do
-- projeto (ex. email_configs: 2/5/10): regras ativas mais contidas que
-- e-mail porque cada regra pode gerar envio recorrente; volume mensal
-- dimensionado pra não ser o gargalo prático de uma conta pequena/média.
--
-- Confirmado ao vivo (pg_get_functiondef) antes de escrever esta migration,
-- não só lendo a migration mais antiga (lição documentada no CLAUDE.md sobre
-- "CREATE OR REPLACE FUNCTION perde lógica" -- já aconteceu nesta MESMA
-- função nas migrations 230/417/455, e de novo entre as migrations 524→535):
--   - A definição viva bate byte a byte com a migration 535 (nenhuma
--     migration entre 536 e 552 tocou esta função) -- **8 branches**, não 9
--     como o plano deste Plano 3/3 (task-2-brief.md) assumia: o branch
--     'whatsapp_official_instances' foi REMOVIDO na migration 535
--     (2026-09-30, sub-limite de tipo nativa/oficial eliminado) e
--     'whatsapp_instances'/pro subiu de 3 para 5. O brief desta task ainda
--     documentava os 9 branches antigos (congelados no momento em que o
--     plano foi escrito) -- a definição viva manda, não o texto do brief.
--   - Vários branches (flow_automations, triggers, radar_monitors,
--     campaign_schedules) também têm um 4º tier 'basico' que o brief não
--     mencionava -- preservado tal qual, sem alteração.
--   - CASE INTEIRO colado abaixo é a saída real de pg_get_functiondef,
--     reformatada só pra indentação (sem nenhuma mudança de valor/branch
--     fora dos 2 branches novos ao final).
--
-- Fix round 1 (review da Task 2): as 2 chaves novas caíam em ELSE 0 pro
-- plano 'basico' -- confirmado que 'basico' é plano ATIVO vendido hoje
-- (Billing.tsx), não legado, então isso zeraria a feature pra esse tier sem
-- nenhuma decisão de produto por trás (mesma classe de "exclusão silenciosa"
-- já documentada como causa de incidente real -- migration 455, CLAUDE.md).
-- Adicionado 'basico'=1 em pipeline_followup_rules (espelha os outros 4
-- recursos "categoria automação" do mesmo CASE) e 'basico'=30 em
-- pipeline_followup_volume_monthly (fração conservadora de inicial=100).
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
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5  -- era 3; sem sub-limite de tipo, qualquer combinação até 5+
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
    -- Recursos novos (Fase 2, Bloco 1, 2026-09-21) --------------------------
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 10
        WHEN 'pro'      THEN 30
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    -- Recurso novo (migration 553, Plano 3/3 -- follow-up por estágio):
    -- quantidade de pipeline_followup_rules com is_active=true ao mesmo
    -- tempo, por org (enforçado por trigger de banco, migration 552).
    -- 'basico'=1: mesmo valor dos outros 4 recursos "categoria automação"
    -- já presentes neste CASE (flow_automations/triggers/radar_monitors/
    -- campaign_schedules) -- follow-up por estágio é arquiteturalmente da
    -- mesma categoria, diferente de whatsapp_templates/official_automations
    -- (específicos de WhatsApp Oficial, de fora do plano basico). Fix da
    -- review Task 2: basico é plano ATIVO vendido hoje (R$87/mês,
    -- Billing.tsx), não legado -- cair no ELSE 0 zeraria a feature pra esse
    -- tier sem nenhuma decisão de produto por trás.
    WHEN p_resource = 'pipeline_followup_rules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    -- Recurso novo (migration 553): envios reais de follow-up por mês, por
    -- org (conta os caminhos immediate E inactivity juntos -- enforçado no
    -- motor de envio, não por trigger -- ver Task 5).
    -- 'basico'=30: sem precedente direto de "volume" no CASE pra espelhar
    -- (fix da review Task 2) -- fração conservadora de inicial=100,
    -- suficiente pra 1 regra ativa rodando num plano de entrada.
    WHEN p_resource = 'pipeline_followup_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 30
        WHEN 'inicial'  THEN 100
        WHEN 'pro'      THEN 500
        WHEN 'business' THEN 2000
        ELSE 0
      END
    ELSE 0
  END;
$function$;

COMMENT ON FUNCTION public.plan_resource_limit(text, text) IS
  'Limites numéricos de recursos por plano (CASE único). Recursos vivos: '
  'email_configs, whatsapp_instances (TOTAL, agnóstico de provider — sem '
  'sub-limite de tipo desde a migration 535), flow_automations, triggers, '
  'radar_monitors, campaign_schedules, whatsapp_templates, '
  'official_automations, pipeline_followup_rules (migration 553, com tier '
  'basico=1), pipeline_followup_volume_monthly (migration 553, com tier '
  'basico=30). Migration 535 removeu '
  'whatsapp_official_instances (sub-limite de tipo dentro de '
  'whatsapp_instances) — ATENÇÃO ao reescrever esta função: colar o CASE '
  'inteiro da definição viva (pg_get_functiondef), nunca só da migration '
  'mais antiga que a criou — histórico de incidentes reais de perda de '
  'lógica nesta MESMA função (migrations 230, 417, 455, e a divergência '
  'entre a 524 e a 535 achada ao escrever a 553).';
