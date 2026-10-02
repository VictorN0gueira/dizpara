-- ════════════════════════════════════════════════════════════════════════════
-- 577: endurecimento da API pública após a revisão adversarial (2026-10-02)
-- ════════════════════════════════════════════════════════════════════════════
-- Achados fechados aqui (todos confirmados lendo as definições VIVAS no banco;
-- cada função reescrita abaixo foi colada INTEIRA da versão viva + só o acréscimo
-- -- armadilha CREATE OR REPLACE do CLAUDE.md):
--
--  M2  O dispatcher de webhooks era uma fila FIFO global sem justiça: uma org
--      (ou um visitante anônimo de um formulário público) enfileirando milhares
--      de entregas atrasava os webhooks de TODAS as outras. claim_webhook_
--      deliveries agora pega no máximo uma fatia por org em cada lote (round-
--      robin por org), com índice próprio.
--  M3  Os triggers de eventos rodam por LINHA de lead e, a cada linha,
--      enqueue_webhook_event contava o backlog (até 10.000 linhas) por endpoint
--      e abria uma subtransação por endpoint: um UPDATE em massa (apagar/
--      renomear tag de 10 mil leads) estourava o statement_timeout de 8 s e
--      DERRUBAVA a escrita do lead (OTHERS não captura 57014). Agora tudo que é
--      repetido por linha (assinatura, limite do plano, capacidade da fila) é
--      calculado UMA vez por transação (set_config local), a subtransação
--      interna sumiu e existe um teto de entregas por org por transação.
--  M4  Evento de lead apagado por LGPD (erase_lead_data) continuava inteiro em
--      api_webhook_deliveries/api_idempotency_keys (e dava pra REENVIAR). Agora
--      erase_lead_data também apaga esses payloads.
--  M5  Webhooks continuavam saindo para org suspensa/cancelada/inadimplente
--      (a API dá 403 mas formulário público e WhatsApp seguiam empurrando dado).
--      enqueue_webhook_event agora respeita check_subscription_active.
--  M6  Downgrade de plano não desativava tokens/endpoints excedentes (os
--      triggers só barram INSERT). Agora valem só os N MAIS ANTIGOS (N = limite
--      do plano), no momento do uso -- não destrutivo e reversível num upgrade.
--  M4' Endpoint de webhook continuava recebendo PII depois que o admin que o
--      criou saiu da org. Agora só entrega quem ainda pertence à org.
--  L2  message.received disparava para mensagens de HISTÓRICO (sincronização de
--      coexistência com data retroativa): só mensagens recentes (24 h).
--  L6  Um token "ressuscitava" quando o dono era transferido de org e voltava
--      (validate_api_token só compara a org ATUAL). Agora a transferência revoga
--      os tokens da org antiga.
--  M3' (rota) POST /groups/:id/members disparava até 200 eventos lead_in_group
--      de forma SÍNCRONA (estourava o runtime de 60 s e o retry perdia as
--      automações). api_fire_lead_in_group usa o mesmo net.http_post assíncrono
--      do trigger fire_lead_in_group da UI.
--
-- REVOKE nomeia PUBLIC, anon, authenticated (CLAUDE.md) e é conferido com
-- has_function_privilege no dry-run.

