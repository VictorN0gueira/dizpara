-- ═══════════════════════════════════════════════════════════════════════════
-- Segurança: apenas o dono (owner) pode criar, alterar ou remover membros
--
-- Problema 1: Victor Nogueira (contato@vnone.com.br) estava com role 'admin'
-- em vez de 'owner'. Fix: promover para 'owner'.
--
-- Problema 2: Admins podiam alterar/remover outros membros (inclusive admins).
-- Decisão: somente o owner da org tem esses poderes. Admins são usuários
-- privilegiados mas não gestores de equipe.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Promover conta fundadora para owner ────────────────────────────────
UPDATE public.profiles
SET role = 'owner'
WHERE id = (
  SELECT id FROM auth.users WHERE email = 'contato@vnone.com.br'
);

-- ── 2. update_member_role: somente owner pode alterar papéis ─────────────
CREATE OR REPLACE FUNCTION public.update_member_role(p_member_id uuid, p_new_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_target_name text;
  v_org_id      uuid;
BEGIN
  IF p_new_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido. Use "admin" ou "member"';
  END IF;

  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode alterar papéis de membros';
  END IF;

  SELECT role, name INTO v_target_role, v_target_name
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O papel do dono não pode ser alterado';
  END IF;

  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;

  PERFORM set_config('app.trusted_role_update', 'false', true);

  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_role_changed',
    v_target_name,
    jsonb_build_object('from', v_target_role, 'to', p_new_role)
  );
END;
$$;

-- ── 3. remove_org_member: somente owner pode remover membros ──────────────
CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role  text;
  v_target_role  text;
  v_target_name  text;
  v_target_email text;
  v_org_id       uuid;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode remover membros';
  END IF;

  SELECT p.role, p.name, u.email
  INTO v_target_role, v_target_name, v_target_email
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.id = p_member_id AND p.org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O dono da organização não pode ser removido';
  END IF;

  IF p_member_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível remover a si mesmo';
  END IF;

  DELETE FROM public.org_invites
  WHERE org_id = v_org_id
    AND lower(email) = lower(v_target_email)
    AND accepted_at IS NULL;

  DELETE FROM auth.users WHERE id = p_member_id;

  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_removed',
    v_target_name,
    jsonb_build_object('role', v_target_role, 'email', v_target_email)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_member_role(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.update_member_role(uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated, service_role;
