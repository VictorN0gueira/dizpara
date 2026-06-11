-- Migration 182: Permite admin alterar papel de outros admins
-- Contexto: a restrição original bloqueava admin rebaixando outro admin, mas é seguro
-- remover porque (1) 'owner' não pode ser atribuído via esta RPC, (2) o target 'owner'
-- já é protegido, (3) admins não podem elevar acima de 'admin'.
-- Sem esta mudança, o botão de editar papel na tela de equipe não funciona para
-- membros com role 'admin' quando o caller também é 'admin'.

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
  -- Apenas 'admin' e 'member' são papéis atribuíveis (nunca 'owner')
  IF p_new_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Papel inválido. Use "admin" ou "member"';
  END IF;

  SELECT role, org_id INTO v_caller_role, v_org_id
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  -- Captura nome e papel atual do alvo
  SELECT role, name INTO v_target_role, v_target_name
  FROM public.profiles
  WHERE id = p_member_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado';
  END IF;

  -- O papel do owner nunca pode ser alterado
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'O papel do dono não pode ser alterado';
  END IF;

  -- Sinaliza contexto confiável ao trigger (defense-in-depth, de migração 142)
  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;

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