-- ── helper: contagem do backlog (o `_ok` booleano continua existindo) ────────
CREATE OR REPLACE FUNCTION public._api_webhook_backlog_count(p_endpoint_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer FROM (
    SELECT 1 FROM public.api_webhook_deliveries
     WHERE endpoint_id = p_endpoint_id AND status IN ('pending', 'delivering')
     LIMIT 10000
  ) s;
$$;
REVOKE ALL ON FUNCTION public._api_webhook_backlog_count(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_webhook_backlog_count(uuid) TO service_role;

-- Teto de entregas por org por TRANSAÇÃO (fonte única: o trigger de lead e o
-- enqueue leem daqui). Medido ao vivo (2026-10-02): cada entrega custa ~2 ms
-- (payload + INSERT) e o statement_timeout de authenticated/authenticator é 8 s,
-- então 1.500 entregas (~3 s) deixam folga mesmo sobre o custo-base de ~1 ms/linha
-- que a tabela leads já tem. Acima disso os eventos individuais DA TRANSAÇÃO são
-- descartados (o integrador reconcilia com GET /leads) -- melhor que derrubar a
-- escrita do lead.
CREATE OR REPLACE FUNCTION public._api_webhook_txn_budget()
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$ SELECT 1500 $$;
REVOKE ALL ON FUNCTION public._api_webhook_txn_budget() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_webhook_txn_budget() TO service_role;

-- ── M3/M5/M6/M4': enqueue_webhook_event ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enqueue_webhook_event(p_org_id uuid, p_event_type text, p_data jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  -- Teto do CHECK de api_webhook_deliveries.payload (568).
  c_max_envelope_bytes constant integer := 262144;
  -- Entregas por org por TRANSAÇÃO (ver _api_webhook_txn_budget): protege o
  -- statement_timeout de operações em massa.
  c_txn_budget         constant integer := public._api_webhook_txn_budget();
  c_backlog_cap        constant integer := 10000;

  v_envelope jsonb;
  v_ep       record;
  v_count    integer := 0;
  v_key      text;
  v_val      text;
  v_sub      text;
  v_limit    integer;
  v_spent    integer;
  v_left     integer;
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

  -- Daqui pra baixo só roda pra org COM webhook. Tudo que seria repetido a cada
  -- linha de um UPDATE em massa é calculado uma vez por transação.

  -- Assinatura: a API responde 403 pra org inativa; os webhooks seguem a mesma regra.
  v_key := 'app.whk_sub_' || replace(p_org_id::text, '-', '');
  v_sub := nullif(current_setting(v_key, true), '');
  IF v_sub IS NULL THEN
    v_sub := coalesce(public.check_subscription_active(p_org_id), 'no_subscription');
    PERFORM set_config(v_key, v_sub, true);
  END IF;
  IF v_sub <> 'ok' THEN
    RETURN 0;
  END IF;

  -- Limite de endpoints do plano (downgrade): só os N mais antigos entregam.
  v_key := 'app.whk_lim_' || replace(p_org_id::text, '-', '');
  v_val := nullif(current_setting(v_key, true), '');
  IF v_val IS NULL THEN
    v_limit := coalesce(public.get_org_resource_limit(p_org_id, 'api_webhook_endpoints'), 2147483647);
    PERFORM set_config(v_key, v_limit::text, true);
  ELSE
    v_limit := v_val::integer;
  END IF;

  -- Teto de entregas desta org nesta transação.
  v_key := 'app.whk_bud_' || replace(p_org_id::text, '-', '');
  v_spent := coalesce(nullif(current_setting(v_key, true), '')::integer, 0);
  IF v_spent >= c_txn_budget THEN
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

  -- Envelope acima do teto do CHECK: em vez de falhar (e perder o evento em
  -- silêncio), manda uma versão reduzida que aponta o recurso (ex.: lead com
  -- notas gigantes). O integrador busca o detalhe por GET.
  IF octet_length(v_envelope::text) > c_max_envelope_bytes THEN
    v_envelope := jsonb_set(v_envelope, '{data}', jsonb_build_object(
      'truncated', true,
      'reason', 'payload_too_large',
      'lead_id', coalesce(p_data #>> '{lead,id}', p_data #>> '{message,lead_id}', p_data #>> '{lead_id}')
    ));
  END IF;

  FOR v_ep IN
    SELECT e.id
      FROM (
        SELECT e0.id, e0.status, e0.events, e0.created_by,
               row_number() OVER (ORDER BY e0.created_at, e0.id) AS rn
          FROM public.api_webhook_endpoints e0
         WHERE e0.org_id = p_org_id
      ) e
     WHERE e.rn <= v_limit
       AND e.status = 'active'
       AND p_event_type = ANY (e.events)
       -- Quem criou o endpoint ainda pertence à org (admin removido/transferido
       -- não segue recebendo PII da org).
       AND EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = e.created_by AND pr.org_id = p_org_id)
     ORDER BY e.rn
  LOOP
    v_key := 'app.whk_cap_' || replace(v_ep.id::text, '-', '');
    v_val := nullif(current_setting(v_key, true), '');
    IF v_val IS NULL THEN
      v_left := c_backlog_cap - public._api_webhook_backlog_count(v_ep.id);
    ELSE
      v_left := v_val::integer;
    END IF;
    IF v_left <= 0 THEN
      PERFORM set_config(v_key, '0', true);
      RAISE WARNING '[enqueue_webhook_event] backlog cheio, evento descartado: endpoint=%', v_ep.id;
      CONTINUE;
    END IF;

    -- clock_timestamp() (e não o now() do default, que é o início da TRANSAÇÃO): um
    -- UPDATE em massa gerava dezenas de entregas com o MESMO created_at, e o log
    -- da tela ("Carregar mais") pagina por created_at -- as do mesmo carimbo na
    -- fronteira da página seriam puladas.
    INSERT INTO public.api_webhook_deliveries (org_id, endpoint_id, event_type, payload, created_at)
    VALUES (p_org_id, v_ep.id, p_event_type, v_envelope, clock_timestamp());
    PERFORM set_config(v_key, (v_left - 1)::text, true);
    v_count := v_count + 1;
  END LOOP;

  IF v_count > 0 THEN
    PERFORM set_config('app.whk_bud_' || replace(p_org_id::text, '-', ''), (v_spent + v_count)::text, true);
  END IF;
  RETURN v_count;
END;
$function$;
REVOKE ALL ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) TO service_role;

-- ── listagem de entregas: ordem estável (desempate por id) ────────────────────
-- (corpo VIVO colado inteiro; só o ORDER BY ganhou o desempate por id)
CREATE OR REPLACE FUNCTION public.api_webhook_list_deliveries(p_org_id uuid, p_endpoint_id uuid, p_limit integer DEFAULT 50, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone)
RETURNS TABLE(id uuid, endpoint_id uuid, event_type text, status text, attempts integer, max_attempts integer, next_retry_at timestamp with time zone, last_attempt_at timestamp with time zone, response_code integer, response_snippet text, last_error text, created_at timestamp with time zone, delivered_at timestamp with time zone)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
   ORDER BY d.created_at DESC, d.id DESC
   LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 200);
