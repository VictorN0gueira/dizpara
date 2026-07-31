-- Ultimate Code Review — Fase 2.4 (ALTO): admin não-owner destrói contas de
-- autenticação contra o que a UI garante.
--
-- remove_org_member (migration 183) aceita caller role 'owner' OU 'admin',
-- mas:
--   1. TeamSection.tsx:522 já restringe o botão "Remover" a
--      `currentRole === 'owner'` — um admin nunca vê esse botão na UI.
--   2. As RPCs irmãs update_member_role (182) e update_member_permissions
--      (246) exigem owner-only.
-- Ou seja: a ação MAIS destrutiva do trio (apaga a conta de auth.users via
-- DELETE CASCADE, irreversível) é a ÚNICA que aceita admin — um admin
-- chamando a RPC diretamente (contornando a UI) remove qualquer membro
-- não-owner da org, incluindo excluir a conta de outro admin.
--
-- Fix: restringe a owner-only, alinhando com a UI e com as duas RPCs
-- irmãs — a ação mais destrutiva passa a ter PELO MENOS a mesma restrição
-- das menos destrutivas, nunca menos.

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

  IF v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode remover membros';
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
    'member_removed',
    jsonb_build_object('member_id', p_member_id, 'name', v_target_name, 'email', v_target_email, 'role', v_target_role)
  );
END;
$$;
