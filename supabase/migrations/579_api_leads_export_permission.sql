-- ════════════════════════════════════════════════════════════════════════════
-- 579: a API respeita `can_export_leads` (listagem em massa de leads + webhooks)
-- ════════════════════════════════════════════════════════════════════════════
-- ACHADO (revisão adversarial da API pública, 2026-10-02): na tela, quem tem a
-- exportação de leads negada (`can_export_leads = false`) não consegue baixar a
-- base. Pela API, bastava um token `leads:read` pra paginar a base INTEIRA --
-- a permissão do dono do token não era consultada nessas rotas. Mesma lacuna nos
-- webhooks: um admin sem exportação podia registrar um endpoint em `lead.created`
-- e receber cada lead (nome, telefone, e-mail) em tempo real.
--
-- DECISÃO DE PRODUTO (dono, 2026-10-02: "decida o que for melhor"): a API não pode
-- ser um caminho mais largo que a tela. Então a permissão é avaliada A CADA
-- REQUISIÇÃO contra o dono do token (como já é feito com os escopos):
--   1. validate_api_token devolve `can_export_leads`; o gateway nega com 403 as
--      4 rotas que devolvem leads EM MASSA (GET /leads, /groups/:id/members,
--      /smart-lists/:id/leads, /forms/:id/submissions). GET /leads/:id (um lead
--      que o integrador já conhece) continua liberado -- é consulta, não exportação.
--   2. enqueue_webhook_event só entrega eventos com dados de pessoas
--      (lead.*, message.received, form.submitted) a endpoints cujo CRIADOR ainda
--      tem `can_export_leads`; `campaign.completed` (só contagens) não exige.
--   3. um trigger barra, na criação/edição, assinar esses eventos sem a
--      permissão -- erro claro na hora em vez de um endpoint "mudo" pra sempre.
--
-- Corpos das duas funções colados INTEIROS das definições VIVAS (CLAUDE.md:
-- CREATE OR REPLACE perde lógica); só os acréscimos marcados "NOVO" são novos.

-- ── 1. validate_api_token: devolve can_export_leads ──────────────────────────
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
    'plan', v_row.plan,
    -- NOVO (579): permissão de exportar leads do dono, HOJE (mesma regra da tela).
    'can_export_leads', public.api_profile_has_permission(v_row.role, v_row.permissions, 'can_export_leads')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_token(text) TO service_role;

-- ── 2. enqueue_webhook_event: eventos com dados de pessoas só pra quem pode exportar ──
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
       -- NOVO (579): e, se o evento carrega dados de pessoas, ainda pode EXPORTAR
       -- leads (a tela nega a exportação a quem perdeu essa permissão; o webhook
       -- é a mesma exportação em tempo real). `campaign.completed` só leva contagens.
       AND EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = e.created_by AND pr.org_id = p_org_id
            AND (p_event_type = 'campaign.completed'
                 OR public.api_profile_has_permission(pr.role, pr.permissions, 'can_export_leads'))
       )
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

-- ── 3. Trigger: assinar evento com dados de pessoas exige a permissão ─────────
-- Vale pros 4 caminhos que gravam `events` (RPCs da tela e da API, criação e
-- edição) sem reescrever nenhuma delas. Só dispara na criação ou quando `events`
-- MUDA -- contadores de falha/auto-pausa do dispatcher mexem em outras colunas e
-- não podem ser barrados por uma permissão que o criador perdeu depois.
CREATE OR REPLACE FUNCTION public.enforce_api_webhook_events_export_permission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_role  text;
  v_perms jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.events IS NOT DISTINCT FROM OLD.events THEN
    RETURN NEW;
  END IF;

  -- Só campaign.completed (contagens) dispensa a permissão.
  IF NOT EXISTS (SELECT 1 FROM unnest(NEW.events) AS ev WHERE ev <> 'campaign.completed') THEN
    RETURN NEW;
  END IF;

  -- Sem criador (perfil removido): o endpoint já não entrega nada
  -- (enqueue_webhook_event exige o criador na org), então não há o que proteger.
  IF NEW.created_by IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT pr.role, pr.permissions INTO v_role, v_perms
    FROM public.profiles pr
   WHERE pr.id = NEW.created_by AND pr.org_id = NEW.org_id;

  IF NOT FOUND OR NOT public.api_profile_has_permission(v_role, v_perms, 'can_export_leads') THEN
    -- O prefixo "Você não tem permissão" é o que a tela (apiRpc.ts, OUR_MESSAGE_PREFIX)
    -- reconhece como mensagem nossa pra um 42501; qualquer outro texto viraria o
    -- "Não foi possível concluir a operação" genérico.
    RAISE EXCEPTION 'Você não tem permissão para assinar eventos de leads, mensagens ou formulários: isso exige a permissão de exportar leads. Use só "campaign.completed" ou peça a permissão ao proprietário da conta.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_api_webhook_events_export_permission() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_api_webhook_events_export_permission() TO service_role;

DROP TRIGGER IF EXISTS trg_api_webhook_events_export_permission ON public.api_webhook_endpoints;
CREATE TRIGGER trg_api_webhook_events_export_permission
  BEFORE INSERT OR UPDATE OF events ON public.api_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_api_webhook_events_export_permission();

NOTIFY pgrst, 'reload schema';