END;
$function$;
REVOKE ALL ON FUNCTION public.api_webhook_list_deliveries(uuid, uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_list_deliveries(uuid, uuid, integer, timestamptz) TO service_role;

-- ── M2: claim com justiça entre orgs ─────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_api_wh_deliveries_org_due
  ON public.api_webhook_deliveries (org_id, next_retry_at, id)
  WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.claim_webhook_deliveries(p_limit integer DEFAULT 25)
RETURNS TABLE(delivery_id uuid, endpoint_id uuid, org_id uuid, event_type text, payload jsonb, attempts integer, url text, secret text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 25), 1), 100);
BEGIN
  UPDATE public.api_webhook_deliveries d
     SET status = CASE WHEN d.attempts >= d.max_attempts THEN 'exhausted' ELSE 'pending' END,
         next_retry_at = now(),
         claimed_at = NULL,
         last_error = coalesce(d.last_error, 'worker interrompido durante a entrega')
   WHERE d.status = 'delivering' AND d.claimed_at < now() - interval '5 minutes';

  RETURN QUERY
  WITH cand AS (
    -- ROUND-ROBIN por org: a 1ª entrega devida de cada org, depois a 2ª de cada
    -- uma... Uma org com 10.000 entregas na fila não passa na frente das outras (a
    -- fila era FIFO global), e uma org SOZINHA ainda leva o lote inteiro. As orgs
    -- vêm da tabela de endpoints ativos (pequena); cada uma custa 1 busca no
    -- índice parcial (org_id, next_retry_at) e traz no máximo v_limit linhas.
    SELECT x.id, x.rn
      FROM (SELECT DISTINCT e.org_id FROM public.api_webhook_endpoints e WHERE e.status = 'active') o
     CROSS JOIN LATERAL (
       SELECT d2.id, row_number() OVER (ORDER BY d2.next_retry_at, d2.id) AS rn
         FROM (
           SELECT d1.id, d1.next_retry_at
             FROM public.api_webhook_deliveries d1
             JOIN public.api_webhook_endpoints e2 ON e2.id = d1.endpoint_id AND e2.status = 'active'
            WHERE d1.org_id = o.org_id
              AND d1.status = 'pending'
              AND d1.next_retry_at <= now()
            ORDER BY d1.next_retry_at, d1.id
            LIMIT v_limit
         ) d2
     ) x
  ),
  -- MATERIALIZED: `UPDATE .. WHERE id IN (SELECT .. LIMIT n FOR UPDATE SKIP LOCKED)`
  -- pode reavaliar a subconsulta e reivindicar MAIS de n linhas (visto no dry-run:
  -- p_limit=1 devolveu 2). Materializar fixa as linhas escolhidas (e travadas) uma vez.
  picked AS MATERIALIZED (
    SELECT d3.id
      FROM public.api_webhook_deliveries d3
      JOIN cand c ON c.id = d3.id
     WHERE d3.status = 'pending'
     ORDER BY c.rn, d3.next_retry_at
     LIMIT v_limit
     FOR UPDATE OF d3 SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.api_webhook_deliveries d
       SET status = 'delivering',
           claimed_at = now(),
           attempts = d.attempts + 1,
           last_attempt_at = now()
      FROM picked p
     WHERE d.id = p.id
    RETURNING d.id, d.endpoint_id, d.org_id, d.event_type, d.payload, d.attempts
  )
  SELECT c.id, c.endpoint_id, c.org_id, c.event_type, c.payload, c.attempts, e.url, ds.decrypted_secret
    FROM claimed c
    JOIN public.api_webhook_endpoints e ON e.id = c.endpoint_id
    LEFT JOIN vault.decrypted_secrets ds ON ds.id = e.secret_vault_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_webhook_deliveries(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_deliveries(integer) TO service_role;

-- ── M6: validate_api_token com limite de tokens do plano ─────────────────────
CREATE OR REPLACE FUNCTION public.validate_api_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_hash   text;
  v_row    record;
  v_scopes text[];
  v_limit  integer;
  v_older  integer;
BEGIN
  -- Formato barato primeiro: evita hashear lixo gigante.
  IF p_token IS NULL OR length(p_token) < 20 OR length(p_token) > 200
     OR left(p_token, 9) <> 'dzp_live_' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  SELECT t.id, t.org_id, t.created_by, t.scopes, t.last_used_at, t.created_at,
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

  -- Downgrade de plano: os triggers só barram INSERT, então uma org que voltou a
  -- um plano menor ficaria com todos os tokens antigos valendo. Só os N tokens
  -- ativos MAIS ANTIGOS valem (N = limite do plano); o resto volta sozinho num
  -- upgrade. A mesma contagem do trigger enforce_api_tokens_limit (566).
  v_limit := coalesce(public.get_org_resource_limit(v_row.org_id, 'api_tokens'), 2147483647);
  SELECT count(*) INTO v_older
    FROM public.api_tokens t2
   WHERE t2.org_id = v_row.org_id
     AND t2.revoked_at IS NULL
     AND (t2.expires_at IS NULL OR t2.expires_at > now())
     AND (t2.created_at, t2.id) < (v_row.created_at, v_row.id);
  IF v_older >= v_limit THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'plan_token_limit', 'limit', v_limit);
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
$function$;
REVOKE ALL ON FUNCTION public.validate_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_token(text) TO service_role;

