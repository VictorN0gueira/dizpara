-- Migration 569: RPCs dos webhooks de saída da API pública.
--
-- Três camadas, todas SECURITY DEFINER com `SET search_path = public`:
--
--   1) NÚCLEO (`api_webhook_*`): recebe org e ator EXPLÍCITOS. Só service_role.
--      É o que o gateway `api-v1` chama (ele já validou token+escopo e conhece
--      org/usuário). Toda regra de negócio mora aqui, uma vez só.
--   2) WRAPPERS (`*_api_webhook_*`): para a UI. Descobrem org/ator por
--      auth.uid() (o cliente NUNCA passa org_id) e exigem owner/admin com
--      `can_manage_api_tokens`. Delegam ao núcleo.
--   3) FILA (`enqueue_webhook_event`, `claim_webhook_deliveries`,
--      `record_webhook_delivery_result`): só service_role. Usadas pelos
--      emissores de evento e pelo `api-webhook-dispatcher`.
--
-- SEGURANÇA: toda função nasce com EXECUTE aberto (ALTER DEFAULT PRIVILEGES do
-- schema public) -- cada uma tem REVOKE nomeando PUBLIC, anon, authenticated, e
-- o dry-run confirma com has_function_privilege. pgcrypto mora em `extensions`.

-- ─────────────────────────────────────────────────────────────────────────────
-- Contexto de quem gerencia webhooks pela UI: owner/admin + can_manage_api_tokens.
-- (escopo `webhooks:manage` é owner/admin -- ver api_profile_can_scope, 565.)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._api_webhook_ctx(OUT o_uid uuid, OUT o_org uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role  text;
  v_perms jsonb;
BEGIN
  o_uid := auth.uid();
  IF o_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO o_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = o_uid;
  IF o_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_can_scope(v_role, v_perms, 'webhooks:manage')
     OR NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar webhooks'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._api_webhook_ctx() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_webhook_ctx() TO service_role;

-- Teto de entregas abertas (pendentes + em andamento) por endpoint. Um
-- endpoint fora do ar por dias não pode crescer a fila sem limite.
CREATE OR REPLACE FUNCTION public._api_webhook_backlog_ok(p_endpoint_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) < 10000 FROM (
    SELECT 1 FROM public.api_webhook_deliveries
     WHERE endpoint_id = p_endpoint_id AND status IN ('pending', 'delivering')
     LIMIT 10000
  ) s;
$$;

REVOKE ALL ON FUNCTION public._api_webhook_backlog_ok(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_webhook_backlog_ok(uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- criar
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_create(
  p_org_id uuid, p_actor_id uuid, p_name text, p_url text, p_events text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name   text := btrim(coalesce(p_name, ''));
  v_url    text := btrim(coalesce(p_url, ''));
  v_events text[];
  v_ev     text;
  v_id     uuid := gen_random_uuid();
  v_secret text;
  v_vault  uuid;
BEGIN
  IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Nome do endpoint deve ter entre 1 e 100 caracteres';
  END IF;
  IF char_length(v_url) > 2048
     OR v_url !~* '^https://[^@/?#[:space:]]+([/?#][^[:space:]]*)?$' THEN
    RAISE EXCEPTION 'URL inválida: use https:// e não inclua usuário/senha na URL';
  END IF;

  SELECT array_agg(DISTINCT e ORDER BY e) INTO v_events
    FROM unnest(coalesce(p_events, ARRAY[]::text[])) AS e;
  IF v_events IS NULL OR cardinality(v_events) = 0 THEN
    RAISE EXCEPTION 'Selecione ao menos um evento';
  END IF;
  FOREACH v_ev IN ARRAY v_events LOOP
    IF NOT (v_ev = ANY (public.api_webhook_event_types())) THEN
      RAISE EXCEPTION 'Evento inválido: %', v_ev;
    END IF;
  END LOOP;

  v_secret := 'whsec_' || encode(extensions.gen_random_bytes(32), 'hex');
  -- Nome único por endpoint (vault.secrets tem índice único em name).
  v_vault := vault.create_secret(v_secret, 'api_webhook_' || v_id::text, 'DizPara API webhook signing secret');

  -- O trigger enforce_api_webhook_endpoints_limit (FOR UPDATE) roda aqui. Se
  -- bloquear, a transação toda reverte, inclusive o segredo do Vault acima.
  INSERT INTO public.api_webhook_endpoints (id, org_id, created_by, name, url, secret_vault_id, events)
  VALUES (v_id, p_org_id, p_actor_id, v_name, v_url, v_vault, v_events);

  PERFORM public.log_org_event(
    p_org_id, p_actor_id, 'api_webhook_registered', v_name,
    jsonb_build_object('endpoint_id', v_id, 'host', substring(v_url from '^https://([^/?#]+)'), 'events', v_events)
  );

  -- ÚNICA vez que o segredo é devolvido (além da rotação).
  RETURN jsonb_build_object(
    'id', v_id, 'name', v_name, 'url', v_url, 'events', to_jsonb(v_events),
    'status', 'active', 'secret', v_secret
  );
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_create(uuid, uuid, text, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_create(uuid, uuid, text, text, text[]) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- atualizar (nome, URL, eventos, pausar/reativar)
-- p_status só aceita 'active'/'paused': 'disabled' é exclusivo do sistema
-- (auto-desativação). Reativar zera o contador de falhas.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_update(
  p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid,
  p_name text DEFAULT NULL, p_url text DEFAULT NULL,
  p_events text[] DEFAULT NULL, p_status text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ep      record;
  v_name    text;
  v_url     text;
  v_events  text[];
  v_ev      text;
  v_changed text[] := ARRAY[]::text[];
BEGIN
  SELECT * INTO v_ep FROM public.api_webhook_endpoints
   WHERE id = p_endpoint_id AND org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint não encontrado';
  END IF;

  v_name := v_ep.name; v_url := v_ep.url; v_events := v_ep.events;

  IF p_name IS NOT NULL THEN
    v_name := btrim(p_name);
    IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'Nome do endpoint deve ter entre 1 e 100 caracteres';
    END IF;
    IF v_name IS DISTINCT FROM v_ep.name THEN v_changed := array_append(v_changed, 'name'); END IF;
  END IF;

  IF p_url IS NOT NULL THEN
    v_url := btrim(p_url);
    IF char_length(v_url) > 2048
       OR v_url !~* '^https://[^@/?#[:space:]]+([/?#][^[:space:]]*)?$' THEN
      RAISE EXCEPTION 'URL inválida: use https:// e não inclua usuário/senha na URL';
    END IF;
    IF v_url IS DISTINCT FROM v_ep.url THEN v_changed := array_append(v_changed, 'url'); END IF;
  END IF;

  IF p_events IS NOT NULL THEN
    SELECT array_agg(DISTINCT e ORDER BY e) INTO v_events FROM unnest(p_events) AS e;
    IF v_events IS NULL OR cardinality(v_events) = 0 THEN
      RAISE EXCEPTION 'Selecione ao menos um evento';
    END IF;
    FOREACH v_ev IN ARRAY v_events LOOP
      IF NOT (v_ev = ANY (public.api_webhook_event_types())) THEN
        RAISE EXCEPTION 'Evento inválido: %', v_ev;
      END IF;
    END LOOP;
    IF v_events IS DISTINCT FROM v_ep.events THEN v_changed := array_append(v_changed, 'events'); END IF;
  END IF;

  IF p_status IS NOT NULL AND p_status NOT IN ('active', 'paused') THEN
    RAISE EXCEPTION 'Status inválido: use active ou paused';
  END IF;

  UPDATE public.api_webhook_endpoints SET
    name = v_name,
    url = v_url,
    events = v_events,
    -- URL nova = endpoint "novo" pra fins de saúde: começa sem histórico de falha.
    consecutive_failures = CASE
      WHEN p_status = 'active' OR v_url IS DISTINCT FROM v_ep.url THEN 0
      ELSE consecutive_failures END,
    status = COALESCE(p_status, status),
    disabled_at = CASE WHEN p_status = 'active' THEN NULL ELSE disabled_at END,
    disabled_reason = CASE WHEN p_status = 'active' THEN NULL ELSE disabled_reason END
  WHERE id = p_endpoint_id;

  IF p_status IS NOT NULL AND p_status IS DISTINCT FROM v_ep.status THEN
    v_changed := array_append(v_changed, 'status:' || p_status);
  END IF;

  IF cardinality(v_changed) > 0 THEN
    PERFORM public.log_org_event(
      p_org_id, p_actor_id, 'api_webhook_updated', v_name,
      jsonb_build_object('endpoint_id', p_endpoint_id, 'changed', v_changed,
                         'host', substring(v_url from '^https://([^/?#]+)'))
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- rotacionar segredo / apagar
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_rotate_secret(
  p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ep     record;
  v_secret text;
BEGIN
  SELECT id, name, secret_vault_id INTO v_ep FROM public.api_webhook_endpoints
   WHERE id = p_endpoint_id AND org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint não encontrado';
  END IF;

  v_secret := 'whsec_' || encode(extensions.gen_random_bytes(32), 'hex');
  PERFORM vault.update_secret(v_ep.secret_vault_id, v_secret, NULL, NULL, NULL);

  PERFORM public.log_org_event(
    p_org_id, p_actor_id, 'api_webhook_secret_rotated', v_ep.name,
    jsonb_build_object('endpoint_id', p_endpoint_id)
  );

  RETURN jsonb_build_object('id', p_endpoint_id, 'secret', v_secret);
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_rotate_secret(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_rotate_secret(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_webhook_delete(
  p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
BEGIN
  -- O BEFORE DELETE trigger apaga o segredo do Vault; o CASCADE leva as entregas.
  DELETE FROM public.api_webhook_endpoints
   WHERE id = p_endpoint_id AND org_id = p_org_id
  RETURNING name INTO v_name;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint não encontrado';
  END IF;

  PERFORM public.log_org_event(
    p_org_id, p_actor_id, 'api_webhook_deleted', v_name,
    jsonb_build_object('endpoint_id', p_endpoint_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_delete(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_delete(uuid, uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- listar endpoints (NUNCA devolve o segredo)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_list(p_org_id uuid)
RETURNS TABLE (
  id uuid, name text, url text, events text[], status text,
  consecutive_failures integer, last_success_at timestamptz, last_failure_at timestamptz,
  disabled_at timestamptz, disabled_reason text, created_at timestamptz,
  created_by uuid, created_by_name text, open_deliveries bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT e.id, e.name, e.url, e.events, e.status, e.consecutive_failures,
         e.last_success_at, e.last_failure_at, e.disabled_at, e.disabled_reason,
         e.created_at, e.created_by, p.name,
         (SELECT count(*) FROM (
            SELECT 1 FROM public.api_webhook_deliveries d
             WHERE d.endpoint_id = e.id AND d.status IN ('pending', 'delivering')
             LIMIT 1000) s)
    FROM public.api_webhook_endpoints e
    LEFT JOIN public.profiles p ON p.id = e.created_by
   WHERE e.org_id = p_org_id
   ORDER BY e.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_list(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_list(uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- log de entregas (sem payload; o payload vem em api_webhook_get_delivery)
-- Paginação por cursor de created_at (p_before).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_list_deliveries(
  p_org_id uuid, p_endpoint_id uuid, p_limit integer DEFAULT 50, p_before timestamptz DEFAULT NULL
)
RETURNS TABLE (
  id uuid, endpoint_id uuid, event_type text, status text, attempts integer,
  max_attempts integer, next_retry_at timestamptz, last_attempt_at timestamptz,
  response_code integer, response_snippet text, last_error text,
  created_at timestamptz, delivered_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.api_webhook_endpoints e
                  WHERE e.id = p_endpoint_id AND e.org_id = p_org_id) THEN
    RAISE EXCEPTION 'Endpoint não encontrado';
  END IF;

  RETURN QUERY
  SELECT d.id, d.endpoint_id, d.event_type, d.status, d.attempts, d.max_attempts,
         d.next_retry_at, d.last_attempt_at, d.response_code, d.response_snippet,
         d.last_error, d.created_at, d.delivered_at
    FROM public.api_webhook_deliveries d
   WHERE d.endpoint_id = p_endpoint_id
     AND d.org_id = p_org_id
     AND (p_before IS NULL OR d.created_at < p_before)
   ORDER BY d.created_at DESC
   LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 200);
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_list_deliveries(uuid, uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_list_deliveries(uuid, uuid, integer, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.api_webhook_get_delivery(p_org_id uuid, p_delivery_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row jsonb;
BEGIN
  SELECT to_jsonb(d) INTO v_row FROM public.api_webhook_deliveries d
   WHERE d.id = p_delivery_id AND d.org_id = p_org_id;
  IF v_row IS NULL THEN
    RAISE EXCEPTION 'Entrega não encontrada';
  END IF;
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_get_delivery(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_get_delivery(uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- NÚCLEO -- ping (entrega de teste) e reenvio. Limitados por org (20/min) pra
-- ninguém usar o botão como metralhadora contra o endpoint de terceiros.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_ping(
  p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_id     uuid;
BEGIN
  SELECT status INTO v_status FROM public.api_webhook_endpoints
   WHERE id = p_endpoint_id AND org_id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint não encontrado';
  END IF;
  IF v_status <> 'active' THEN
    RAISE EXCEPTION 'Reative o endpoint antes de enviar um teste';
  END IF;
  IF NOT public.check_rate_limit('api_webhook_manual:' || p_org_id::text, 20, 60) THEN
    RAISE EXCEPTION 'Muitas tentativas. Aguarde um minuto.' USING ERRCODE = '54000';
  END IF;
  IF NOT public._api_webhook_backlog_ok(p_endpoint_id) THEN
    RAISE EXCEPTION 'Fila de entregas deste endpoint está cheia';
  END IF;

  INSERT INTO public.api_webhook_deliveries (org_id, endpoint_id, event_type, payload)
  VALUES (
    p_org_id, p_endpoint_id, 'webhook.ping',
    jsonb_build_object(
      'id', 'evt_' || replace(gen_random_uuid()::text, '-', ''),
      'api_version', 'v1',
      'event', 'webhook.ping',
      'created_at', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'organization_id', p_org_id,
      'data', jsonb_build_object('message', 'Evento de teste enviado pelo DizPara')
    )
  ) RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_ping(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_ping(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_webhook_redeliver(
  p_org_id uuid, p_actor_id uuid, p_delivery_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_d      record;
  v_status text;
  v_id     uuid;
BEGIN
  SELECT d.endpoint_id, d.event_type, d.payload, d.status INTO v_d
    FROM public.api_webhook_deliveries d
   WHERE d.id = p_delivery_id AND d.org_id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entrega não encontrada';
  END IF;
  -- Só reenvia o que já terminou (entregue ou esgotada). Uma entrega ainda em
  -- andamento já tem retry próprio -- reenviar duplicaria.
  IF v_d.status NOT IN ('delivered', 'exhausted') THEN
    RAISE EXCEPTION 'Esta entrega ainda está em andamento';
  END IF;

  SELECT status INTO v_status FROM public.api_webhook_endpoints WHERE id = v_d.endpoint_id;
  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Reative o endpoint antes de reenviar';
  END IF;
  IF NOT public.check_rate_limit('api_webhook_manual:' || p_org_id::text, 20, 60) THEN
    RAISE EXCEPTION 'Muitas tentativas. Aguarde um minuto.' USING ERRCODE = '54000';
  END IF;
  IF NOT public._api_webhook_backlog_ok(v_d.endpoint_id) THEN
    RAISE EXCEPTION 'Fila de entregas deste endpoint está cheia';
  END IF;

  -- Mesmo payload (mesmo id de evento -- o receptor pode deduplicar), nova
  -- linha de entrega (novo X-DizPara-Delivery, tentativas zeradas).
  INSERT INTO public.api_webhook_deliveries (org_id, endpoint_id, event_type, payload)
  VALUES (p_org_id, v_d.endpoint_id, v_d.event_type, v_d.payload)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.api_webhook_redeliver(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_redeliver(uuid, uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- WRAPPERS para a UI (authenticated). O cliente nunca informa org/ator.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_api_webhook_endpoint(p_name text, p_url text, p_events text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN public.api_webhook_create(v_ctx.o_org, v_ctx.o_uid, p_name, p_url, p_events);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_api_webhook_endpoint(
  p_endpoint_id uuid, p_name text DEFAULT NULL, p_url text DEFAULT NULL,
  p_events text[] DEFAULT NULL, p_status text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  PERFORM public.api_webhook_update(v_ctx.o_org, v_ctx.o_uid, p_endpoint_id, p_name, p_url, p_events, p_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.rotate_api_webhook_secret(p_endpoint_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN public.api_webhook_rotate_secret(v_ctx.o_org, v_ctx.o_uid, p_endpoint_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_api_webhook_endpoint(p_endpoint_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  PERFORM public.api_webhook_delete(v_ctx.o_org, v_ctx.o_uid, p_endpoint_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_api_webhook_endpoints()
RETURNS TABLE (
  id uuid, name text, url text, events text[], status text,
  consecutive_failures integer, last_success_at timestamptz, last_failure_at timestamptz,
  disabled_at timestamptz, disabled_reason text, created_at timestamptz,
  created_by uuid, created_by_name text, open_deliveries bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN QUERY SELECT * FROM public.api_webhook_list(v_ctx.o_org);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_api_webhook_deliveries(
  p_endpoint_id uuid, p_limit integer DEFAULT 50, p_before timestamptz DEFAULT NULL
)
RETURNS TABLE (
  id uuid, endpoint_id uuid, event_type text, status text, attempts integer,
  max_attempts integer, next_retry_at timestamptz, last_attempt_at timestamptz,
  response_code integer, response_snippet text, last_error text,
  created_at timestamptz, delivered_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN QUERY SELECT * FROM public.api_webhook_list_deliveries(v_ctx.o_org, p_endpoint_id, p_limit, p_before);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_api_webhook_delivery(p_delivery_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN public.api_webhook_get_delivery(v_ctx.o_org, p_delivery_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.ping_api_webhook_endpoint(p_endpoint_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN public.api_webhook_ping(v_ctx.o_org, v_ctx.o_uid, p_endpoint_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.redeliver_api_webhook(p_delivery_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN public.api_webhook_redeliver(v_ctx.o_org, v_ctx.o_uid, p_delivery_id);
END;
$$;

REVOKE ALL ON FUNCTION public.create_api_webhook_endpoint(text, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_api_webhook_endpoint(text, text, text[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_api_webhook_endpoint(uuid, text, text, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_api_webhook_endpoint(uuid, text, text, text[], text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.rotate_api_webhook_secret(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_api_webhook_secret(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.delete_api_webhook_endpoint(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_api_webhook_endpoint(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_api_webhook_endpoints() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_api_webhook_endpoints() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_api_webhook_deliveries(uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_api_webhook_deliveries(uuid, integer, timestamptz) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_api_webhook_delivery(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_api_webhook_delivery(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ping_api_webhook_endpoint(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ping_api_webhook_endpoint(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.redeliver_api_webhook(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeliver_api_webhook(uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- FILA -- enqueue_webhook_event (service_role)
-- Chamada pelos emissores (trigger-processor, flow-processor, webhooks de
-- entrada...). NUNCA lança: um webhook que falha não pode derrubar o fluxo de
-- negócio que o originou. Evento desconhecido, payload gigante ou backlog cheio
-- viram WARNING + 0 entregas.
-- Um evento = UM id (evt_...), uma entrega por endpoint ativo inscrito.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enqueue_webhook_event(p_org_id uuid, p_event_type text, p_data jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_envelope jsonb;
  v_ep       record;
  v_count    integer := 0;
BEGIN
  IF p_org_id IS NULL OR p_event_type IS NULL
     OR NOT (p_event_type = ANY (public.api_webhook_event_types())) THEN
    RAISE WARNING '[enqueue_webhook_event] evento/org inválido: org=% event=%', p_org_id, p_event_type;
    RETURN 0;
  END IF;

  -- Caminho rápido: a esmagadora maioria das orgs não tem webhook nenhum.
  IF NOT EXISTS (
    SELECT 1 FROM public.api_webhook_endpoints
     WHERE org_id = p_org_id AND status = 'active' AND p_event_type = ANY (events)
  ) THEN
    RETURN 0;
  END IF;

  v_envelope := jsonb_build_object(
    'id', 'evt_' || replace(gen_random_uuid()::text, '-', ''),
    'api_version', 'v1',
    'event', p_event_type,
    'created_at', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'organization_id', p_org_id,
    'data', coalesce(p_data, '{}'::jsonb)
  );

  FOR v_ep IN
    SELECT id FROM public.api_webhook_endpoints
     WHERE org_id = p_org_id AND status = 'active' AND p_event_type = ANY (events)
  LOOP
    BEGIN
      IF NOT public._api_webhook_backlog_ok(v_ep.id) THEN
        RAISE WARNING '[enqueue_webhook_event] backlog cheio, evento descartado: endpoint=%', v_ep.id;
        CONTINUE;
      END IF;
      INSERT INTO public.api_webhook_deliveries (org_id, endpoint_id, event_type, payload)
      VALUES (p_org_id, v_ep.id, p_event_type, v_envelope);
      v_count := v_count + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[enqueue_webhook_event] falhou (endpoint=%): %', v_ep.id, SQLERRM;
    END;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- FILA -- claim_webhook_deliveries (service_role)
-- Reclama até p_limit entregas vencidas de endpoints ATIVOS. SKIP LOCKED: dois
-- workers simultâneos nunca pegam a mesma linha. `attempts` sobe NO CLAIM (um
-- worker que morre no meio já conta a tentativa). Entregas presas em
-- 'delivering' há mais de 5 min (worker morto) voltam pra fila -- ou esgotam,
-- se já gastaram todas as tentativas. Devolve o segredo HMAC decifrado do
-- Vault: por isso esta função é service_role ONLY.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_webhook_deliveries(p_limit integer DEFAULT 25)
RETURNS TABLE (
  delivery_id uuid, endpoint_id uuid, org_id uuid, event_type text,
  payload jsonb, attempts integer, url text, secret text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.api_webhook_deliveries d
     SET status = CASE WHEN d.attempts >= d.max_attempts THEN 'exhausted' ELSE 'pending' END,
         next_retry_at = now(),
         claimed_at = NULL,
         last_error = coalesce(d.last_error, 'worker interrompido durante a entrega')
   WHERE d.status = 'delivering' AND d.claimed_at < now() - interval '5 minutes';

  RETURN QUERY
  WITH claimed AS (
    UPDATE public.api_webhook_deliveries d
       SET status = 'delivering',
           claimed_at = now(),
           attempts = d.attempts + 1,
           last_attempt_at = now()
     WHERE d.id IN (
       SELECT d2.id
         FROM public.api_webhook_deliveries d2
         JOIN public.api_webhook_endpoints e ON e.id = d2.endpoint_id
        WHERE d2.status = 'pending'
          AND d2.next_retry_at <= now()
          AND e.status = 'active'
        ORDER BY d2.next_retry_at
        LIMIT LEAST(GREATEST(coalesce(p_limit, 25), 1), 100)
        FOR UPDATE OF d2 SKIP LOCKED
     )
    RETURNING d.id, d.endpoint_id, d.org_id, d.event_type, d.payload, d.attempts
  )
  SELECT c.id, c.endpoint_id, c.org_id, c.event_type, c.payload, c.attempts, e.url, ds.decrypted_secret
    FROM claimed c
    JOIN public.api_webhook_endpoints e ON e.id = c.endpoint_id
    LEFT JOIN vault.decrypted_secrets ds ON ds.id = e.secret_vault_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_webhook_deliveries(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_deliveries(integer) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- FILA -- record_webhook_delivery_result (service_role)
-- Backoff: 30s × 4^(tentativa-1), teto de 6h (30s, 2min, 8min, 32min, 2h08, 6h).
-- p_permanent: falha que não adianta repetir (URL bloqueada pelo guard de SSRF,
-- segredo ausente) -- esgota na hora.
-- Auto-desativação do endpoint: ≥30 tentativas falhas consecutivas E sem
-- nenhum sucesso na última hora. O 2º critério evita desativar um cliente que
-- só teve uma indisponibilidade curta com tráfego alto (30 falhas em 10 min).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_webhook_delivery_result(
  p_delivery_id uuid,
  p_success boolean,
  p_response_code integer DEFAULT NULL,
  p_response_snippet text DEFAULT NULL,
  p_error text DEFAULT NULL,
  p_permanent boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_d        record;
  v_ep       record;
  v_exhaust  boolean;
  v_failures integer;
  v_disable  boolean;
BEGIN
  SELECT * INTO v_d FROM public.api_webhook_deliveries WHERE id = p_delivery_id FOR UPDATE;
  -- Resultado duplicado/atrasado (reclaim já tratou): ignora.
  IF NOT FOUND OR v_d.status <> 'delivering' THEN
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.api_webhook_deliveries
       SET status = 'delivered', delivered_at = now(), claimed_at = NULL,
           response_code = p_response_code,
           response_snippet = left(p_response_snippet, 1000),
           last_error = NULL
     WHERE id = p_delivery_id;

    UPDATE public.api_webhook_endpoints
       SET consecutive_failures = 0, last_success_at = now()
     WHERE id = v_d.endpoint_id;
    RETURN;
  END IF;

  v_exhaust := p_permanent OR v_d.attempts >= v_d.max_attempts;

  UPDATE public.api_webhook_deliveries
     SET status = CASE WHEN v_exhaust THEN 'exhausted' ELSE 'pending' END,
         claimed_at = NULL,
         next_retry_at = now() + make_interval(
           secs => least(30 * power(4, greatest(v_d.attempts - 1, 0)), 21600)::double precision),
         response_code = p_response_code,
         response_snippet = left(p_response_snippet, 1000),
         last_error = left(p_error, 1000)
   WHERE id = p_delivery_id;

  SELECT id, org_id, name, status, last_success_at INTO v_ep
    FROM public.api_webhook_endpoints WHERE id = v_d.endpoint_id FOR UPDATE;
  -- Endpoint pausado/desativado/apagado no meio do voo: só registra a entrega.
  IF NOT FOUND OR v_ep.status <> 'active' THEN
    RETURN;
  END IF;

  UPDATE public.api_webhook_endpoints
     SET consecutive_failures = consecutive_failures + 1, last_failure_at = now()
   WHERE id = v_ep.id
  RETURNING consecutive_failures INTO v_failures;

  v_disable := v_failures >= 30
    AND (v_ep.last_success_at IS NULL OR v_ep.last_success_at < now() - interval '1 hour');
  IF v_disable THEN
    UPDATE public.api_webhook_endpoints
       SET status = 'disabled', disabled_at = now(),
           disabled_reason = 'Desativado automaticamente após ' || v_failures || ' falhas consecutivas de entrega'
     WHERE id = v_ep.id;

    PERFORM public.log_org_event(
      v_ep.org_id, NULL, 'api_webhook_auto_disabled', v_ep.name,
      jsonb_build_object('endpoint_id', v_ep.id, 'consecutive_failures', v_failures)
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_webhook_delivery_result(uuid, boolean, integer, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_delivery_result(uuid, boolean, integer, text, text, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
