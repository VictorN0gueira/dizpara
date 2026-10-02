-- Migration 571: suporte do gateway da API pública (rate limit com contadores,
-- idempotência, escopo leads:capture).
--
-- 1) `api_check_rate_limits` -- UMA chamada por request faz o rate limit por
--    token E o teto agregado da org (fixed window de 60s, mesma tabela e mesma
--    semântica atômica de check_rate_limit, migration 116), e devolve o que o
--    gateway precisa pros headers X-RateLimit-* e Retry-After. O teto da org só
--    é consumido se o token passou -- um token abusivo estoura o PRÓPRIO limite
--    sem queimar o orçamento dos outros tokens da mesma org.
--
-- 2) Idempotência (`Idempotency-Key`): tabela + 3 RPCs. Só respostas 2xx ficam
--    guardadas (24h) -- um 402 "cota esgotada" ou um 5xx NÃO pode ser
--    "repetido" pra sempre com a mesma chave depois que o cliente fez upgrade ou
--    o erro passou. Chave em andamento há mais de 2 min é considerada abandonada
--    (handler que morreu) e pode ser retomada.
--
-- 3) Escopo novo `leads:capture` (busca de leads no Google Maps, que consome a
--    cota mensal de captura exatamente como a tela de Busca). Reescreve
--    `api_token_allowed_scopes` e `api_profile_can_scope` COLANDO o corpo vivo
--    da 565 inteiro (armadilha do CLAUDE.md: CREATE OR REPLACE perde lógica).
--    Na UI, qualquer membro pode buscar leads -- o escopo espelha isso (true).

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Rate limit
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_check_rate_limits(
  p_token_key text, p_token_max integer,
  p_org_key text, p_org_max integer,
  p_window_seconds integer DEFAULT 60
)
RETURNS TABLE (
  allowed boolean, limited_by text, limit_value integer,
  remaining integer, reset_in_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_count integer;
  v_start timestamptz;
  v_reset integer;
BEGIN
  IF p_token_max < 1 OR p_org_max < 1 OR p_window_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'parâmetros de rate limit inválidos';
  END IF;

  -- Contador do token (atômico: upsert com reset de janela).
  INSERT INTO public.rate_limit_counters (key, count, window_start)
  VALUES (p_token_key, 1, now())
  ON CONFLICT (key) DO UPDATE SET
    count = CASE WHEN public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
                 THEN 1 ELSE public.rate_limit_counters.count + 1 END,
    window_start = CASE WHEN public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
                        THEN now() ELSE public.rate_limit_counters.window_start END
  RETURNING public.rate_limit_counters.count, public.rate_limit_counters.window_start
  INTO v_count, v_start;

  v_reset := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_start + make_interval(secs => p_window_seconds) - now())))::integer);

  IF v_count > p_token_max THEN
    RETURN QUERY SELECT false, 'token'::text, p_token_max, 0, v_reset;
    RETURN;
  END IF;

  -- O token passou: agora o teto agregado da org.
  DECLARE
    v_org_count integer;
    v_org_start timestamptz;
    v_org_reset integer;
  BEGIN
    INSERT INTO public.rate_limit_counters (key, count, window_start)
    VALUES (p_org_key, 1, now())
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
                   THEN 1 ELSE public.rate_limit_counters.count + 1 END,
      window_start = CASE WHEN public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
                          THEN now() ELSE public.rate_limit_counters.window_start END
    RETURNING public.rate_limit_counters.count, public.rate_limit_counters.window_start
    INTO v_org_count, v_org_start;

    v_org_reset := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_org_start + make_interval(secs => p_window_seconds) - now())))::integer);

    IF v_org_count > p_org_max THEN
      RETURN QUERY SELECT false, 'org'::text, p_org_max, 0, v_org_reset;
      RETURN;
    END IF;
  END;

  RETURN QUERY SELECT true, NULL::text, p_token_max, GREATEST(p_token_max - v_count, 0), v_reset;
END;
$$;

REVOKE ALL ON FUNCTION public.api_check_rate_limits(text, integer, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_check_rate_limits(text, integer, text, integer, integer) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Idempotência
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.api_idempotency_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  idem_key        text NOT NULL CHECK (char_length(idem_key) BETWEEN 1 AND 255),
  method          text NOT NULL,
  path            text NOT NULL,
  request_hash    text NOT NULL,
  state           text NOT NULL DEFAULT 'in_progress' CHECK (state IN ('in_progress', 'completed')),
  response_status integer,
  response_body   jsonb CHECK (response_body IS NULL OR octet_length(response_body::text) <= 262144),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  UNIQUE (org_id, idem_key)
);

CREATE INDEX IF NOT EXISTS idx_api_idempotency_keys_expires
  ON public.api_idempotency_keys (expires_at);

ALTER TABLE public.api_idempotency_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_idempotency_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_idempotency_keys TO service_role;

COMMENT ON TABLE public.api_idempotency_keys IS
  'Chaves de idempotência da API pública (header Idempotency-Key). Escopo por org. Só respostas 2xx ficam guardadas (24h). Acesso somente service_role.';