-- ── L6: transferir o dono de org revoga os tokens da org antiga ──────────────
CREATE OR REPLACE FUNCTION public.revoke_api_tokens_on_org_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.api_tokens
     SET revoked_at = now()
   WHERE created_by = NEW.id
     AND revoked_at IS NULL
     AND org_id IS DISTINCT FROM NEW.org_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_api_tokens_on_org_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_api_tokens_on_org_change() TO service_role;

DROP TRIGGER IF EXISTS trg_revoke_api_tokens_on_org_change ON public.profiles;
CREATE TRIGGER trg_revoke_api_tokens_on_org_change
  AFTER UPDATE OF org_id ON public.profiles
  FOR EACH ROW
  WHEN (OLD.org_id IS DISTINCT FROM NEW.org_id)
  EXECUTE FUNCTION public.revoke_api_tokens_on_org_change();

-- ── M4: erase_lead_data também apaga os payloads de webhook/idempotência ─────
-- (corpo VIVO colado inteiro; só os dois DELETEs e dois contadores são novos)
CREATE OR REPLACE FUNCTION public.erase_lead_data(p_lead_id uuid, p_requesting_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_msgs_deleted    INTEGER;
  v_links_deleted   INTEGER;
  v_groups_removed  INTEGER;
  v_ai_msgs_deleted INTEGER;
  v_webhooks_deleted INTEGER;
  v_idem_deleted    INTEGER;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND org_id = p_requesting_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND lgpd_erased_at IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead já foi apagado anteriormente');
  END IF;

  DELETE FROM public.whatsapp_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_msgs_deleted = ROW_COUNT;

  DELETE FROM public.email_tracking_links
  WHERE org_id = p_requesting_org_id
    AND id IN (
      SELECT etl.id FROM public.email_tracking_links etl
      JOIN public.campaign_recipients cr ON cr.id = etl.recipient_id
      WHERE cr.lead_id = p_lead_id
    );
  GET DIAGNOSTICS v_links_deleted = ROW_COUNT;

  DELETE FROM public.lead_group_members
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_groups_removed = ROW_COUNT;

  -- Conteúdo integral das conversas lead↔agente de IA — nunca era removido
  -- porque a linha do lead nunca é deletada (só anonimizada).
  DELETE FROM public.ai_agent_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_ai_msgs_deleted = ROW_COUNT;

  -- Os eventos de webhook (lead.*, message.received, form.submitted) guardam o
  -- dado pessoal INTEIRO por até 30 dias, e uma entrega pode ser REENVIADA pela
  -- API depois do apagamento; as respostas idempotentes (ex.: POST /leads) ficam
  -- 24 h. Tudo que cita o lead sai junto.
  DELETE FROM public.api_webhook_deliveries
  WHERE org_id = p_requesting_org_id
    AND payload::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_webhooks_deleted = ROW_COUNT;

  DELETE FROM public.api_idempotency_keys
  WHERE org_id = p_requesting_org_id
    AND response_body::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_idem_deleted = ROW_COUNT;

  UPDATE public.leads SET
    name                    = 'Dados removidos (LGPD)',
    email                   = NULL,
    phone                   = NULL,
    email_source            = NULL,
    company_name            = NULL,
    company_size            = NULL,
    company_cnae            = NULL,
    company_state           = NULL,
    company_status          = NULL,
    company_legal_nature    = NULL,
    company_founded_at      = NULL,
    company_capital_social  = NULL,
    company_tax_regime      = NULL,
    cnpj                    = NULL,
    address                 = NULL,
    city                    = NULL,
    state                   = NULL,
    website                 = NULL,
    rating                  = NULL,
    photo_url               = NULL,
    ai_notes                = NULL,
    notes                   = NULL,
    custom_fields           = '{}',
    tags                    = '{}',
    unsubscribed_whatsapp   = TRUE,
    unsubscribed_email      = TRUE,
    unsubscribed_at         = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason     = 'lgpd_erasure',
    lgpd_erased_at          = NOW()
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object(
    'ok',                 true,
    'lead_id',            p_lead_id,
    'messages_deleted',   v_msgs_deleted,
    'tracking_deleted',   v_links_deleted,
    'groups_removed',     v_groups_removed,
    'ai_messages_deleted', v_ai_msgs_deleted,
    'webhook_deliveries_deleted', v_webhooks_deleted,
    'idempotency_deleted', v_idem_deleted,
    'erased_at',          NOW()
  );
END;
$function$;

-- ── M3: trigger de lead com saída antecipada quando o teto da transação estoura ─
-- (corpo VIVO colado inteiro; o único acréscimo é o bloco de saída antecipada,
-- ANTES do BEGIN/EXCEPTION -- sem subtransação, sem EXISTS, sem api_lead_payload
-- nas linhas que já não gerariam evento). Triggers e condições WHEN seguem iguais.
CREATE OR REPLACE FUNCTION public.trg_api_webhooks_lead_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := ARRAY[]::text[];
  v_spent   text;
BEGIN
  v_spent := nullif(current_setting('app.whk_bud_' || replace(NEW.org_id::text, '-', ''), true), '');
  IF v_spent IS NOT NULL AND v_spent::integer >= public._api_webhook_txn_budget() THEN
    RETURN NULL;
  END IF;

  BEGIN
    -- Lead anonimizado (LGPD): não exporta nada dele.
    IF NEW.lgpd_erased_at IS NOT NULL THEN
      RETURN NULL;
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF EXISTS (
        SELECT 1 FROM public.api_webhook_endpoints
         WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.created' = ANY (events)
      ) THEN
        PERFORM public.enqueue_webhook_event(
          NEW.org_id, 'lead.created', jsonb_build_object('lead', public.api_lead_payload(NEW)));
      END IF;
      RETURN NULL;
    END IF;

    -- UPDATE
    IF NEW.status IS DISTINCT FROM OLD.status AND EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.status_changed' = ANY (events)
    ) THEN
      PERFORM public.enqueue_webhook_event(
        NEW.org_id, 'lead.status_changed',
        jsonb_build_object('lead', public.api_lead_payload(NEW),
                           'previous_status', OLD.status, 'status', NEW.status));
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.api_webhook_endpoints
       WHERE org_id = NEW.org_id AND status = 'active' AND 'lead.updated' = ANY (events)
    ) THEN
      IF NEW.name IS DISTINCT FROM OLD.name THEN v_changed := array_append(v_changed, 'name'); END IF;
      IF NEW.email IS DISTINCT FROM OLD.email THEN v_changed := array_append(v_changed, 'email'); END IF;
      IF NEW.phone IS DISTINCT FROM OLD.phone THEN v_changed := array_append(v_changed, 'phone'); END IF;
      IF NEW.category IS DISTINCT FROM OLD.category THEN v_changed := array_append(v_changed, 'category'); END IF;
      IF NEW.address IS DISTINCT FROM OLD.address THEN v_changed := array_append(v_changed, 'address'); END IF;
      IF NEW.city IS DISTINCT FROM OLD.city THEN v_changed := array_append(v_changed, 'city'); END IF;
      IF NEW.state IS DISTINCT FROM OLD.state THEN v_changed := array_append(v_changed, 'state'); END IF;
      IF NEW.website IS DISTINCT FROM OLD.website THEN v_changed := array_append(v_changed, 'website'); END IF;
      IF NEW.rating IS DISTINCT FROM OLD.rating THEN v_changed := array_append(v_changed, 'rating'); END IF;
      IF NEW.tags IS DISTINCT FROM OLD.tags THEN v_changed := array_append(v_changed, 'tags'); END IF;
      IF NEW.notes IS DISTINCT FROM OLD.notes THEN v_changed := array_append(v_changed, 'notes'); END IF;
      IF NEW.custom_fields IS DISTINCT FROM OLD.custom_fields THEN v_changed := array_append(v_changed, 'custom_fields'); END IF;
      IF NEW.cnpj IS DISTINCT FROM OLD.cnpj THEN v_changed := array_append(v_changed, 'cnpj'); END IF;
      IF NEW.company_name IS DISTINCT FROM OLD.company_name THEN v_changed := array_append(v_changed, 'company_name'); END IF;
      IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN v_changed := array_append(v_changed, 'assigned_to'); END IF;
      IF NEW.is_favorite IS DISTINCT FROM OLD.is_favorite THEN v_changed := array_append(v_changed, 'is_favorite'); END IF;
      IF NEW.unsubscribed_email IS DISTINCT FROM OLD.unsubscribed_email THEN v_changed := array_append(v_changed, 'unsubscribed_email'); END IF;
      IF NEW.unsubscribed_whatsapp IS DISTINCT FROM OLD.unsubscribed_whatsapp THEN v_changed := array_append(v_changed, 'unsubscribed_whatsapp'); END IF;

      IF cardinality(v_changed) > 0 THEN
        PERFORM public.enqueue_webhook_event(
          NEW.org_id, 'lead.updated',
          jsonb_build_object('lead', public.api_lead_payload(NEW), 'changed_fields', to_jsonb(v_changed)));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_lead_events] lead=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

