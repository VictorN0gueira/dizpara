-- ═══════════════════════════════════════════════════════════════════════════
-- 583: auditoria "via API" dos webhooks, Retry-After do limite manual e aviso de assinatura inativa
-- ═══════════════════════════════════════════════════════════════════════════
-- Achados do QA ao vivo da API pública (2026-10-03), confirmados por revisão independente:
--
--  A. AUDITORIA sem via/token_id/request_id (MEDIUM): as 4 ações de gestão de endpoint (criar, alterar,
--     girar segredo, apagar) gravam o log DENTRO das RPCs (a tela usa as mesmas funções pelos wrappers),
--     sem o contexto do token: 0 de 91 eventos tinham via='api', então a tela de Atividades não mostrava
--     "via API" e o admin não descobria qual token agiu. As 4 RPCs ganham p_token_id e p_request_id
--     (DEFAULT NULL: os wrappers da tela chamam por posição e seguem sem `via`).
--     ATENÇÃO (CLAUDE.md): assinatura nova é SOBRECARGA nova e nasce com EXECUTE aberto para
--     anon/authenticated e o PostgREST passa a responder PGRST203 com as duas. Por isso o DROP
--     explícito da assinatura antiga e o REVOKE explícito (PUBLIC, anon, authenticated) na nova.
--
--  B. Retry-After (LOW): o 429 do limite manual de ping/redeliver (20/min por org) saía sem
--     Retry-After. As RPCs mandam o tempo restante da janela no HINT 'retry_after_seconds:N'.
--
--  C. Assinatura inativa (LOW): enqueue_webhook_event devolve 0 quando check_subscription_active <> 'ok',
--     mas a listagem mostrava o endpoint "ativo" sem motivo. api_webhook_list passa a devolver
--     delivery_blocked_reason = 'subscription_inactive' (a 1ª regra, como no enqueue).
--
--  D. LGPD no reenvio (LOW, mas dado pessoal): apagar um lead (ou anonimizá-lo) não limpa as entregas de
--     webhook que o citam, e POST /webhooks/deliveries/:id/redeliver reenviava o payload com nome, e-mail e
--     telefone de quem já tinha sido excluído. api_webhook_redeliver passa a recusar o reenvio quando o lead do
--     evento não existe mais (ou foi anonimizado). A leitura do histórico é tratada no handler da API; o
--     expurgo por idade (7/30 dias) segue como está.
--
-- Corpos colados INTEIROS das definições VIVAS (pg_get_functiondef em 2026-10-03); só os acréscimos
-- "NOVO (583)" são novos. Aplicar ANTES de subir o api-v1 novo (o handler antigo segue valendo pelos defaults).


