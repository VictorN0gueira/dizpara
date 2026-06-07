-- Migration 136: Sistema de equipe — org_invites + check_member_limit + helpers
--
-- profiles.role já existe desde migration 001:
--   role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'member'))
--
-- Papéis:
--   owner  = criador da org (acesso total)
--   admin  = membro com acesso total convidado pelo owner/admin
--   member = vendedor — acesso restrito a leads atribuídos a ele

-- ─────────────────────────────────────────────
-- 1. Tabela de convites
-- ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.org_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email       text NOT NULL,
  role        text NOT NULL DEFAULT 'member'
                CHECK (role IN ('admin', 'member')),
  invited_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  token       text NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '48 hours',
  accepted_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_org_invites_org_id  ON public.org_invites(org_id);
CREATE INDEX IF NOT EXISTS idx_org_invites_token   ON public.org_invites(token);
CREATE INDEX IF NOT EXISTS idx_org_invites_email   ON public.org_invites(email);

ALTER TABLE public.org_invites ENABLE ROW LEVEL SECURITY;

-- owner/admin lê e gerencia convites da própria org
CREATE POLICY "org_invites_admin_all" ON public.org_invites
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND org_id = public.my_org_id()
        AND role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND org_id = public.my_org_id()
        AND role IN ('owner', 'admin')
    )
  );

-- ─────────────────────────────────────────────
-- 2. Limite de membros por plano
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.plan_member_limit(p_plan text)
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 1
    WHEN 'inicial'  THEN 3
    WHEN 'pro'      THEN 10
    WHEN 'business' THEN 9999
    ELSE 1
  END;
$$;

GRANT EXECUTE ON FUNCTION public.plan_member_limit(text) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 3. Verifica se a org pode adicionar mais membros
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.check_member_limit(p_org_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (
    SELECT COUNT(*) FROM public.profiles WHERE org_id = p_org_id
  ) < (
    SELECT public.plan_member_limit(plan)
    FROM public.organizations WHERE id = p_org_id
  );
$$;

REVOKE EXECUTE ON FUNCTION public.check_member_limit(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.check_member_limit(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 4. Lista membros da org (para frontend)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_org_members(p_org_id uuid)
RETURNS TABLE (
  id         uuid,
  name       text,
  email      text,
  role       text,
  avatar_url text,
  created_at timestamptz
) LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.name,
    u.email,
    p.role,
    p.avatar_url,
    p.created_at
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.org_id = p_org_id
  ORDER BY
    CASE p.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
    p.name;
$$;

REVOKE EXECUTE ON FUNCTION public.get_org_members(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_org_members(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 5. Remove membro da org (apenas owner/admin pode)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_org_id      uuid;
BEGIN
  -- Obtém papel do caller
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas admins podem remover membros';
  END IF;

  -- Obtém papel do alvo
  SELECT role INTO v_target_role
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização';
  END IF;

  -- owner não pode ser removido
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O dono da organização não pode ser removido';
  END IF;

  -- admin não pode remover outro admin (só owner pode)
  IF v_target_role = 'admin' AND v_caller_role = 'admin' THEN
    RAISE EXCEPTION 'Apenas o dono pode remover um administrador';
  END IF;

  -- Não pode remover a si mesmo
  IF p_member_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível remover a si mesmo';
  END IF;

  -- Remove o usuário auth e cascade deleta o profile
  PERFORM auth.uid(); -- garante que auth está disponível
  DELETE FROM auth.users WHERE id = p_member_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 6. Atualiza papel de um membro (owner pode promover/rebaixar qualquer um,
--    admin pode promover member → admin mas não pode rebaixar outro admin)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.update_member_role(p_member_id uuid, p_new_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_org_id      uuid;
BEGIN
  IF p_new_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido. Use "admin" ou "member"';
  END IF;

  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  SELECT role INTO v_target_role
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O papel do dono não pode ser alterado';
  END IF;

  -- admin não pode rebaixar outro admin
  IF v_target_role = 'admin' AND v_caller_role = 'admin' AND p_new_role = 'member' THEN
    RAISE EXCEPTION 'Apenas o dono pode alterar o papel de um administrador';
  END IF;

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_member_role(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.update_member_role(uuid, text) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 7. Lista convites pendentes da org (RPC alternativa ao select direto)
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_org_invites(p_org_id uuid)
RETURNS TABLE (
  id         uuid,
  email      text,
  role       text,
  expires_at timestamptz,
  accepted_at timestamptz,
  invited_by_name text,
  created_at timestamptz
) LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

REVOKE EXECUTE ON FUNCTION public.get_org_invites(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_org_invites(uuid) TO authenticated, service_role;