-- ── L2: message.received só para mensagens recentes ──────────────────────────
-- (corpo VIVO colado inteiro; a única mudança é a condição de recência)
CREATE OR REPLACE FUNCTION public.trg_api_webhooks_message_received()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    -- A sincronização de histórico (coexistência) grava mensagens ANTIGAS como
    -- inbound com sent_at retroativo: isso não é "mensagem recebida" pro
    -- integrador (dispararia automações dele com meses de conversa velha).
    IF COALESCE(NEW.sent_at, NEW.created_at) >= now() - interval '24 hours'
       AND EXISTS (
         SELECT 1 FROM public.api_webhook_endpoints
          WHERE org_id = NEW.org_id AND status = 'active' AND 'message.received' = ANY (events)
       ) THEN
      PERFORM public.enqueue_webhook_event(
        NEW.org_id, 'message.received',
        jsonb_build_object(
          'message', jsonb_build_object(
            'id', NEW.id,
            'lead_id', NEW.lead_id,
            'instance_id', NEW.instance_id,
            'phone', NEW.phone,
            'body', NEW.body,
            'media_type', NEW.media_type,
            'media_url', NEW.media_url,
            'external_id', NEW.external_id,
            'interactive_reply', NEW.interactive_reply,
            'received_at', COALESCE(NEW.sent_at, NEW.created_at)
          ),
          'lead', CASE WHEN NEW.lead_id IS NULL THEN NULL ELSE (
            SELECT jsonb_build_object('id', l.id, 'name', l.name, 'email', l.email, 'phone', l.phone, 'status', l.status)
              FROM public.leads l WHERE l.id = NEW.lead_id AND l.org_id = NEW.org_id
          ) END
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[trg_api_webhooks_message_received] msg=% falhou: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

-- ── M3': dispara lead_in_group de forma ASSÍNCRONA pra rota da API ───────────
-- Mesmo net.http_post do trigger fire_lead_in_group (que pula service_role, por
-- isso a rota tinha que chamar o trigger-processor de forma síncrona).
CREATE OR REPLACE FUNCTION public.api_fire_lead_in_group(p_org_id uuid, p_group_id uuid, p_lead_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   text;
  v_token text;
  v_lead  uuid;
  v_n     integer := 0;
BEGIN
  IF p_org_id IS NULL OR p_group_id IS NULL OR p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(p_lead_ids) > 500 THEN
    RAISE EXCEPTION 'Máximo de 500 leads por chamada' USING ERRCODE = '54000';
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;
  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN 0;
  END IF;

  -- Só leads que REALMENTE são membros deste grupo, e só se o grupo é da org.
  FOR v_lead IN
    SELECT m.lead_id
      FROM public.lead_group_members m
      JOIN public.lead_groups g ON g.id = m.group_id
     WHERE m.group_id = p_group_id
       AND g.org_id = p_org_id
       AND m.org_id = p_org_id
       AND m.lead_id = ANY (p_lead_ids)
  LOOP
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/trigger-processor',
      body    := jsonb_build_object(
        'event',    'lead_in_group',
        'lead_id',  v_lead::text,
        'org_id',   p_org_id::text,
        'group_id', p_group_id::text
      ),
      headers := jsonb_build_object(
        'Content-Type',     'application/json',
        'X-Internal-Token', v_token
      )
    );
    v_n := v_n + 1;
  END LOOP;

  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.api_fire_lead_in_group(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_fire_lead_in_group(uuid, uuid, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