-- ── helper ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._api_audit_meta(p_token_id uuid, p_request_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  -- Mesmas chaves que o gateway grava em toda auditoria da API (effects.ts flushAudit). Sem token (a
  -- tela chama as mesmas RPCs pelos wrappers) não acrescenta nada: o evento continua sem `via`.
  SELECT CASE WHEN p_token_id IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('via', 'api', 'token_id', p_token_id, 'request_id', p_request_id) END
$function$;

REVOKE ALL ON FUNCTION public._api_audit_meta(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_audit_meta(uuid, text) TO service_role;

-- ── A. gestão de endpoint com contexto do token (DROP da assinatura antiga + REVOKE explícito) ──
DROP FUNCTION IF EXISTS public.api_webhook_create(uuid, uuid, text, text, text[]);
CREATE OR REPLACE FUNCTION public.api_webhook_create(p_org_id uuid, p_actor_id uuid, p_name text, p_url text, p_events text[], p_token_id uuid DEFAULT NULL::uuid, p_request_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
     || public._api_audit_meta(p_token_id, p_request_id)  -- NOVO (583)
  );

  -- ÚNICA vez que o segredo é devolvido (além da rotação).
  RETURN jsonb_build_object(
    'id', v_id, 'name', v_name, 'url', v_url, 'events', to_jsonb(v_events),
    'status', 'active', 'secret', v_secret
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.api_webhook_create(uuid, uuid, text, text, text[], uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_create(uuid, uuid, text, text, text[], uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text);
CREATE OR REPLACE FUNCTION public.api_webhook_update(p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid, p_name text DEFAULT NULL::text, p_url text DEFAULT NULL::text, p_events text[] DEFAULT NULL::text[], p_status text DEFAULT NULL::text, p_token_id uuid DEFAULT NULL::uuid, p_request_id text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    -- NOVO (580): quem muda PRA ONDE (url) ou O QUE (events) o endpoint recebe passa a ser o
    -- criador -- é a permissão dele que vale na entrega (enqueue/claim/trigger). Sem isso um
    -- admin sem exportação redirecionava o endpoint de quem exporta.
    created_by = CASE
      WHEN 'url' = ANY (v_changed) OR 'events' = ANY (v_changed) THEN p_actor_id
      ELSE created_by END,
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
       || public._api_audit_meta(p_token_id, p_request_id)  -- NOVO (583)
    );
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text, uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public.api_webhook_rotate_secret(uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.api_webhook_rotate_secret(p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid, p_token_id uuid DEFAULT NULL::uuid, p_request_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    jsonb_build_object('endpoint_id', p_endpoint_id) || public._api_audit_meta(p_token_id, p_request_id)  -- NOVO (583)
  );

  RETURN jsonb_build_object('id', p_endpoint_id, 'secret', v_secret);
END;
$function$;
REVOKE ALL ON FUNCTION public.api_webhook_rotate_secret(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_rotate_secret(uuid, uuid, uuid, uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public.api_webhook_delete(uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.api_webhook_delete(p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid, p_token_id uuid DEFAULT NULL::uuid, p_request_id text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    jsonb_build_object('endpoint_id', p_endpoint_id) || public._api_audit_meta(p_token_id, p_request_id)  -- NOVO (583)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.api_webhook_delete(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_delete(uuid, uuid, uuid, uuid, text) TO service_role;

-- ── B. Retry-After (mesma assinatura: CREATE OR REPLACE preserva a ACL) ─────────────
CREATE OR REPLACE FUNCTION public.api_webhook_ping(p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status text;
  v_id     uuid;
  v_retry  int;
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
    -- NOVO (583): quanto falta da janela de 60 s, para o 429 da API sair com Retry-After (o RAISE
    -- reverte o incremento do contador, então a janela lida aqui é a real).
    SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (c.window_start + interval '60 seconds' - now())))::int) INTO v_retry
      FROM public.rate_limit_counters c WHERE c.key = 'api_webhook_manual:' || p_org_id::text;
    RAISE EXCEPTION 'Muitas tentativas. Aguarde um minuto.'
      USING ERRCODE = '54000', HINT = 'retry_after_seconds:' || LEAST(60, COALESCE(v_retry, 60));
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
$function$;

CREATE OR REPLACE FUNCTION public.api_webhook_redeliver(p_org_id uuid, p_actor_id uuid, p_delivery_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_d       record;
  v_status  text;
  v_creator uuid;
  v_id      uuid;
  v_retry   int;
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

  -- NOVO (583): um evento que cita um lead JÁ EXCLUÍDO (ou anonimizado por LGPD) não pode ser reenviado:
  -- reenviar reexporta dados pessoais depois do pedido de exclusão (a entrega continua no histórico por
  -- 7/30 dias). A busca é por chave primária (o id vem do payload montado por api_lead_payload).
  IF (v_d.payload #>> '{data,lead,id}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND NOT EXISTS (
       SELECT 1 FROM public.leads l
        WHERE l.id = (v_d.payload #>> '{data,lead,id}')::uuid AND l.org_id = p_org_id AND l.lgpd_erased_at IS NULL) THEN
    RAISE EXCEPTION 'O lead deste evento foi excluído: o evento não pode ser reenviado';
  END IF;

  SELECT status, created_by INTO v_status, v_creator FROM public.api_webhook_endpoints WHERE id = v_d.endpoint_id;
  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Reative o endpoint antes de reenviar';
  END IF;

  -- NOVO (580): o INSERT abaixo não passa pelo enqueue_webhook_event, então a regra de
  -- exportação é conferida aqui: o ator (reenviar é reexportar dados) e o criador do
  -- endpoint (a permissão que vale na entrega). campaign.completed e o ping só levam contagens.
  IF v_d.event_type NOT IN ('campaign.completed', 'webhook.ping')
     AND (NOT public._api_can_export_leads(p_org_id, p_actor_id)
          OR NOT public._api_can_export_leads(p_org_id, v_creator)) THEN
    RAISE EXCEPTION 'Você não tem permissão para reenviar eventos com dados de leads: isso exige a permissão de exportar leads (a sua e a de quem criou o endpoint).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT public.check_rate_limit('api_webhook_manual:' || p_org_id::text, 20, 60) THEN
    -- NOVO (583): quanto falta da janela de 60 s, para o 429 da API sair com Retry-After (o RAISE
    -- reverte o incremento do contador, então a janela lida aqui é a real).
    SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (c.window_start + interval '60 seconds' - now())))::int) INTO v_retry
      FROM public.rate_limit_counters c WHERE c.key = 'api_webhook_manual:' || p_org_id::text;
    RAISE EXCEPTION 'Muitas tentativas. Aguarde um minuto.'
      USING ERRCODE = '54000', HINT = 'retry_after_seconds:' || LEAST(60, COALESCE(v_retry, 60));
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
$function$;

-- ── C. assinatura inativa (mesma assinatura e mesmas colunas) ────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_list(p_org_id uuid)
 RETURNS TABLE(id uuid, name text, url text, events text[], status text, consecutive_failures integer, last_success_at timestamp with time zone, last_failure_at timestamp with time zone, disabled_at timestamp with time zone, disabled_reason text, created_at timestamp with time zone, created_by uuid, created_by_name text, open_deliveries bigint, delivery_blocked_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_limit integer := coalesce(public.get_org_resource_limit(p_org_id, 'api_webhook_endpoints'), 2147483647);
  -- NOVO (583): a mesma checagem de assinatura do enqueue_webhook_event (org inativa não recebe evento).
  v_sub   text := coalesce(public.check_subscription_active(p_org_id), 'no_subscription');
BEGIN
  RETURN QUERY
  SELECT e.id, e.name, e.url, e.events, e.status, e.consecutive_failures,
         e.last_success_at, e.last_failure_at, e.disabled_at, e.disabled_reason,
         e.created_at, e.created_by, p.name,
         (SELECT count(*) FROM (
            SELECT 1 FROM public.api_webhook_deliveries d
             WHERE d.endpoint_id = e.id AND d.status IN ('pending', 'delivering')
             LIMIT 1000) s),
         -- NOVO (581): mesmas regras do enqueue_webhook_event (um endpoint "ativo" que não recebe nada
         -- precisa dizer o motivo): acima do limite do plano, criador fora da org ou sem a permissão
         -- de exportar leads (eventos com dados de pessoas).
         CASE
           WHEN e.status <> 'active' THEN NULL
           WHEN v_sub <> 'ok' THEN 'subscription_inactive'  -- NOVO (583): é a 1ª regra do enqueue_webhook_event
           WHEN e.rn > v_limit THEN 'plan_limit'
           WHEN p.id IS NULL OR p.org_id IS DISTINCT FROM e.org_id THEN 'creator_missing'
           WHEN EXISTS (SELECT 1 FROM unnest(e.events) AS ev WHERE ev <> 'campaign.completed')
                AND NOT public._api_can_export_leads(e.org_id, e.created_by) THEN 'export_permission'
           ELSE NULL
         END
    FROM (
      SELECT e0.*, row_number() OVER (ORDER BY e0.created_at, e0.id) AS rn
        FROM public.api_webhook_endpoints e0
       WHERE e0.org_id = p_org_id
    ) e
    LEFT JOIN public.profiles p ON p.id = e.created_by
   ORDER BY e.created_at DESC;
END;
$function$;

NOTIFY pgrst, 'reload schema';
