-- ════════════════════════════════════════════════════════════════════════════
-- 580: fecha os achados da revisão adversarial das migrations 578/579 (2026-10-02)
-- ════════════════════════════════════════════════════════════════════════════
-- A) COTA DE CAMPANHAS WHATSAPP (achados do database-reviewer; provados ao vivo)
--    1. CRITICAL (anterior a esta sessão): protect_whatsapp_quota_fields só existia
--       BEFORE UPDATE. A tela cria campanha por INSERT direto no PostgREST, e
--       `authenticated` tem INSERT em whatsapp_quota_counted_at/whatsapp_quota_source
--       (has_column_privilege = true). Um membro inseria uma campanha já "contada"
--       (origem 'extra') -> o disparo caía em `already_counted` (não cobra) e o estorno
--       (release_whatsapp_campaign_quota, sent_count=0 + sem destinatários) CRIAVA um
--       pacote extra: dry-run mostrou extra_whatsapp_campaigns 0 -> 1, repetível.
--       Fix: o trigger passa a valer também no INSERT (nasce sempre NULL/NULL pra quem
--       não é service_role).
--    2. HIGH: restart_campaign perdeu, na migration 189, o gate de papel
--       (owner/admin) e o FOR UPDATE que a 144 tinha; SECURITY DEFINER, então um
--       `member` driblava a RLS campaigns_update_admin e reiniciava qualquer campanha.
--       Depois da 578 cada reinício + disparo consome uma vaga nova -- um vendedor
--       queimaria a cota da org. A tela só mostra o botão a isAdmin: o gate no banco
--       não quebra nada. Também sem FOR UPDATE, reiniciar concorrendo com um disparo
--       zerava o counted_at recém-cobrado (cobrança em dobro). Restaurados gate,
--       FOR UPDATE, bloqueio de 'agendada' e sent_today_date = NULL (como na 144).
--    3. HIGH: send-whatsapp estornava a vaga até no caminho `already_counted` -- corrigido
--       no TypeScript (só estorna o que a própria chamada cobrou); nada a fazer no SQL
--       (release/try_count já são service_role only, confirmado ao vivo).
--
-- B) WEBHOOKS x can_export_leads (achados do security-reviewer + silent-failure-hunter)
--    4. A permissão ficava presa ao CRIADOR do endpoint: outro admin SEM exportação
--       trocava a URL/events de um endpoint criado por quem exporta e passava a receber
--       PII. Agora, quando url ou events mudam, quem aponta o destino vira o `created_by`
--       (api_webhook_update) e o trigger confere essa pessoa (disparando também em
--       url/created_by). Efeito colateral bom: um admin COM a permissão consegue editar
--       um endpoint cujo criador a perdeu (antes: erro enganoso).
--    5. Histórico/reenvio: api_webhook_get_delivery devolvia o payload (PII) a qualquer
--       gestor de webhooks e api_webhook_redeliver reenviava sem checar a permissão. O
--       wrapper da tela e a rota da API passam a ocultar payload/response_snippet de
--       eventos com dados de pessoas pra quem não exporta, e o reenvio exige a permissão
--       do ator E do criador do endpoint.
--    6. Entregas JÁ enfileiradas continuavam saindo depois da revogação (claim não relia a
--       permissão): claim_webhook_deliveries agora encerra (exhausted, com motivo) as
--       pendentes de endpoints cujo criador não exporta mais.
--    7. Endpoint "mudo" nunca consumia o teto por transação (v_count=0), então um UPDATE em
--       massa pagava o payload de cada linha sem limite: enqueue_webhook_event agora conta
--       1 no teto quando o evento só cai em endpoints sem permissão.
--
-- Corpos colados INTEIROS das definições VIVAS (CLAUDE.md: CREATE OR REPLACE perde
-- lógica); só os acréscimos marcados "NOVO (580)" são novos.

