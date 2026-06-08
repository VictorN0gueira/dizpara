-- Migration 155: check_member_limit só pode ser chamada para a própria org
--
-- BUG: check_member_limit(p_org_id) era chamável por qualquer usuário autenticado
-- com qualquer org_id. Embora retorne apenas true/false, permite enumeração
-- binária da contagem de membros de orgs alheias por força bruta.
--
-- FIX: Adicionar validação que p_org_id == my_org_id() antes de executar.
-- Edge functions que usam service_role não são afetadas (current_setting('role')
-- retorna 'service_role' e a validação é pulada).

CREATE OR REPLACE FUNCTION public.check_member_limit(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role (edge functions) pode verificar qualquer org
  IF current_setting('role', true) = 'service_role' THEN
    NULL; -- prosseguir
  ELSE
    -- Usuários autenticados só podem verificar sua própria org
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
