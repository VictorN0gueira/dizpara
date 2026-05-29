-- ─────────────────────────────────────────────────────────────────────────────
-- 104: Hardening de segurança — search_path e RLS faltando
-- 1. migration 050: check_capture_form_limit e increment_form_submit sem search_path
-- 2. migration 081: webhook_rate_counters com RLS desativado sem policy
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Adiciona search_path a funções SECURITY DEFINER da migration 050
--    (migration 102 já redefiniu check_capture_form_limit com search_path — OK)
--    Apenas increment_form_submit ainda falta:

CREATE OR REPLACE FUNCTION public.increment_form_submit(p_form_id UUID)
RETURNS void
LANGUAGE SQL
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.capture_forms
  SET submit_count = COALESCE(submit_count, 0) + 1
  WHERE id = p_form_id;
$$;

REVOKE ALL ON FUNCTION public.increment_form_submit(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_form_submit(UUID) TO service_role;

-- 2. Habilita RLS em webhook_rate_counters (estava DISABLE via migration 081)
--    e adiciona policy: apenas service_role pode acessar diretamente.
--    Usuários autenticados não devem ver contadores de outras orgs.

ALTER TABLE public.webhook_rate_counters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_webhook_rate_counters" ON public.webhook_rate_counters;
CREATE POLICY "service_role_webhook_rate_counters" ON public.webhook_rate_counters
  USING (auth.role() = 'service_role');
