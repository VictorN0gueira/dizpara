-- ─────────────────────────────────────────────────────────────────────────────
-- 230: Limites de Fluxos PLUS por plano — enforcement inquebrável via trigger
-- Básico: 1  |  Starter: 5  |  Pro: 10  |  Business: 25
-- IMPORTANTE: manter em sync com src/contexts/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS
--             e supabase/functions/_shared/plan-limits.ts FLOW_AUTOMATIONS_LIMITS
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Seção A: Estender plan_resource_limit para 'flow_automations' ─────────────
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
    ELSE 0
  END;
$$;

-- ── Seção B: Função do trigger BEFORE INSERT ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_flow_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_count integer;
  v_limit integer;
BEGIN
  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR SHARE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := plan_resource_limit(v_plan, 'flow_automations');

  SELECT COUNT(*) INTO v_count
  FROM public.flow_automations
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % Fluxo(s) PLUS atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:flow_automations';
  END IF;

  RETURN NEW;
END;
$$;

-- ── Seção C: Criar trigger (idempotente) ──────────────────────────────────────
DROP TRIGGER IF EXISTS trg_enforce_flow_automations_limit ON public.flow_automations;

CREATE TRIGGER trg_enforce_flow_automations_limit
  BEFORE INSERT ON public.flow_automations
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_flow_automations_limit();
