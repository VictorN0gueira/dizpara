-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX CRÍTICO — delete_operator_account apagava a org inteira quando um
-- membro/admin comum excluía a PRÓPRIA conta, não só quando o OWNER excluía.
--
-- Causa raiz (migration 093_lgpd_consent.sql): a função checava se a
-- ORGANIZAÇÃO tinha exatamente 1 owner no total (`COUNT(*) = 1 FROM profiles
-- WHERE org_id = v_org_id AND role = 'owner'`), sem nunca verificar se quem
-- está se autoexcluindo (p_user_id) é esse owner. Em qualquer org saudável
-- (exatamente 1 owner — o caso normal), um member ou admin que excluísse a
-- própria conta via Configurações → Excluir Conta satisfazia essa condição
-- por acidente e apagava a organização inteira (cascade), owner e todos os
-- dados inclusos — não só o próprio perfil.
--
-- Achado durante revisão de segurança da migration 275 (fix de role owner):
-- a 275 aumenta a superfície desse bug, porque promove todo fundador correto
-- a 'owner', fazendo mais orgs migrarem para o estado "exatamente 1 owner"
-- (antes acidentalmente "protegidas" por terem 0 owners).
--
-- Fix: só apaga a org inteira quando o PRÓPRIO p_user_id é o owner (e é o
-- único). Em qualquer outro caso (member, admin, ou owner com outro
-- co-owner), remove apenas o profile de p_user_id — comportamento sempre
-- pretendido, conforme o comentário original em
-- supabase/functions/delete-account/index.ts:124-127
-- ("validação de ownership dentro da função").
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.delete_operator_account(p_user_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id         UUID;
  v_own_role       TEXT;
  v_is_sole_owner  BOOLEAN;
BEGIN
  -- Só o próprio usuário autenticado pode chamar
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Não autorizado';
  END IF;

  SELECT org_id, role INTO v_org_id, v_own_role FROM profiles WHERE id = p_user_id;
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  -- A org só é apagada quando o PRÓPRIO usuário que está se excluindo é o
  -- owner — nunca baseado apenas na contagem global de owners da org.
  v_is_sole_owner := FALSE;
  IF v_own_role = 'owner' THEN
    SELECT (COUNT(*) = 1) INTO v_is_sole_owner
      FROM profiles
      WHERE org_id = v_org_id AND role = 'owner';
  END IF;

  IF v_is_sole_owner THEN
    -- O próprio owner (único da org) está se excluindo — apaga a org inteira.
    -- ON DELETE CASCADE cuida de todas as tabelas filhas.
    DELETE FROM organizations WHERE id = v_org_id;
  ELSE
    -- Member, admin, ou owner com outro co-owner: remove só este perfil.
    DELETE FROM profiles WHERE id = p_user_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'org_deleted', v_is_sole_owner);
END;
$$;
