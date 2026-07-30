-- Migration 340: corrige regressão introduzida pela migration 339
--
-- BUG encontrado em teste E2E real (2026-07-30, minutos depois de aplicar a
-- migration 339 em produção): `prevent_profile_sensitive_update` (trigger de
-- defesa dupla da migration 141) foi RECRIADO pela migration 339 sem o bypass
-- via GUC que a migration 142 já tinha adicionado ("current_setting('role')
-- não reflete o owner durante execução SECURITY DEFINER quando chamado via
-- PostgREST como authenticated — só reflete SET ROLE explícito"). Isso
-- quebrou DUAS coisas ao mesmo tempo:
--   1. `update_member_role`/`remove_org_member` (migrations 142/245) —
--      dependem do GUC `app.trusted_role_update` pra alterar `role` — passaram
--      a ser bloqueadas pelo próprio trigger que deveriam poder atravessar.
--   2. A RPC `record_terms_acceptance` (migration 339) — seu próprio UPDATE
--      em profiles.accepted_terms_at/terms_version era bloqueado pelo MESMO
--      trigger que a RPC deveria poder atravessar, porque a checagem
--      `current_setting('role') IN ('service_role','postgres',...)` também
--      não passa quando a RPC é chamada por um usuário authenticated via
--      PostgREST (só passa para service_role real ou psql direto como postgres).
--
-- Confirmado ao vivo: `record-terms-acceptance` retornou 400 "Alteração de
-- aceite de termos não permitida diretamente" ao tentar aceitar os termos
-- via TermsGate com uma conta de teste real.
--
-- Fix: restaura o bypass via GUC (migration 142) E estende o mesmo padrão
-- pras colunas de aceite — `record_terms_acceptance` agora sinaliza
-- `app.trusted_terms_update` antes do seu UPDATE, exatamente como
-- `update_member_role` já faz pra `app.trusted_role_update`.

CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Permite service_role (Edge Functions, admin-actions) e superusuários internos
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Permite update_member_role/remove_org_member (migrations 142/245), que
  -- sinalizam contexto confiável via GUC local antes do UPDATE.
  IF current_setting('app.trusted_role_update', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Fase 2 da auditoria de veracidade/LGPD (2026-07-30, migration 339): aceite
  -- de termos só pela RPC record_terms_acceptance, que sinaliza contexto
  -- confiável via GUC local antes do UPDATE — mesmo padrão de update_member_role.
  IF current_setting('app.trusted_terms_update', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF NEW.accepted_terms_at IS DISTINCT FROM OLD.accepted_terms_at THEN
    RAISE EXCEPTION 'Alteração de aceite de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.terms_version IS DISTINCT FROM OLD.terms_version THEN
    RAISE EXCEPTION 'Alteração de versão de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_terms_acceptance(
  p_version    text,
  p_context    text DEFAULT 'gate',
  p_ip         text DEFAULT NULL,
  p_user_agent text DEFAULT NULL,
  p_user_id    uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
BEGIN
  IF p_version IS NULL OR btrim(p_version) = '' THEN
    RAISE EXCEPTION 'terms_version obrigatória' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_context NOT IN ('signup', 'gate', 'invite') THEN
    RAISE EXCEPTION 'context inválido: %', p_context USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF current_setting('role', true) = 'service_role' AND p_user_id IS NOT NULL THEN
    v_user_id := p_user_id;
  ELSIF auth.uid() IS NOT NULL THEN
    v_user_id := auth.uid();
  ELSE
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id INTO v_org_id FROM public.profiles WHERE id = v_user_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, ip_address, user_agent, context)
  VALUES (v_org_id, v_user_id, p_version, p_ip, p_user_agent, p_context);

  -- Sinaliza contexto confiável ao trigger (mesmo padrão de update_member_role,
  -- migration 142/245) — necessário pq SECURITY DEFINER, sozinho, NÃO muda o
  -- que current_setting('role') retorna quando chamado por um usuário
  -- authenticated via PostgREST (confirmado ao vivo — ver cabeçalho desta migration).
  PERFORM set_config('app.trusted_terms_update', 'true', true);

  UPDATE public.profiles
    SET accepted_terms_at = now(),
        terms_version     = p_version
    WHERE id = v_user_id;

  PERFORM set_config('app.trusted_terms_update', 'false', true);

  PERFORM public.log_org_event(
    v_org_id, v_user_id, 'terms_accepted', p_version,
    jsonb_build_object('context', p_context)
  );
END;
$$;
