-- Migration 183: Permite admin remover outros admins + limpeza de convites ao remover membro
--
-- Problemas corrigidos:
-- 1. remove_org_member bloqueava admin-on-admin (inconsistência com frontend e migration 182)
--    Seguro porque: owner nunca pode ser removido, self-remove bloqueado, caller deve ser admin/owner
-- 2. Ao remover um membro, convites pendentes com o mesmo email da mesma org são cancelados
--    Evita invites órfãos que poderiam confundir o fluxo de re-adição

CREATE OR REPLACE FUNCTION public.remove_org_member(p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role text;
  v_target_role text;
  v_target_name text;
  v_target_email text;
  v_org_id      uuid;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas admins podem remover membros';
  END IF;

  -- Captura dados do alvo ANTES do DELETE
  SELECT p.role, p.name, u.email
  INTO v_target_role, v_target_name, v_target_email
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.id = p_member_id AND p.org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização';
  END IF;

  -- Owner nunca pode ser removido
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O dono da organização não pode ser removido';
  END IF;

  -- Não pode remover a si mesmo
  IF p_member_id = auth.uid() THEN
    RAISE EXCEPTION 'Não é possível remover a si mesmo';
  END IF;

  -- Cancela convites pendentes do email deste membro nesta org
  -- (evita invites órfãos que bloqueariam re-adição futura)
  DELETE FROM public.org_invites
  WHERE org_id = v_org_id
    AND lower(email) = lower(v_target_email)
    AND accepted_at IS NULL;

  -- Remove o usuário auth; CASCADE apaga o profile
  DELETE FROM auth.users WHERE id = p_member_id;

  -- Loga o evento com papel e email capturados antes do DELETE
  PERFORM public.log_org_event(
    v_org_id,
    auth.uid(),
    'member_removed',
    v_target_name,
    jsonb_build_object('role', v_target_role, 'email', v_target_email)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated, service_role;
