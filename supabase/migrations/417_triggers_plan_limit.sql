-- Ultimate Code Review — achado 26.13 (BAIXO): não existia limite de
-- gatilhos de automação por plano (grep trigger_limit/max_triggers: zero).
-- Espelha exatamente o padrão já usado para flow_automations (migration 230)
-- — mesmos tiers (básico=1, inicial=5, pro=10, business=25), decisão
-- confirmada com o usuário (2026-08-01).
--
-- Gatilhos de sistema (is_system=true, seedados automaticamente por org)
-- NÃO contam pra esse limite — são provisionados pela plataforma, não
-- criados pelo usuário.
--
-- IMPORTANTE: manter em sync com src/contexts/OrgContext.tsx TRIGGERS_LIMITS.

-- ── Seção A: estende plan_resource_limit (já existe desde a 230) ──────────────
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
    ELSE 0
  END;
$$;

-- ── Seção B: função do trigger BEFORE INSERT ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_triggers_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_count integer;
  v_limit integer;
BEGIN
  -- Gatilhos de sistema não contam pra esse limite nem o disparam.
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;

  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR SHARE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := plan_resource_limit(v_plan, 'triggers');

  SELECT COUNT(*) INTO v_count
  FROM public.triggers
  WHERE org_id = NEW.org_id
    AND is_system = false;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % gatilho(s) atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:triggers';
  END IF;

  RETURN NEW;
END;
$$;

-- ── Seção C: cria o trigger (idempotente) ──────────────────────────────────────
DROP TRIGGER IF EXISTS trg_enforce_triggers_limit ON public.triggers;

CREATE TRIGGER trg_enforce_triggers_limit
  BEFORE INSERT ON public.triggers
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_triggers_limit();
