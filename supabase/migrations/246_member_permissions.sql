-- Migration 246: Permissões granulares por membro
--
-- Permite que o dono da organização libere ou restrinja módulos específicos
-- para cada membro (admin ou vendedor) via um objeto jsonb de flags.
--
-- Flags disponíveis:
--   can_access_connections  — acesso à página de Conexões
--   can_access_billing      — acesso à página de Cobrança
--   can_access_automations  — acesso à página de Automações
--   can_manage_campaigns    — criar e editar Campanhas
--   can_manage_forms        — criar e editar Formulários
--
-- Quando a flag não existe no jsonb (campo ausente), o sistema aplica o
-- padrão por papel: admin → true em todas; member → false nas 3 primeiras,
-- true nas 2 últimas.

-- 1. Coluna de permissões no perfil do membro
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2. Atualizar get_org_members para incluir o campo permissions
-- DROP necessário pois o tipo de retorno muda (nova coluna permissions)
DROP FUNCTION IF EXISTS public.get_org_members(uuid);
CREATE FUNCTION public.get_org_members(p_org_id uuid)
RETURNS TABLE (
  id          uuid,
  name        text,
  email       text,
  role        text,
  avatar_url  text,
  created_at  timestamptz,
  permissions jsonb
) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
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
    p.created_at,
    p.permissions
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.org_id = p_org_id
  ORDER BY
    CASE p.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
    p.name;
END;
$$;

-- 3. RPC para o dono alterar permissões de um membro
CREATE OR REPLACE FUNCTION public.update_member_permissions(
  p_member_id   uuid,
  p_permissions jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_caller_org  uuid;
  v_member_org  uuid;
  v_member_role text;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_caller_org
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode alterar permissões'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id, role INTO v_member_org, v_member_role
  FROM public.profiles WHERE id = p_member_id;

  IF v_member_org IS NULL OR v_member_org <> v_caller_org THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_member_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível alterar permissões do dono da organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.profiles
  SET permissions = p_permissions, updated_at = now()
  WHERE id = p_member_id;
END;
$$;

REVOKE ALL ON FUNCTION public.update_member_permissions(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_member_permissions(uuid, jsonb) TO authenticated;
