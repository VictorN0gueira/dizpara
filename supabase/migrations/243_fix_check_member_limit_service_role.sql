-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX — check_member_limit retornava 500 ao ser chamada por Edge Functions
--
-- Causa raiz: migration 155 adicionou verificação de isolamento usando
-- current_setting('role', true) = 'service_role'. Porém, PostgREST define o
-- papel via "SET LOCAL ROLE service_role" (comando SQL), não via SET CONFIG,
-- então current_setting('role', true) retorna NULL para chamadas service_role.
-- Com a condição falhando, o branch ELSE entrava, my_org_id() retornava NULL
-- (sem sessão de usuário), e p_org_id IS DISTINCT FROM NULL = TRUE → RAISE
-- EXCEPTION 'Acesso negado' → limitError no Edge Function → HTTP 500.
--
-- FIX: substituir current_setting('role', true) por auth.uid() IS NOT NULL.
-- Quando chamada de Edge Function com service_role key, auth.uid() retorna NULL
-- porque não há JWT de usuário na request. O isolamento só é aplicado quando
-- há um usuário autenticado, preservando a proteção anti-enumeração original.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.check_member_limit(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Chamadas de Edge Function (service_role) não têm auth.uid().
  -- Apenas usuários autenticados têm sua org validada — evita enumeração.
  IF auth.uid() IS NOT NULL THEN
    IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
      RAISE EXCEPTION 'Acesso negado: você só pode verificar sua própria organização'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  RETURN (
    SELECT COUNT(*)
    FROM public.profiles
    WHERE org_id = p_org_id
  ) < (
    SELECT public.plan_member_limit(plan)
    FROM public.organizations
    WHERE id = p_org_id
  );
END;
$$;
