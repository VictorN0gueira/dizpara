-- Migration 567: RPCs de token da API pública (criar, revogar, listar,
-- validar) + limites de rate limit por plano.
--
-- Fluxo de segurança:
--   create_api_token  -> authenticated. Gera o token, grava só prefix+hash,
--                        devolve o token em claro UMA vez. Escopos validados
--                        contra o universo E contra o que o dono pode hoje.
--   revoke_api_token  -> authenticated. Soft-revoke auditado (a linha fica,
--                        o token para de valer na hora). Sempre permitido ao
--                        dono do token, mesmo que ele tenha perdido a
--                        permissão de gerenciar tokens (revogar é segurança).
--   list_api_tokens   -> authenticated. Nunca devolve token_hash.
--   validate_api_token-> SERVICE_ROLE ONLY. Caminho quente do gateway. Reavalia
--                        o dono A CADA request (mesma org, ainda tem a
--                        permissão, escopo ∩ permissões atuais).
--
-- Todas as funções nascem com EXECUTE aberto (ALTER DEFAULT PRIVILEGES do
-- schema public) -- cada uma tem REVOKE nomeando PUBLIC, anon, authenticated.
-- pgcrypto mora no schema `extensions`; funções com search_path=public não o
-- enxergam, então extensions.gen_random_bytes é qualificado.

