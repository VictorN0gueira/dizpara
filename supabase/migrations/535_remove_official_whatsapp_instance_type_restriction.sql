-- 535_remove_official_whatsapp_instance_type_restriction.sql
--
-- Pedido do usuário (2026-09-30): remover a restrição de TIPO nas conexões
-- WhatsApp de um plano -- hoje o total de `whatsapp_instances` já é
-- agnóstico de provider (`enforce_whatsapp_instance_limit`, migration 493),
-- mas existe um SUB-limite separado só pra `provider='meta_official'`
-- (`enforce_official_instance_limit`, migration 524) que efetivamente força
-- uma composição fixa (ex.: no plano inicial, total=2 mas oficial<=1, então
-- só dá pra ter no máximo 1 conexão oficial mesmo tendo 2 vagas totais).
-- O usuário quer QUALQUER combinação até o total (2 oficiais, 2 nativas,
-- 1+1) e o total do plano "pro" subindo de 3 para 5.
--
-- Confirmado ao vivo (pg_get_functiondef) antes de escrever esta migration,
-- não só lendo a migration mais antiga (lição documentada no CLAUDE.md sobre
-- "CREATE OR REPLACE FUNCTION perde lógica" -- já aconteceu 3x neste
-- projeto, incluindo nesta MESMA função `plan_resource_limit`):
--   - `plan_resource_limit` viva bate exatamente com a migration 524 (nenhuma
--     migration entre 525 e 534 tocou essa função).
--   - `enforce_whatsapp_instance_limit` (o limite TOTAL, que continua
--     existindo sem mudança nenhuma) conta TODAS as linhas de
--     `whatsapp_instances` da org, sem filtro de `provider` -- já é
--     agnóstico de tipo, nenhuma mudança necessária nela.
--   - `enforce_official_instance_limit` só existe pra impor o sub-limite que
--     está sendo removido aqui.
--
-- Nenhuma migration além da 524 referencia o resource
-- 'whatsapp_official_instances' (grep confirmado em supabase/ inteiro) --
-- seguro remover o branch do CASE junto com a trigger/função.

-- 1. Remove a trigger e a função do sub-limite por tipo (meta_official).
--    O limite TOTAL (trg_enforce_whatsapp_instance_limit) continua intacto.
DROP TRIGGER IF EXISTS trg_enforce_official_instance_limit ON public.whatsapp_instances;
DROP FUNCTION IF EXISTS public.enforce_official_instance_limit();

-- 2. Recria plan_resource_limit colando o CASE INTEIRO da versão viva
--    (9 recursos), removendo só o branch 'whatsapp_official_instances'
--    (não é mais consultado por nenhuma trigger) e subindo
--    'whatsapp_instances'/pro de 3 para 5.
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
        WHEN 'pro'      THEN 5  -- era 3; sem sub-limite de tipo, qualquer combinação até 5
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
    ELSE 0
  END;
$function$;

COMMENT ON FUNCTION public.plan_resource_limit(text, text) IS
  'Limites numéricos de recursos por plano (CASE único). Recursos vivos: '
  'email_configs, whatsapp_instances (TOTAL, agnóstico de provider — sem '
  'sub-limite de tipo desde a migration 535), flow_automations, triggers, '
  'radar_monitors, campaign_schedules, whatsapp_templates, '
  'official_automations. Migration 535 removeu whatsapp_official_instances '
  '(sub-limite de tipo dentro de whatsapp_instances) — ATENÇÃO ao reescrever '
  'esta função: colar o CASE inteiro da definição viva '
  '(pg_get_functiondef), nunca só da migration mais antiga que a criou — '
  'histórico de 3 incidentes reais de perda de lógica nesta MESMA função '
  '(migrations 230, 417, 455).';
