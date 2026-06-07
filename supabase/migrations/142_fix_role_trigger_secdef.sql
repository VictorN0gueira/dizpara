-- Migration 142: Corrigir trigger prevent_profile_sensitive_update para RPCs SECURITY DEFINER
--
-- PROBLEMA encontrado em auditoria 2026-06-07:
--   O trigger verifica current_setting('role') para detectar contexto confiável.
--   Quando uma RPC SECURITY DEFINER (ex: update_member_role) roda a partir de uma
--   sessão authenticated, current_setting('role') ainda retorna 'authenticated'
--   (o PostgREST define isso via SET LOCAL). O trigger bloqueia o UPDATE mesmo
--   vindo de uma RPC legítima com SECURITY DEFINER.
--
-- Solução (dupla camada):
--   1. Trigger agora verifica current_setting('app.trusted_role_update', true) = 'true'
--      como segunda condição de bypass para RPCs confiáveis.
--   2. update_member_role sinaliza contexto confiável via set_config() antes do UPDATE.
--   3. Atacante não pode abusar: REVOKE ainda bloqueia UPDATE direto via REST;
--      e set_config só persiste na transação atual (is_local = true).

-- ─────────────────────────────────────────────
-- 1. Atualizar trigger para aceitar bypass via GUC local
-- ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Permite service_role (Edge Functions, admin-actions) e superusuários internos
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Permite RPCs SECURITY DEFINER que sinalizaram contexto confiável via GUC local
  -- GUC 'app.trusted_role_update' é definido por update_member_role antes do UPDATE
  -- e automaticamente resetado ao fim da transação (is_local = true)
  IF current_setting('app.trusted_role_update', true) = 'true' THEN
    RETURN NEW;
  END IF;

  -- Bloqueia alterações de role via sessão authenticated não sinalizada
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de org_id (troca de organização)
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

-- ─────────────────────────────────────────────
-- 2. Atualizar update_member_role para sinalizar contexto confiável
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

  -- admin não pode rebaixar outro admin (apenas o owner pode)
  IF v_target_role = 'admin' AND v_caller_role = 'admin' AND p_new_role = 'member' THEN
    RAISE EXCEPTION 'Apenas o dono pode alterar o papel de um administrador';
  END IF;

  -- Sinaliza contexto confiável ao trigger (defense-in-depth)
  -- is_local = true: GUC scoped à transação atual; resetado automaticamente
  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET role = p_new_role
  WHERE id = p_member_id AND org_id = v_org_id;

  -- Reseta o GUC após o UPDATE por boa prática
  PERFORM set_config('app.trusted_role_update', 'false', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_member_role(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.update_member_role(uuid, text) TO authenticated, service_role;

-- ─────────────────────────────────────────────
-- 3. Comentário de segurança
-- ─────────────────────────────────────────────
-- VETORES PROTEGIDOS:
--   A. PATCH REST direto → REVOKE UPDATE(role) bloqueia authenticated (migração 141)
--   B. PATCH REST com set_config abusado → REVOKE ainda bloqueia a nível de coluna
--   C. update_member_role por org admin → GUC sinalizado → trigger permite ✓
--   D. admin-actions (service_role) → current_setting('role')='service_role' → permite ✓
--
-- SEGURANÇA DO BYPASS VIA GUC:
--   - Atacante não pode chamar set_config + PATCH na mesma transação via REST normal
--   - Cada request REST é uma transação própria (autocommit PostgREST)
--   - Mesmo que chamasse set_config via RPC, REVOKE de coluna ainda bloqueia o PATCH
