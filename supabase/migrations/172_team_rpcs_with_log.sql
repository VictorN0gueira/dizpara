-- supabase/migrations/172_team_rpcs_with_log.sql
--
-- Adiciona chamadas a log_org_event nas RPCs de gestão de equipe.
--
-- remove_org_member  → captura nome e papel do alvo ANTES do DELETE (CASCADE apaga profile),
--                      depois loga 'member_removed'.
-- update_member_role → captura nome e papel antigo ANTES do UPDATE,
--                      depois loga 'member_role_changed'.
--
-- Ambas permanecem SECURITY DEFINER (rodam como postgres), o que permite chamar
-- log_org_event mesmo com o REVOKE de authenticated em vigor.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. remove_org_member
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_target_name text;
  v_org_id      uuid;
BEGIN
  -- Obtém papel do caller
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas admins podem remover membros';
  END IF;

  -- Obtém papel e nome do alvo ANTES do DELETE
  -- (o DELETE em auth.users cascata para profiles, apagando o registro)
  SELECT role, name INTO v_target_role, v_target_name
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

  -- Remove o usuário auth; CASCADE apaga o profile
  DELETE FROM auth.users WHERE id = p_member_id;

  -- Loga o evento (variáveis já capturadas antes do DELETE)
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_removed',
    v_target_name,
    jsonb_build_object('role', v_target_role)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. update_member_role
-- ─────────────────────────────────────────────────────────────────────────────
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

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  -- Captura nome e papel antigo do alvo ANTES do UPDATE
  SELECT role, name INTO v_target_role, v_target_name
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O papel do dono não pode ser alterado';
  END IF;

  -- admin não pode rebaixar outro admin (apenas o owner pode)
  IF v_target_role = 'admin' AND v_caller_role = 'admin' AND p_new_role = 'member' THEN
    RAISE EXCEPTION 'Apenas o dono pode alterar o papel de um administrador';
  END IF;

  -- Sinaliza contexto confiável ao trigger (defense-in-depth, de migração 142)
  -- is_local = true: GUC scoped à transação atual; resetado automaticamente
  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;

  -- Reseta o GUC após o UPDATE por boa prática
  PERFORM set_config('app.trusted_role_update', 'false', true);

  -- Loga o evento com papel antigo e novo
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_role_changed',
    v_target_name,
    jsonb_build_object('from', v_target_role, 'to', p_new_role)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_member_role(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.update_member_role(uuid, text) TO authenticated, service_role;