-- Resultado: {state: new|replay|mismatch|in_progress, status?, body?}
CREATE OR REPLACE FUNCTION public.api_idempotency_begin(
  p_org_id uuid, p_key text, p_method text, p_path text, p_request_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id  uuid;
  v_row public.api_idempotency_keys%ROWTYPE;
BEGIN
  INSERT INTO public.api_idempotency_keys (org_id, idem_key, method, path, request_hash)
  VALUES (p_org_id, p_key, p_method, p_path, p_request_hash)
  ON CONFLICT (org_id, idem_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'new');
  END IF;

  SELECT * INTO v_row FROM public.api_idempotency_keys
   WHERE org_id = p_org_id AND idem_key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    -- apagada entre o INSERT e o SELECT (purge): tenta de novo como nova.
    RETURN public.api_idempotency_begin(p_org_id, p_key, p_method, p_path, p_request_hash);
  END IF;

  -- Expirada: reaproveita a linha como se fosse nova.
  IF v_row.expires_at < now() THEN
    UPDATE public.api_idempotency_keys
       SET method = p_method, path = p_path, request_hash = p_request_hash, state = 'in_progress',
           response_status = NULL, response_body = NULL, created_at = now(),
           expires_at = now() + interval '24 hours'
     WHERE id = v_row.id;
    RETURN jsonb_build_object('state', 'new');
  END IF;

  -- Mesma chave, requisição diferente: erro do cliente.
  IF v_row.method <> p_method OR v_row.path <> p_path OR v_row.request_hash <> p_request_hash THEN
    RETURN jsonb_build_object('state', 'mismatch');
  END IF;

  IF v_row.state = 'completed' THEN
    RETURN jsonb_build_object('state', 'replay', 'status', v_row.response_status, 'body', v_row.response_body);
  END IF;

  -- Em andamento: se está abandonada (handler morreu), retoma; senão avisa.
  IF v_row.created_at < now() - interval '2 minutes' THEN
    UPDATE public.api_idempotency_keys SET created_at = now() WHERE id = v_row.id;
    RETURN jsonb_build_object('state', 'new');
  END IF;

  RETURN jsonb_build_object('state', 'in_progress');
END;
$$;

CREATE OR REPLACE FUNCTION public.api_idempotency_complete(
  p_org_id uuid, p_key text, p_status integer, p_body jsonb
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.api_idempotency_keys
     SET state = 'completed', response_status = p_status, response_body = p_body
   WHERE org_id = p_org_id AND idem_key = p_key AND state = 'in_progress';
$$;

-- Resposta que não deve ser repetida (erro / não-2xx): libera a chave pra
-- o cliente poder retentar com a MESMA chave.
CREATE OR REPLACE FUNCTION public.api_idempotency_release(p_org_id uuid, p_key text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.api_idempotency_keys
   WHERE org_id = p_org_id AND idem_key = p_key AND state = 'in_progress';
$$;

REVOKE ALL ON FUNCTION public.api_idempotency_begin(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_idempotency_begin(uuid, text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.api_idempotency_complete(uuid, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_idempotency_complete(uuid, text, integer, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.api_idempotency_release(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_idempotency_release(uuid, text) TO service_role;

-- Purge horário (jobid, nunca o overload por texto -- CLAUDE.md, migrations 494/499).
DO $$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'api-idempotency-purge';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;
END $$;

SELECT cron.schedule(
  'api-idempotency-purge',
  '17 * * * *',
  'DELETE FROM public.api_idempotency_keys WHERE id IN (SELECT id FROM public.api_idempotency_keys WHERE expires_at < now() LIMIT 5000)'
);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Escopo leads:capture (corpo vivo da 565 + a linha nova)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_token_allowed_scopes()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'leads:read', 'leads:write', 'leads:delete', 'leads:capture',
    'campaigns:read', 'campaigns:send',
    'forms:read', 'forms:write', 'forms:submit',
    'pipeline:read', 'pipeline:write',
    'groups:read', 'groups:write',
    'smartlists:read',
    'tags:read', 'tags:write',
    'whatsapp:read',
    'templates:read',
    'org:read',
    'webhooks:manage'
  ]::text[];
$$;

CREATE OR REPLACE FUNCTION public.api_profile_can_scope(p_role text, p_permissions jsonb, p_scope text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_scope
    WHEN 'leads:read'        THEN true
    WHEN 'leads:write'       THEN true
    WHEN 'leads:delete'      THEN public.api_profile_has_permission(p_role, p_permissions, 'can_delete_leads')
    WHEN 'leads:capture'     THEN true
    WHEN 'campaigns:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:send'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'forms:read'        THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:write'       THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:submit'      THEN true
    WHEN 'pipeline:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'pipeline:write'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'groups:read'       THEN true
    WHEN 'groups:write'      THEN true
    WHEN 'smartlists:read'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')
    WHEN 'tags:read'         THEN true
    WHEN 'tags:write'        THEN p_role IN ('owner', 'admin')
    WHEN 'whatsapp:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')
    WHEN 'templates:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'org:read'          THEN true
    WHEN 'webhooks:manage'   THEN p_role IN ('owner', 'admin')
    ELSE false
  END;
$$;

-- CREATE OR REPLACE preserva o ACL (mesma assinatura): as duas continuam
-- service_role-only, como na 565. Reafirmado explicitamente pra não depender disso.
REVOKE ALL ON FUNCTION public.api_token_allowed_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_token_allowed_scopes() TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_can_scope(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_can_scope(text, jsonb, text) TO service_role;

NOTIFY pgrst, 'reload schema';
