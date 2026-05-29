-- ─────────────────────────────────────────────────────────────────────────────
-- 102: Corrige limites de formulário e email para plano basico
-- Problema: migration 050 usava ELSE 5 como fallback, dando 5 formulários
-- ao plano basico (correto é 1). Mesmo problema em get_form_limit_for_plan.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Atualiza trigger de limite de formulários com case explícito para basico
CREATE OR REPLACE FUNCTION public.check_capture_form_limit()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan   TEXT;
  v_count  INTEGER;
  v_limit  INTEGER;
BEGIN
  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id;

  v_limit := CASE v_plan
    WHEN 'basico'   THEN 1    -- básico: 1 formulário
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1   -- sem limite
    ELSE 1                    -- fallback conservador
  END;

  IF v_limit = -1 THEN RETURN NEW; END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.capture_forms
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'FORM_LIMIT_REACHED'
      USING DETAIL = format('Plano %s permite no máximo %s formulário(s). Faça upgrade para criar mais.', v_plan, v_limit);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_capture_form_limit() FROM PUBLIC;

-- 2. Atualiza função de leitura de limite (usada pelo frontend)
CREATE OR REPLACE FUNCTION public.get_form_limit_for_plan(p_plan TEXT)
RETURNS INTEGER
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 1
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1
    ELSE 1
  END;
$$;

GRANT EXECUTE ON FUNCTION public.get_form_limit_for_plan(TEXT) TO authenticated;