-- ── A1. Trigger de cota também no INSERT ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.protect_whatsapp_quota_fields()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- NOVO (580): campanha criada por sessão que não é service_role nunca nasce "já
  -- contada" (nem com origem de cota): o contador só nasce no try_count_*.
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
      NEW.whatsapp_quota_counted_at := NULL;
      NEW.whatsapp_quota_source := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.whatsapp_quota_counted_at IS DISTINCT FROM OLD.whatsapp_quota_counted_at
      OR NEW.whatsapp_quota_source IS DISTINCT FROM OLD.whatsapp_quota_source)
     AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
    -- 578: restart_campaign (SECURITY DEFINER, chamada pela tela) sinaliza que
    -- quer ZERAR a marca de "já contada" pra que o próximo disparo cobre de novo.
    -- Só o zeramento é honrado: valor não nulo ou mudança de origem continuam
    -- revertidos abaixo.
    IF current_setting('app.trusted_quota_reset', true) = 'true'
       AND NEW.whatsapp_quota_counted_at IS NULL
       AND NEW.whatsapp_quota_source IS NOT DISTINCT FROM OLD.whatsapp_quota_source THEN
      RETURN NEW;
    END IF;
    NEW.whatsapp_quota_counted_at := OLD.whatsapp_quota_counted_at;
    NEW.whatsapp_quota_source := OLD.whatsapp_quota_source;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_protect_whatsapp_quota_fields ON public.campaigns;
CREATE TRIGGER trg_protect_whatsapp_quota_fields
  BEFORE INSERT OR UPDATE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public.protect_whatsapp_quota_fields();

-- ── A2. restart_campaign: gate de papel + FOR UPDATE de volta ────────────────
CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status text;
  v_org_id uuid := public.my_org_id();
  v_reset_count int;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  -- NOVO (580): só owner/admin reiniciam (a 144 tinha este gate; a 189 o perdeu). Cada
  -- reinício + disparo passou a consumir uma vaga de campanha (578).
  IF public.my_org_role() NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem reiniciar campanhas' USING errcode = 'insufficient_privilege';
  END IF;

  -- NOVO (580): FOR UPDATE (a 144 tinha; a 189 perdeu) -- sem ele um disparo concorrente
  -- já cobrado tinha o counted_at zerado pelo reinício (cobrança em dobro + envio duplicado).
  SELECT status INTO v_status FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id
  FOR UPDATE;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada' USING errcode = 'no_data_found';
  END IF;

  -- NOVO (580): 'agendada' também (a 144 bloqueava; a tela só mostra o botão em
  -- concluida/pausada/erro).
  IF v_status IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING errcode = 'check_violation';
  END IF;

  -- Achado 2026-09-04 (auditoria multi-chip): zera whatsapp_instance_id
  -- também -- sem isso, um recipient que ficou apontando pra um chip já
  -- removido da distribuição continuava órfão mesmo depois de reiniciar.
  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL,
      whatsapp_instance_id = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Reset de campaign_steps (achado 2026-09-04: perdido desde a migration
  -- 279 -- sem isso, uma sequência reiniciada trava pra sempre em
  -- 'enviando' porque nenhum step volta a 'pending').
  UPDATE public.campaign_steps
  SET status       = 'pending',
      started_at   = NULL,
      completed_at = NULL,
      total_sent   = 0,
      total_failed = 0
  WHERE campaign_id = p_id;

  -- Reativa chips presos, mesmo motivo do resume_campaign.
  UPDATE public.campaign_instance_configs
  SET status = 'active', next_batch_at = NULL
  WHERE campaign_id = p_id AND status IN ('paused_limit', 'paused_error');

  -- 578: autoriza o trigger protect_whatsapp_quota_fields a honrar o zeramento
  -- de whatsapp_quota_counted_at nesta transação (e só neste UPDATE).
  PERFORM set_config('app.trusted_quota_reset', 'true', true);

  UPDATE public.campaigns
  SET status = 'rascunho',
      sent_count = 0,
      failed_count = 0,
      started_at = NULL,
      completed_at = NULL,
      sent_today = 0,
      sent_today_date = NULL,
      next_batch_at = NULL,
      next_batch_step_id = NULL,
      pause_reason = NULL,
      consecutive_failures = 0,
      whatsapp_quota_counted_at = NULL,
      open_count = 0,
      click_count = 0,
      ab_winner_variant = NULL,
      ab_winner_selected_at = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  PERFORM set_config('app.trusted_quota_reset', '', true);

  RETURN v_reset_count;
