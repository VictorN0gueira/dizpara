-- Migration 140: Hardening de segurança do sistema de equipe
--
-- Fixes:
--   1. check_email_exists / check_email_in_org — substitui listUsers() nas edge functions
--   2. get_org_members + get_org_invites — validação de org do caller (previne cross-org enumeration)
--   3. Trigger prevent_member_reassignment — member não pode alterar assigned_to via API direta
--   4. accept-invite re-verifica limite de membros (via check_member_limit já existente)

-- ─────────────────────────────────────────────
-- 1. Verifica se email existe em qualquer conta do sistema
--    Usado por accept-invite (service_role only — não expor ao authenticated)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.check_email_exists(p_email text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS(
    SELECT 1 FROM auth.users WHERE lower(email) = lower(trim(p_email))
  );
$$;

REVOKE EXECUTE ON FUNCTION public.check_email_exists(text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.check_email_exists(text) TO service_role;

-- ─────────────────────────────────────────────
-- 2. Verifica se email já é membro de uma org específica
--    Usado por invite-member (service_role only)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.check_email_in_org(p_email text, p_org_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS(
    SELECT 1
    FROM public.profiles pr
    JOIN auth.users u ON u.id = pr.id
    WHERE lower(u.email) = lower(trim(p_email))
      AND pr.org_id = p_org_id
  );
$$;

REVOKE EXECUTE ON FUNCTION public.check_email_in_org(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.check_email_in_org(text, uuid) TO service_role;

-- ─────────────────────────────────────────────
-- 3. Rebuild get_org_members com validação de org do caller
--    CRÍTICO: versão anterior permitia qualquer autenticado ler membros de qualquer org
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_org_members(p_org_id uuid)
RETURNS TABLE (
  id         uuid,
  name       text,
  email      text,
  role       text,
  avatar_url text,
  created_at timestamptz
) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  -- Garante que o caller pertence à mesma org que está consultando
  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'Acesso negado: você só pode consultar membros da sua organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.name,
    u.email::text,
    p.role,
    p.avatar_url,
    p.created_at
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.org_id = p_org_id
  ORDER BY
    CASE p.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
    p.name;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_org_members(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_org_members(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 4. Rebuild get_org_invites com validação de org do caller
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_org_invites(p_org_id uuid)
RETURNS TABLE (
  id              uuid,
  email           text,
  role            text,
  expires_at      timestamptz,
  accepted_at     timestamptz,
  invited_by_name text,
  created_at      timestamptz
) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'Acesso negado: você só pode consultar convites da sua organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Apenas admins podem listar convites
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem ver convites pendentes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    oi.id,
    oi.email,
    oi.role,
    oi.expires_at,
    oi.accepted_at,
    p.name AS invited_by_name,
    oi.created_at
  FROM public.org_invites oi
  LEFT JOIN public.profiles p ON p.id = oi.invited_by
  WHERE oi.org_id = p_org_id
    AND oi.accepted_at IS NULL
    AND oi.expires_at > now()
  ORDER BY oi.created_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_org_invites(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_org_invites(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 5. Trigger: member não pode alterar assigned_to
--    A WITH CHECK do leads_member_access não impede mudança de assigned_to via HTTP/API.
--    Este trigger é a camada de defesa no banco — independente do frontend.
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.prevent_member_reassignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  -- Só bloqueia se o assigned_to realmente mudou
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN
    RETURN NEW;
  END IF;

  -- service_role (edge functions, triggers internos) pode sempre reatribuir
  IF current_setting('role') = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role = 'member' THEN
    RAISE EXCEPTION 'Vendedores não podem reatribuir leads. Solicite a um administrador.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_member_reassignment ON public.leads;
CREATE TRIGGER trg_prevent_member_reassignment
  BEFORE UPDATE ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_member_reassignment();

-- ─────────────────────────────────────────────
-- 6. Comentário de segurança desta migration
-- ─────────────────────────────────────────────

-- VETORES BLOQUEADOS nesta migration:
--
-- A. Cross-org member enumeration (IDOR):
--    get_org_members e get_org_invites agora validam p_org_id == my_org_id().
--    Mesmo sendo SECURITY DEFINER, não retornam dados de orgs alheias.
--
-- B. Member alterando assigned_to via API direta (PATCH /rest/v1/leads):
--    O trigger trg_prevent_member_reassignment bloqueia no banco.
--    Independe do frontend ou do RLS — é a última linha de defesa.
--
-- C. listUsers() não-escalável (bug funcional):
--    Substituído por check_email_exists / check_email_in_org que consultam
--    auth.users via SQL, sem paginação e com lookup O(1) via índice.
--
-- D. Plan bypass em accept-invite:
--    A edge function accept-invite agora re-verifica check_member_limit antes
--    de criar o usuário, impedindo que convites criados antes de um downgrade
--    excedam o limite do novo plano.
