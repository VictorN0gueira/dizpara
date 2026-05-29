-- ─────────────────────────────────────────────────────────────────────────────
-- 101: Adiciona plano "basico" — entrada de funil R$52/mês
-- 500 leads, 1 email SMTP, 0 WhatsApp, 0 IA/semana, 1 formulário
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Adiciona 'basico' ao check constraint de organizations.plan
ALTER TABLE public.organizations
  DROP CONSTRAINT IF EXISTS organizations_plan_check;

ALTER TABLE public.organizations
  ADD CONSTRAINT organizations_plan_check
  CHECK (plan IN ('basico', 'inicial', 'pro', 'business'));

-- 2. Atualiza limites de recursos (email configs e WhatsApp instances)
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
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'basico'   THEN 0
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    ELSE 0
  END;
$$;

-- 3. Atualiza limite de quota de IA por semana
CREATE OR REPLACE FUNCTION public.ai_quota_limit_for_plan(p_plan TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'business' THEN 5000
    WHEN 'pro'      THEN  500
    WHEN 'inicial'  THEN  100
    WHEN 'basico'   THEN    0  -- plano básico não inclui IA
    ELSE                    0
  END;
$$;

-- 4. Limite de leads por ciclo
-- (PLAN_LIMITS em OrgContext.tsx é o source of truth no frontend;
--  a enforcement real é via reserve_leads RPC que já lê organizations.leads_limit)
-- Nada a fazer no banco — leads_limit é gerenciado pela migration de ciclos.