-- ─────────────────────────────────────────────────────────────────────────────
-- Rate limit por minuto, por plano e classe de rota. Plano desconhecido cai no
-- MENOR patamar (fail-safe, nunca generoso). Fonte única -- o gateway lê daqui.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_rate_limit_per_minute(p_plan text, p_route_class text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_route_class
    WHEN 'read' THEN CASE p_plan
      WHEN 'basico' THEN 30 WHEN 'inicial' THEN 60 WHEN 'pro' THEN 300 WHEN 'business' THEN 1000 ELSE 30 END
    WHEN 'write' THEN CASE p_plan
      WHEN 'basico' THEN 15 WHEN 'inicial' THEN 30 WHEN 'pro' THEN 120 WHEN 'business' THEN 400 ELSE 15 END
    WHEN 'send' THEN CASE p_plan
      WHEN 'basico' THEN 5 WHEN 'inicial' THEN 10 WHEN 'pro' THEN 30 WHEN 'business' THEN 100 ELSE 5 END
    WHEN 'org' THEN CASE p_plan
      WHEN 'basico' THEN 60 WHEN 'inicial' THEN 120 WHEN 'pro' THEN 600 WHEN 'business' THEN 2000 ELSE 60 END
    ELSE 15
  END;
$$;

REVOKE ALL ON FUNCTION public.api_rate_limit_per_minute(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_rate_limit_per_minute(text, text) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- create_api_token
-- p_expires_in_days: 7 / 30 / 365 ou NULL (sem expiração). Calculado no
-- servidor (relógio do cliente não participa).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_api_token(
  p_name text,
  p_scopes text[],
  p_expires_in_days integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_org      uuid;
  v_role     text;
  v_perms    jsonb;
  v_name     text;
  v_scopes   text[];
  v_scope    text;
  v_expires  timestamptz;
  v_token    text;
  v_prefix   text;
  v_hash     text;
  v_id       uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar tokens de API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Nome do token deve ter entre 1 e 100 caracteres';
  END IF;

  SELECT array_agg(DISTINCT s ORDER BY s) INTO v_scopes
    FROM unnest(coalesce(p_scopes, ARRAY[]::text[])) AS s;
  IF v_scopes IS NULL OR cardinality(v_scopes) = 0 THEN
    RAISE EXCEPTION 'Selecione ao menos um escopo';
  END IF;

  FOREACH v_scope IN ARRAY v_scopes LOOP
    IF NOT (v_scope = ANY (public.api_token_allowed_scopes())) THEN
      RAISE EXCEPTION 'Escopo inválido: %', v_scope;
    END IF;
    -- Nunca concede mais do que o próprio dono pode hoje.
    IF NOT public.api_profile_can_scope(v_role, v_perms, v_scope) THEN
      RAISE EXCEPTION 'Você não tem permissão para conceder o escopo %', v_scope
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  IF p_expires_in_days IS NOT NULL THEN
    IF p_expires_in_days < 1 OR p_expires_in_days > 3650 THEN
      RAISE EXCEPTION 'Expiração deve ser entre 1 e 3650 dias (ou sem expiração)';
    END IF;
    v_expires := now() + make_interval(days => p_expires_in_days);
  END IF;

  -- 256 bits de entropia. Prefixo legível 'dzp_live_' + 8 hex iniciais do
  -- segredo ficam visíveis na lista (pra reconhecer o token); o resto nunca.
  v_token  := 'dzp_live_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_prefix := left(v_token, 17);
  v_hash   := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  -- O trigger enforce_api_tokens_limit (FOR UPDATE) roda aqui e bloqueia
  -- acima do limite do plano, inclusive sob concorrência.
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, expires_at)
  VALUES (v_org, v_uid, v_name, v_prefix, v_hash, v_scopes, v_expires)
  RETURNING id INTO v_id;

  PERFORM public.log_org_event(
    v_org, v_uid, 'api_token_created', v_name,
    jsonb_build_object('token_id', v_id, 'token_prefix', v_prefix, 'scopes', v_scopes, 'expires_at', v_expires)
  );

  -- ÚNICO lugar onde o token em claro existe. Nunca é recuperável depois.
  RETURN jsonb_build_object(
    'id', v_id,
    'token', v_token,
    'token_prefix', v_prefix,
    'name', v_name,
    'scopes', to_jsonb(v_scopes),
    'expires_at', v_expires,
    'organization_id', v_org
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_api_token(text, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_api_token(text, text[], integer) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- revoke_api_token -- soft-revoke auditado, idempotente.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.revoke_api_token(p_token_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_org  uuid;
  v_role text;
  v_tok  record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role INTO v_org, v_role FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  -- Dono do token OU owner/admin da org. Mesma mensagem para "não existe" e
  -- "não é seu" (não revela a existência de tokens de outros).
  SELECT t.id, t.name, t.token_prefix, t.created_by, t.revoked_at INTO v_tok
    FROM public.api_tokens t
   WHERE t.id = p_token_id
     AND t.org_id = v_org
     AND (v_role IN ('owner', 'admin') OR t.created_by = v_uid)
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Token não encontrado';
  END IF;

  IF v_tok.revoked_at IS NOT NULL THEN
    RETURN; -- já revogado: no-op (duplo clique)
  END IF;

  UPDATE public.api_tokens
     SET revoked_at = now(), revoked_by = v_uid
   WHERE id = p_token_id;

  PERFORM public.log_org_event(
    v_org, v_uid, 'api_token_revoked', v_tok.name,
    jsonb_build_object('token_id', p_token_id, 'token_prefix', v_tok.token_prefix, 'created_by', v_tok.created_by)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_api_token(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_api_token(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- list_api_tokens -- NUNCA devolve token_hash. owner/admin veem todos da org;
-- member vê só os seus.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_api_tokens(p_include_revoked boolean DEFAULT false)
RETURNS TABLE (
  id uuid,
  name text,
  token_prefix text,
  scopes text[],
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz,
  created_by uuid,
  created_by_name text,
  revoked_at timestamptz,
  revoked_by uuid,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar tokens de API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT t.id, t.name, t.token_prefix, t.scopes, t.expires_at, t.last_used_at,
         t.created_at, t.created_by, p.name, t.revoked_at, t.revoked_by,
         CASE
           WHEN t.revoked_at IS NOT NULL THEN 'revoked'
           WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired'
           ELSE 'active'
         END
    FROM public.api_tokens t
    LEFT JOIN public.profiles p ON p.id = t.created_by
   WHERE t.org_id = v_org
     AND (v_role IN ('owner', 'admin') OR t.created_by = v_uid)
     AND (p_include_revoked OR t.revoked_at IS NULL)
   ORDER BY t.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_api_tokens(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_api_tokens(boolean) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- list_grantable_api_scopes -- escopos que o chamador PODE conceder hoje.
-- A UI renderiza o catálogo filtrado por isto (autoridade no banco, sem
-- espelho de regra de permissão no frontend).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_grantable_api_scopes()
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_role  text;
  v_perms jsonb;
  v_out   text[];
BEGIN
  IF v_uid IS NULL THEN
    RETURN ARRAY[]::text[];
  END IF;

  SELECT pr.role, pr.permissions INTO v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_role IS NULL
     OR NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RETURN ARRAY[]::text[];
  END IF;

  SELECT coalesce(array_agg(s ORDER BY s), ARRAY[]::text[]) INTO v_out
    FROM unnest(public.api_token_allowed_scopes()) AS s
   WHERE public.api_profile_can_scope(v_role, v_perms, s);

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.list_grantable_api_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_grantable_api_scopes() TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- validate_api_token -- SERVICE_ROLE ONLY. Caminho quente (1x por request).
-- Resposta genérica {valid:false} em qualquer falha (não distingue "não
-- existe" de "revogado" de "expirado" -- não vira oráculo de enumeração).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.validate_api_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash   text;
  v_row    record;
  v_scopes text[];
BEGIN
  -- Formato barato primeiro: evita hashear lixo gigante.
  IF p_token IS NULL OR length(p_token) < 20 OR length(p_token) > 200
     OR left(p_token, 9) <> 'dzp_live_' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  SELECT t.id, t.org_id, t.created_by, t.scopes, t.last_used_at,
         o.plan, pr.role, pr.permissions, pr.org_id AS profile_org_id
    INTO v_row
    FROM public.api_tokens t
    JOIN public.organizations o ON o.id = t.org_id
    JOIN public.profiles pr ON pr.id = t.created_by
   WHERE t.token_hash = v_hash
     AND t.revoked_at IS NULL
     AND (t.expires_at IS NULL OR t.expires_at > now());

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- O dono mudou de organização (transferência de membro): o token não vale
  -- mais pra org antiga.
  IF v_row.profile_org_id IS DISTINCT FROM v_row.org_id THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- O dono perdeu a permissão de gerenciar tokens: o token para junto.
  IF NOT public.api_profile_has_permission(v_row.role, v_row.permissions, 'can_manage_api_tokens') THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- Escopo efetivo = escopos do token ∩ o que o dono pode HOJE.
  SELECT coalesce(array_agg(s ORDER BY s), ARRAY[]::text[]) INTO v_scopes
    FROM unnest(v_row.scopes) AS s
   WHERE public.api_profile_can_scope(v_row.role, v_row.permissions, s);

  IF cardinality(v_scopes) = 0 THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- last_used_at com throttle de 5 min: evita hot-row/bloat sob alto volume.
  IF v_row.last_used_at IS NULL OR v_row.last_used_at < now() - interval '5 minutes' THEN
    UPDATE public.api_tokens SET last_used_at = now() WHERE id = v_row.id;
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'token_id', v_row.id,
    'org_id', v_row.org_id,
    'user_id', v_row.created_by,
    'scopes', to_jsonb(v_scopes),
    'plan', v_row.plan
  );
END;
$$;

REVOKE ALL ON FUNCTION public.validate_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_token(text) TO service_role;

NOTIFY pgrst, 'reload schema';