END;
$function$;

-- ── B0. Helper: o usuário pode exportar leads? (fail-closed) ─────────────────
CREATE OR REPLACE FUNCTION public._api_can_export_leads(p_org_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ok boolean;
BEGIN
  SELECT public.api_profile_has_permission(pr.role, pr.permissions, 'can_export_leads')
    INTO v_ok
    FROM public.profiles pr
   WHERE pr.id = p_user_id AND pr.org_id = p_org_id;
  RETURN coalesce(v_ok, false);
EXCEPTION WHEN OTHERS THEN
  -- permissions com valor não booleano (cast falha): na dúvida, nega.
  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public._api_can_export_leads(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_can_export_leads(uuid, uuid) TO service_role;

-- ── B1. Trigger: confere o criador também quando url/created_by mudam ────────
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
  -- NOVO (580): também url e created_by (api_webhook_update passa o ator a criador quando
  -- url/events mudam). Contadores/status do dispatcher não mexem em nenhum dos três.
  IF TG_OP = 'UPDATE'
     AND NEW.events IS NOT DISTINCT FROM OLD.events
     AND NEW.url IS NOT DISTINCT FROM OLD.url
     AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by THEN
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
  BEFORE INSERT OR UPDATE OF events, url, created_by ON public.api_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_api_webhook_events_export_permission();

-- ── B2. api_webhook_update: quem aponta o destino vira o criador ─────────────
CREATE OR REPLACE FUNCTION public.api_webhook_update(p_org_id uuid, p_actor_id uuid, p_endpoint_id uuid, p_name text DEFAULT NULL::text, p_url text DEFAULT NULL::text, p_events text[] DEFAULT NULL::text[], p_status text DEFAULT NULL::text)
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
    );
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_update(uuid, uuid, uuid, text, text, text[], text) TO service_role;

-- ── B3. api_webhook_redeliver: reenvio de PII exige a permissão do ator E do criador ──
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
$function$;

REVOKE ALL ON FUNCTION public.api_webhook_redeliver(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_redeliver(uuid, uuid, uuid) TO service_role;

-- ── B4. Wrappers da tela: payload/response_snippet de PII só pra quem exporta ──
CREATE OR REPLACE FUNCTION public.get_api_webhook_delivery(p_delivery_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ctx record;
  v_row jsonb;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  v_row := public.api_webhook_get_delivery(v_ctx.o_org, p_delivery_id);
  -- NOVO (580): o payload guarda o lead/mensagem/resposta de formulário COMPLETOS (até 30 dias).
  IF (v_row->>'event_type') NOT IN ('campaign.completed', 'webhook.ping')
     AND NOT public._api_can_export_leads(v_ctx.o_org, v_ctx.o_uid) THEN
    v_row := jsonb_set(v_row, '{payload}',
               jsonb_build_object('redacted', true, 'reason', 'Exige a permissão de exportar leads.'));
    v_row := jsonb_set(v_row, '{response_snippet}', 'null'::jsonb);
  END IF;
  RETURN v_row;
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_api_webhook_deliveries(p_endpoint_id uuid, p_limit integer DEFAULT 50, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(id uuid, endpoint_id uuid, event_type text, status text, attempts integer, max_attempts integer, next_retry_at timestamp with time zone, last_attempt_at timestamp with time zone, response_code integer, response_snippet text, last_error text, created_at timestamp with time zone, delivered_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ctx record;
  v_can boolean;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  -- NOVO (580): o trecho da resposta do receptor pode ecoar o corpo (PII) enviado.
  v_can := public._api_can_export_leads(v_ctx.o_org, v_ctx.o_uid);
  RETURN QUERY
  SELECT r.id, r.endpoint_id, r.event_type, r.status, r.attempts, r.max_attempts,
         r.next_retry_at, r.last_attempt_at, r.response_code,
         CASE WHEN v_can OR r.event_type IN ('campaign.completed', 'webhook.ping')
              THEN r.response_snippet ELSE NULL END,
         r.last_error, r.created_at, r.delivered_at
    FROM public.api_webhook_list_deliveries(v_ctx.o_org, p_endpoint_id, p_limit, p_before) r;
END;
$function$;

-- ── B5. claim_webhook_deliveries: revoga também o que já estava na fila ───────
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

  -- NOVO (580): entrega pendente de evento com dados de pessoas cujo endpoint não tem mais
  -- um criador com a permissão de exportar leads NÃO sai: é encerrada (exhausted, com o
  -- motivo) -- senão ficaria presa na fila (contando no teto de 10.000) até o expurgo.
  -- Só endpoints (tabela pequena) são varridos; as entregas entram pelo índice do endpoint.
  UPDATE public.api_webhook_deliveries d
     SET status = 'exhausted',
         claimed_at = NULL,
         next_retry_at = now(),
         last_error = 'Entrega cancelada: o criador do endpoint não tem mais a permissão de exportar leads'
   WHERE d.status = 'pending'
     AND d.event_type NOT IN ('campaign.completed', 'webhook.ping')
     AND d.endpoint_id IN (
       SELECT e.id
         FROM public.api_webhook_endpoints e
        WHERE NOT EXISTS (
          SELECT 1 FROM public.profiles pr
           WHERE pr.id = e.created_by AND pr.org_id = e.org_id
             AND public.api_profile_has_permission(pr.role, pr.permissions, 'can_export_leads')
        )
     );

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

-- ── B6. enqueue_webhook_event: endpoint "mudo" também consome o teto da transação ──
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
  v_muted    integer := 0;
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
    SELECT e.id,
           -- Quem criou o endpoint ainda pertence à org (admin removido/transferido
           -- não segue recebendo PII da org) e, se o evento carrega dados de pessoas
           -- (579), ainda pode EXPORTAR leads. `campaign.completed` só leva contagens.
           -- NOVO (580): vira um flag em vez de filtro, pra contar os endpoints "mudos".
           EXISTS (
             SELECT 1 FROM public.profiles pr
              WHERE pr.id = e.created_by AND pr.org_id = p_org_id
                AND (p_event_type = 'campaign.completed'
                     OR public.api_profile_has_permission(pr.role, pr.permissions, 'can_export_leads'))
           ) AS allowed
      FROM (
        SELECT e0.id, e0.status, e0.events, e0.created_by,
               row_number() OVER (ORDER BY e0.created_at, e0.id) AS rn
          FROM public.api_webhook_endpoints e0
         WHERE e0.org_id = p_org_id
      ) e
     WHERE e.rn <= v_limit
       AND e.status = 'active'
       AND p_event_type = ANY (e.events)
     ORDER BY e.rn
  LOOP
    IF NOT v_ep.allowed THEN
      v_muted := v_muted + 1;
      CONTINUE;
    END IF;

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

  -- NOVO (580): um evento que só caiu em endpoints "mudos" (sem permissão / criador fora da
  -- org) conta 1 no teto da transação: os triggers de lead saem cedo ao estourar o teto
  -- (1500) em vez de montar o payload de cada linha de um UPDATE em massa sem limite.
  IF v_count > 0 OR v_muted > 0 THEN
    PERFORM set_config('app.whk_bud_' || replace(p_org_id::text, '-', ''), (v_spent + GREATEST(v_count, 1))::text, true);
  END IF;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_webhook_event(uuid, text, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
