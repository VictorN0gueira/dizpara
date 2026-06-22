-- ─────────────────────────────────────────────────────────────────────────────
-- 231: Corrigir race condition e null-plan no trigger enforce_flow_automations_limit
--
-- Problema 1: FOR SHARE não serializa INSERTs concorrentes da mesma org.
--   Dois INSERTs simultâneos podem ler o mesmo COUNT e ambos passarem.
--   Fix: FOR UPDATE na row de organizations serializa os INSERTs por org.
--
-- Problema 2: IF v_plan IS NULL THEN RETURN NEW silenciosamente permite INSERT
--   se a org não tiver plano definido.
--   Fix: rejeitar explicitamente com exceção informativa.
-- ─────────────────────────────────────────────────────────────────────────────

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
  -- FOR UPDATE serializa INSERTs concorrentes da mesma org:
  -- qualquer outro INSERT aguarda até esta transação commitar ou rollback.
  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR UPDATE;

  -- Org inexistente ou plano nulo → rejeitar (não permitir bypass silencioso)
  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'Organização % sem plano definido', NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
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
