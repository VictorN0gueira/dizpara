-- ============================================================
-- Fase 3 do enriquecimento pelo site (migration 607) — prova do banco
--   G1  interruptor: desligado => ninguém; ligado sem vigência nem antecipada => ninguém; antecipada => só ela; vigência passada => todos;
--       desligar vence tudo; org nula => nunca
--   G2  site_enrich_set_config deixa 1 evento por chamada (só o estado) e recusa enabled nulo (sem evento)
--   G3  config/eventos: RLS ligada, usuário sem acesso, service_role só lê; funções administrativas recusadas a authenticated (42501)
--   E1  enqueue: org não habilitada => {error:not_enabled}, nada na fila, cota intacta; habilitada => enfileira
--   U1  get_my_site_enrich_status (authenticated): enabled/can_enrich/quota_limit/quota_used coerentes com o banco
--   U2  request_lead_enrichment: só leads DA ORGANIZAÇÃO de quem chama (id de outra org é ignorado), ignora a janela de 30 dias, respeita
--       opt-out e lead sem site, cobra a cota; lote vazio e acima de 200
--   U3  10 pedidos por minuto por usuário (o 11º que chega ao limitador é recusado: rate_limited)
--   U4  org desabilitada => not_enabled (sem cobrar); assinatura sem pagamento => 42501 (sem enfileirar)
--   U5  anon não executa as duas RPCs do usuário (42501)
--   H1  has_permission: owner true (mesmo com false explícito); member padrão true para can_enrich_leads e false para can_export_leads/
--       can_access_billing, true para can_manage_campaigns (inalterada); member e admin com false explícito => false; admin padrão true
--   H2  request_lead_enrichment com a permissão negada => {error:forbidden}, nada enfileirado
-- Usa SÓ a org da conta de teste (DizPara Admin) e uma outra org existente (isolamento). Tudo em BEGIN ... ROLLBACK.
-- Rodar: psql -At -v ON_ERROR_STOP=1 -f site_enrich_phase3_test.sql   (depois das migrations 605, 606 e 607 aplicadas)
-- ============================================================
BEGIN;
CREATE TEMP TABLE _r (id text, status text, msg text);
CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);

CREATE FUNCTION pg_temp._rec(p_id text, p_ok boolean, p_msg text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO _r VALUES (p_id, CASE WHEN p_ok IS TRUE THEN 'PASS' ELSE 'FAIL' END, p_msg) $$;

CREATE FUNCTION pg_temp._mk(p_org uuid, p_name text, p_website text) RETURNS uuid LANGUAGE sql AS
$$ INSERT INTO public.leads (org_id, name, website, source) VALUES (p_org, p_name, p_website, 'manual') RETURNING id $$;

-- Define papel e permissões explícitas do perfil de teste (com o GUC de confiança, como as RPCs de equipe) e devolve o que a função
-- pedida responde PARA ELE, executando como authenticated. Sempre volta ao superusuário antes de retornar.
CREATE FUNCTION pg_temp._as_profile(p_role text, p_perms jsonb, p_key text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  v_res boolean;
BEGIN
  PERFORM set_config('app.trusted_role_update', 'true', true);
  UPDATE public.profiles SET role = p_role, permissions = p_perms WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  PERFORM set_config('app.trusted_role_update', 'false', true);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  v_res := public.has_permission(p_key);
  RESET ROLE;
  RETURN v_res;
END $$;

-- ── Bloco 1 (superusuário): interruptor, eventos, privilégios e o gate do enqueue ─────────────────────────────────────────────────
DO $$
DECLARE
  u     constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_org   uuid := (SELECT org_id FROM public.profiles WHERE id = u);
  v_other uuid := (SELECT id FROM public.organizations WHERE id <> (SELECT org_id FROM public.profiles WHERE id = u) ORDER BY created_at LIMIT 1);
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  a uuid; b uuid; c uuid; d uuid; x uuid; e uuid; g uuid;
  r jsonb; r2 jsonb; ok boolean; base integer; n integer; n2 integer; v_events integer;
BEGIN
  -- G1
  PERFORM public.site_enrich_set_config(false);
  ok := NOT public.site_enrich_enabled_for(v_org);
  PERFORM public.site_enrich_set_config(true);
  ok := ok AND NOT public.site_enrich_enabled_for(v_org) AND NOT public.site_enrich_enabled_for(v_other);
  PERFORM public.site_enrich_set_config(true, now() + interval '30 days', ARRAY[v_org]);
  ok := ok AND public.site_enrich_enabled_for(v_org) AND NOT public.site_enrich_enabled_for(v_other);
  PERFORM public.site_enrich_set_config(true, now() - interval '1 second', '{}', true);
  ok := ok AND public.site_enrich_enabled_for(v_org) AND public.site_enrich_enabled_for(v_other);
  PERFORM public.site_enrich_set_config(false);
  ok := ok AND NOT public.site_enrich_enabled_for(v_org) AND NOT public.site_enrich_enabled_for(v_other);
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);
  ok := ok AND NOT public.site_enrich_enabled_for(NULL);
  PERFORM pg_temp._rec('G1', ok, 'desligado / ligado sem vigência / antecipada / vigência passada / desligar vence / org nula');

  -- G2
  SELECT count(*) INTO v_events FROM public.site_enrich_config_events;
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', ARRAY[v_org, v_other], true);
  r := public.site_enrich_set_config(NULL);
  PERFORM pg_temp._rec('G2', (SELECT count(*) FROM public.site_enrich_config_events) = v_events + 1 AND (r ->> 'error') = 'enabled_required'
    AND (SELECT early_org_count FROM public.site_enrich_config_events ORDER BY id DESC LIMIT 1) = 2,
    'cada mudança deixa 1 evento (com a contagem de orgs antecipadas); enabled nulo é recusado e não deixa evento');
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);

  -- G4: desligar SÓ desliga — a vigência e as antecipadas continuam gravadas (os parâmetros são ignorados ao desligar)
  PERFORM public.site_enrich_set_config(true, now() + interval '40 days', ARRAY[v_org]);
  SELECT count(*) INTO v_events FROM public.site_enrich_config_events;
  r := public.site_enrich_set_config(false, now() - interval '5 days', ARRAY[v_other]);
  PERFORM pg_temp._rec('G4',
        (SELECT enabled FROM public.site_enrich_config) IS FALSE
    AND (SELECT effective_at FROM public.site_enrich_config) > now() + interval '39 days'
    AND (SELECT early_org_ids FROM public.site_enrich_config) = ARRAY[v_org]
    AND NOT public.site_enrich_enabled_for(v_org)
    AND (SELECT count(*) FROM public.site_enrich_config_events) = v_events + 1
    AND (SELECT early_org_count FROM public.site_enrich_config_events ORDER BY id DESC LIMIT 1) = 1,
    'desligar só desliga: vigência e antecipadas continuam, 1 evento: ' || r::text);

  -- G5: abrir para TODOS na hora (vigência já passada, ou "agora") exige p_open_now => true; recusa não muda o estado nem deixa evento
  SELECT count(*) INTO v_events FROM public.site_enrich_config_events;
  r := public.site_enrich_set_config(true, now() - interval '1 day', '{}');
  r2 := public.site_enrich_set_config(true, now(), '{}');
  ok := (r ->> 'error') = 'open_now_required' AND (r2 ->> 'error') = 'open_now_required'
        AND (SELECT enabled FROM public.site_enrich_config) IS FALSE
        AND (SELECT count(*) FROM public.site_enrich_config_events) = v_events;
  r := public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);
  PERFORM pg_temp._rec('G5', ok AND (r ->> 'ok')::boolean AND public.site_enrich_enabled_for(v_other)
    AND (SELECT count(*) FROM public.site_enrich_config_events) = v_events + 1,
    'vigência passada sem p_open_now: open_now_required (sem mudar o estado nem deixar evento); com p_open_now abre para todas');

  -- G6: upsert — se a linha única sumisse (só o dono do banco consegue apagar), a função a recria em vez de devolver ok sem efeito
  DELETE FROM public.site_enrich_config;
  r := public.site_enrich_set_config(true, now() + interval '30 days', ARRAY[v_org]);
  PERFORM pg_temp._rec('G6', (r ->> 'ok')::boolean AND (SELECT count(*) FROM public.site_enrich_config) = 1
    AND public.site_enrich_enabled_for(v_org) AND NOT public.site_enrich_enabled_for(v_other),
    'sem a linha única: set_config a recria e liga: ' || r::text);
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);

  -- G3 (estático)
  PERFORM pg_temp._rec('G3a',
        NOT has_table_privilege('anon', 'public.site_enrich_config', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.site_enrich_config', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.site_enrich_config_events', 'SELECT')
    AND has_table_privilege('service_role', 'public.site_enrich_config', 'SELECT')
    AND NOT has_table_privilege('service_role', 'public.site_enrich_config', 'UPDATE') AND NOT has_table_privilege('service_role', 'public.site_enrich_config', 'INSERT')
    AND NOT has_table_privilege('service_role', 'public.site_enrich_config_events', 'UPDATE') AND NOT has_table_privilege('service_role', 'public.site_enrich_config_events', 'DELETE')
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.site_enrich_config'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.site_enrich_config_events'::regclass),
    'tabelas do interruptor: RLS ligada, usuário sem acesso, service_role só lê (muda só pela função)');

  -- E1: enqueue com o interruptor
  a := pg_temp._mk(v_org, 'T-P3-a', 'https://exemplo-p3a.com.br');
  b := pg_temp._mk(v_org, 'T-P3-b', 'https://exemplo-p3b.com.br');
  c := pg_temp._mk(v_org, 'T-P3-c-sem-site', NULL);
  d := pg_temp._mk(v_org, 'T-P3-d-optout', 'https://exemplo-p3d.com.br');
  e := pg_temp._mk(v_org, 'T-P3-e', 'https://exemplo-p3e.com.br');
  g := pg_temp._mk(v_org, 'T-P3-g-lido-ha-1h', 'https://exemplo-p3g.com.br');
  x := pg_temp._mk(v_other, 'T-P3-x-outra-org', 'https://exemplo-p3x.com.br');
  UPDATE public.leads SET unsubscribed_email = true WHERE id = d;
  UPDATE public.leads SET site_enriched_at = now() - interval '1 hour', site_enriched_result = 'empty' WHERE id = g;   -- lido há 1 h: abaixo do mínimo de 24 h
  INSERT INTO _ids VALUES ('a', a), ('b', b), ('c', c), ('d', d), ('e', e), ('g', g), ('x', x), ('org', v_org);

  PERFORM public.site_enrich_set_config(false);
  SELECT COALESCE(max(count), 0) INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a]);
  SELECT count(*) INTO n FROM public.lead_enrichment_queue WHERE lead_id = a;
  SELECT COALESCE(max(count), 0) INTO n2 FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('E1a', (r ->> 'error') = 'not_enabled' AND n = 0 AND n2 = base, 'desligado: enqueue devolve not_enabled, sem fila e sem cobrança: ' || r::text);
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a]);
  PERFORM pg_temp._rec('E1b', (r ->> 'enqueued')::int = 1, 'habilitado: enqueue funciona: ' || r::text);
  -- a leitura de `a` "aconteceu há 2 dias": a trava de 24 h da 608 também olha a FILA, então sem recuar o created_at o U2a não reentraria
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() - interval '2 days', created_at = now() - interval '2 days' WHERE lead_id = a;
  UPDATE public.leads SET site_enriched_at = now() - interval '3 days', site_enriched_result = 'empty' WHERE id = b;   -- dentro da janela de 30 dias, fora do mínimo de 24 h
END $$;

-- ── Bloco 2: o usuário (authenticated, dono da org de teste) ──────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_org uuid; a uuid; b uuid; c uuid; d uuid; x uuid; g uuid;
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  st jsonb; r jsonb; rb1 jsonb; rb2 jsonb; rr jsonb; i integer; n integer; n2 integer; used_before integer; used_after integer; used_status integer;
BEGIN
  SELECT v INTO v_org FROM _ids WHERE k = 'org';
  SELECT v INTO a FROM _ids WHERE k = 'a'; SELECT v INTO b FROM _ids WHERE k = 'b'; SELECT v INTO c FROM _ids WHERE k = 'c';
  SELECT v INTO d FROM _ids WHERE k = 'd'; SELECT v INTO x FROM _ids WHERE k = 'x'; SELECT v INTO g FROM _ids WHERE k = 'g';
  SELECT COALESCE(max(count), 0) INTO used_before FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  st := public.get_my_site_enrich_status();
  r := public.request_lead_enrichment(ARRAY[b, c, d, x, a, g]);       -- 1º pedido que chega ao limitador
  rb1 := public.request_lead_enrichment(ARRAY[]::uuid[]);             -- vazio: não chega ao limitador
  rb2 := public.request_lead_enrichment((SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 201)));   -- lote grande: idem
  n := 0;
  FOR i IN 1..12 LOOP
    rr := public.request_lead_enrichment(ARRAY[c]);                   -- c não tem site: não cobra, mas CONTA no limite
    IF (rr ->> 'error') = 'rate_limited' THEN n := i; EXIT; END IF;
  END LOOP;
  RESET ROLE;

  SELECT COALESCE(max(count), 0) INTO used_status FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('U1', (st ->> 'enabled')::boolean AND (st ->> 'can_enrich')::boolean
    AND (st ->> 'quota_limit')::int = public.get_org_resource_limit(v_org, 'lead_enrichment_monthly')
    AND (st ->> 'quota_used')::int = used_before, 'status do usuário coerente com o banco: ' || st::text);
  -- b (lido há 3 dias) está dentro da janela de 30 dias e MESMO ASSIM entra (clique explícito); a (já concluído) entra de novo;
  -- g (lido há 1 h) fica de fora (mínimo de 24 h entre releituras), assim como c sem site, d com opt-out e x de OUTRA organização
  SELECT count(*) INTO n2 FROM public.lead_enrichment_queue WHERE lead_id IN (b, a) AND status IN ('pending', 'processing');
  PERFORM pg_temp._rec('U2a', (r ->> 'enqueued')::int = 2 AND n2 = 2 AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id IN (c, d, x, g))
    AND used_status = used_before + 2,
    'entram b (força a janela de 30 dias) e a, cobrando 2; lido há 1 h, sem site, opt-out e lead de OUTRA organização ficam de fora: ' || r::text);
  PERFORM pg_temp._rec('U2b', (rb1 ->> 'enqueued')::int = 0 AND (rb2 ->> 'error') = 'batch_too_large' AND (rb2 ->> 'max')::int = 200,
    'lote vazio => 0; lote de 201 => batch_too_large');
  -- chamadas que chegaram ao limitador antes do loop: 1 (U2a). Permitidas: 1..10; a 11ª é a 10ª do loop.
  PERFORM pg_temp._rec('U3', n = 10, 'o 11º pedido do usuário no minuto é recusado (rate_limited): recusou no pedido ' || n || ' do loop (esperado 10)');
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id IN (a, b);
  -- o U3 esgotou o limite do minuto: zera os contadores (só nesta transação) para os blocos seguintes
  DELETE FROM public.rate_limit_counters WHERE key LIKE 'enrich\_req%';

  -- U3b: limite por ORGANIZAÇÃO (30/min): com o contador da org esgotado por outros membros, o usuário (contador próprio zerado) é recusado
  FOR i IN 1..30 LOOP PERFORM public.check_rate_limit('enrich_req_org:' || v_org::text, 30, 60); END LOOP;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  rr := public.request_lead_enrichment(ARRAY[c]);
  RESET ROLE;
  PERFORM pg_temp._rec('U3b', (rr ->> 'error') = 'rate_limited', 'organização com 30 pedidos no minuto: o próximo (de qualquer membro) é recusado: ' || rr::text);
  DELETE FROM public.rate_limit_counters WHERE key LIKE 'enrich\_req%';
END $$;

-- ── Bloco 3: permissão can_enrich_leads (perfil de teste vira member/admin só dentro desta transação) ───────────────────────────
DO $$
DECLARE
  v_role text := (SELECT role FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2');
  v_perms jsonb := (SELECT permissions FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2');
  e uuid; v_org uuid; r jsonb; s text; n integer;
BEGIN
  SELECT v INTO e FROM _ids WHERE k = 'e'; SELECT v INTO v_org FROM _ids WHERE k = 'org';
  PERFORM pg_temp._rec('H1a',
        pg_temp._as_profile('owner', '{}'::jsonb, 'can_enrich_leads')
    AND pg_temp._as_profile('owner', '{"can_enrich_leads": false}'::jsonb, 'can_enrich_leads'),
    'owner: true mesmo com false explícito (o dono nunca fica sem a permissão)');
  PERFORM pg_temp._rec('H1b',
        pg_temp._as_profile('member', '{}'::jsonb, 'can_enrich_leads')
    AND pg_temp._as_profile('member', '{}'::jsonb, 'can_manage_campaigns')
    AND NOT pg_temp._as_profile('member', '{}'::jsonb, 'can_export_leads')
    AND NOT pg_temp._as_profile('member', '{}'::jsonb, 'can_access_billing')
    AND NOT pg_temp._as_profile('member', '{}'::jsonb, 'can_delete_leads')
    AND public.api_profile_has_permission('member', '{}'::jsonb, 'can_enrich_leads')
    AND NOT public.api_profile_has_permission('member', '{}'::jsonb, 'can_export_leads'),
    'member: padrão true para can_enrich_leads e can_manage_campaigns; false para export/billing/delete (as antigas não mudaram); o espelho da API concorda');
  PERFORM pg_temp._rec('H1c',
        NOT pg_temp._as_profile('member', '{"can_enrich_leads": false}'::jsonb, 'can_enrich_leads')
    AND pg_temp._as_profile('member', '{"can_export_leads": true}'::jsonb, 'can_export_leads')
    AND pg_temp._as_profile('admin', '{}'::jsonb, 'can_enrich_leads')
    AND NOT pg_temp._as_profile('admin', '{"can_enrich_leads": false}'::jsonb, 'can_enrich_leads')
    AND pg_temp._as_profile('admin', '{}'::jsonb, 'can_access_billing'),
    'false explícito vale para member e admin; true explícito vale; admin padrão true');

  -- H2: member com a permissão NEGADA não enfileira
  PERFORM pg_temp._as_profile('member', '{"can_enrich_leads": false}'::jsonb, 'can_enrich_leads');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  r := public.request_lead_enrichment(ARRAY[e]);
  s := (public.get_my_site_enrich_status() ->> 'can_enrich');
  RESET ROLE;
  SELECT count(*) INTO n FROM public.lead_enrichment_queue WHERE lead_id = e;
  PERFORM pg_temp._rec('H2', (r ->> 'error') = 'forbidden' AND n = 0 AND s = 'false', 'permissão negada: forbidden, nada na fila, status mostra can_enrich=false: ' || r::text);

  -- member com a permissão padrão consegue
  PERFORM pg_temp._as_profile('member', '{}'::jsonb, 'can_enrich_leads');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  r := public.request_lead_enrichment(ARRAY[e]);
  RESET ROLE;
  PERFORM pg_temp._rec('H2b', (r ->> 'enqueued')::int = 1, 'member com a permissão padrão enfileira: ' || r::text);

  -- restaura o perfil
  PERFORM pg_temp._as_profile(v_role, COALESCE(v_perms, '{}'::jsonb), 'can_enrich_leads');
END $$;

-- ── Bloco 4: org desabilitada, assinatura sem pagamento e anônimo ───────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_org uuid; e uuid; r jsonb; st jsonb; v_state text; v_pay text := 'sem erro'; n integer; base integer; cnt integer; s text;
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_anon_req text := 'FAIL executou'; v_anon_st text := 'FAIL executou'; f uuid;
  x uuid; v_other uuid; h uuid; h2 uuid; h3 uuid; v_limit integer; v_noorg text := 'executou'; rb jsonb; rd jsonb;
BEGIN
  SELECT v INTO v_org FROM _ids WHERE k = 'org'; SELECT v INTO e FROM _ids WHERE k = 'e'; SELECT v INTO x FROM _ids WHERE k = 'x';
  v_other := (SELECT org_id FROM public.leads WHERE id = x);
  f := pg_temp._mk(v_org, 'T-P3-f', 'https://exemplo-p3f.com.br');

  -- U4a: desabilitada
  PERFORM public.site_enrich_set_config(false);
  SELECT COALESCE(max(count), 0) INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  r := public.request_lead_enrichment(ARRAY[f]);
  st := public.get_my_site_enrich_status();
  RESET ROLE;
  SELECT COALESCE(max(count), 0) INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT count(*) INTO n FROM public.lead_enrichment_queue WHERE lead_id = f;
  PERFORM pg_temp._rec('U4a', (r ->> 'error') = 'not_enabled' AND n = 0 AND cnt = base AND NOT (st ->> 'enabled')::boolean,
    'org desabilitada: not_enabled, sem fila, sem cobrança, status enabled=false: ' || r::text);

  -- U4b: sem pagamento (a mudança de assinatura e o SET ROLE ficam dentro de um bloco desfeito)
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);
  BEGIN
    UPDATE public.subscriptions SET status = 'canceled' WHERE org_id = v_org;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
    BEGIN
      PERFORM public.request_lead_enrichment(ARRAY[f]);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      v_pay := v_state || ': ' || left(SQLERRM, 40);
    END;
    RESET ROLE;
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'UT001';
  EXCEPTION WHEN SQLSTATE 'UT001' THEN NULL;
  END;
  SELECT count(*) INTO n FROM public.lead_enrichment_queue WHERE lead_id = f;
  PERFORM pg_temp._rec('U4b', v_pay LIKE '42501: Você não tem permissão%' AND n = 0, 'sem pagamento em dia: 42501 e nada enfileirado (' || v_pay || ')');

  -- UE: organização ANTECIPADA (vigência futura + só ela na lista) — o uso do primeiro dia: ela usa, as outras ainda não
  PERFORM public.site_enrich_set_config(true, now() + interval '30 days', ARRAY[v_org]);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  r := public.request_lead_enrichment(ARRAY[f]);
  st := public.get_my_site_enrich_status();
  RESET ROLE;
  PERFORM pg_temp._rec('UE', (r ->> 'enqueued')::int = 1 AND (st ->> 'enabled')::boolean
    AND NOT public.site_enrich_enabled_for(v_other) AND COALESCE((public.enqueue_lead_enrichment(v_other, ARRAY[x]) ->> 'ok')::boolean, false) IS FALSE
    AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = x),
    'antecipada antes da vigência: a org usa (enfileira e o status mostra enabled); outra org não está habilitada e nada dela entra na fila: ' || r::text);
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id = f;
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);

  -- U6a/U6b: domínio bloqueado a pedido do dono do site (606) e lead descartado não entram pelo botão (nem gastam cota)
  SELECT COALESCE(max(count), 0) INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  h2 := pg_temp._mk(v_org, 'T-P3-h2-bloqueado', 'https://bloqueado-p3.com.br');
  h3 := pg_temp._mk(v_org, 'T-P3-h3-descartado', 'https://exemplo-p3h3.com.br');
  UPDATE public.leads SET status = 'descartado' WHERE id = h3;
  PERFORM public.site_enrich_block_domain('bloqueado-p3.com.br', 'owner_request', true);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  rb := public.request_lead_enrichment(ARRAY[h2]);
  rd := public.request_lead_enrichment(ARRAY[h3]);
  RESET ROLE;
  SELECT COALESCE(max(count), 0) INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('U6a', (rb ->> 'enqueued')::int = 0 AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = h2),
    'domínio bloqueado pelo dono do site: o botão não enfileira: ' || rb::text);
  PERFORM pg_temp._rec('U6b', (rd ->> 'enqueued')::int = 0 AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = h3) AND cnt = base,
    'lead descartado: o botão não enfileira e a cota não muda: ' || rd::text);

  -- U7: usuário logado SEM organização (perfil inexistente): 42501 pela guarda de pagamento; o status mostra tudo desligado
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"' || gen_random_uuid()::text || '","role":"authenticated"}', true);
  BEGIN PERFORM public.request_lead_enrichment(ARRAY[f]); v_noorg := 'executou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_noorg := v_state; END;
  st := public.get_my_site_enrich_status();
  RESET ROLE;
  PERFORM pg_temp._rec('U7', v_noorg = '42501' AND NOT (st ->> 'enabled')::boolean AND NOT (st ->> 'can_enrich')::boolean,
    'sem organização: request => ' || v_noorg || ' (esperado 42501), status enabled/can_enrich = false: ' || st::text);

  -- Q: cota do mês esgotada — o pedido do usuário não enfileira (quota_exhausted) e a contagem não passa do limite (por último: mexe na cota)
  h := pg_temp._mk(v_org, 'T-P3-h-cota', 'https://exemplo-p3h.com.br');
  v_limit := public.get_org_resource_limit(v_org, 'lead_enrichment_monthly');
  INSERT INTO public.lead_enrichment_usage_monthly (org_id, month_start, count) VALUES (v_org, v_month, 0) ON CONFLICT DO NOTHING;
  UPDATE public.lead_enrichment_usage_monthly SET count = v_limit WHERE org_id = v_org AND month_start = v_month;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  r := public.request_lead_enrichment(ARRAY[h]);
  RESET ROLE;
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('Q', (r ->> 'enqueued')::int = 0 AND (r ->> 'quota_exhausted')::boolean AND cnt = v_limit
    AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = h),
    'cota do mês no limite: nada enfileirado, quota_exhausted, contagem não passa do limite: ' || r::text);
  UPDATE public.lead_enrichment_usage_monthly SET count = base WHERE org_id = v_org AND month_start = v_month;

  -- U5: anônimo
  SET LOCAL ROLE anon;
  BEGIN PERFORM public.request_lead_enrichment(ARRAY[f]);
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_anon_req := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL ' || v_state END; END;
  BEGIN PERFORM public.get_my_site_enrich_status();
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_anon_st := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL ' || v_state END; END;
  RESET ROLE;
  INSERT INTO _r VALUES ('U5a', split_part(v_anon_req, ' ', 1), 'anon executando request_lead_enrichment: ' || v_anon_req);
  INSERT INTO _r VALUES ('U5b', split_part(v_anon_st, ' ', 1), 'anon executando get_my_site_enrich_status: ' || v_anon_st);

  -- G3b: authenticated não chama as funções administrativas nem lê as tabelas (tudo 42501)
  s := '';
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  BEGIN PERFORM public.site_enrich_set_config(true); s := s || 'set_config-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'set_config-' || v_state || ' '; END IF; END;
  BEGIN PERFORM public.site_enrich_enabled_for(v_org); s := s || 'enabled_for-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'enabled_for-' || v_state || ' '; END IF; END;
  BEGIN PERFORM 1 FROM public.site_enrich_config; s := s || 'config-leu ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'config-' || v_state || ' '; END IF; END;
  BEGIN PERFORM 1 FROM public.site_enrich_config_events; s := s || 'eventos-leu ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'eventos-' || v_state || ' '; END IF; END;
  -- o enqueue interno recebe a organização por parâmetro: se o usuário o chamasse direto, enfileiraria para QUALQUER org
  BEGIN PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[]::uuid[]); s := s || 'enqueue-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'enqueue-' || v_state || ' '; END IF; END;
  -- o claim devolve o site (website) de qualquer organização para o worker: nunca pode ser chamável pelo usuário
  BEGIN PERFORM public.claim_lead_enrichment_requests(1); s := s || 'claim-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; IF v_state <> '42501' THEN s := s || 'claim-' || v_state || ' '; END IF; END;
  RESET ROLE;
  IF has_function_privilege('anon', 'public.has_permission(text)', 'EXECUTE') OR has_function_privilege('public', 'public.has_permission(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.api_profile_has_permission(text, jsonb, text)', 'EXECUTE') THEN
    s := s || 'permissao-acl-aberto ';
  END IF;
  INSERT INTO _r VALUES ('G3b', CASE WHEN s = '' THEN 'PASS' ELSE 'FAIL' END, 'authenticated nas funções administrativas e nas 2 tabelas (42501 em todas): ' || COALESCE(NULLIF(s, ''), 'tudo recusado'));
END $$;

-- ── Bloco 5 (608): trava de 24 h pela FILA e claim que não lê quem parou depois de enfileirado ──────────────────────────────────
-- Roda como o usuário de teste (authenticated) quando o caso é "o membro faz isso pela tela/API"; como superusuário quando é o worker.
CREATE FUNCTION pg_temp._req(p_ids uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  v_res := public.request_lead_enrichment(p_ids);
  RESET ROLE;
  RETURN v_res;
END $$;

DO $$
DECLARE
  v_org uuid;
  v_k uuid; v_t uuid; v_m uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid;
  r1 jsonb; r2 jsonb; r3 jsonb; r4 jsonb; r5 jsonb; r6 jsonb;
  w1 text; w2 text; w3 text; w4 text; w5 text;
BEGIN
  SELECT v INTO v_org FROM _ids WHERE k = 'org';
  DELETE FROM public.rate_limit_counters WHERE key LIKE 'enrich\_req%';   -- os blocos acima já gastaram o limite do minuto
  PERFORM public.site_enrich_set_config(true, now() - interval '1 day', '{}', true);

  -- B1: a burla das 24 h. O membro pede, o robô "lê", e o membro ZERA a marca do lead com um PATCH (a RLS de leads deixa) e pede de novo
  v_k := pg_temp._mk(v_org, 'T-P3-k-burla', 'https://exemplo-p3k.com.br');
  r1 := pg_temp._req(ARRAY[v_k]);
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id = v_k;
  UPDATE public.leads SET site_enriched_at = NULL, site_enriched_result = NULL WHERE id = v_k;
  r2 := pg_temp._req(ARRAY[v_k]);
  PERFORM pg_temp._rec('B1', (r1 ->> 'enqueued')::int = 1 AND (r2 ->> 'enqueued')::int = 0
    AND (SELECT count(*) FROM public.lead_enrichment_queue WHERE lead_id = v_k) = 1,
    'marca zerada pelo membro: a FILA ainda segura o lead por 24 h (1º pedido ' || r1::text || ', 2º ' || r2::text || ')');

  -- B2: leitura que TOCOU o site e foi encerrada (robots proíbe) também segura; mas falha NOSSA (worker_error) não tranca o lead
  v_t := pg_temp._mk(v_org, 'T-P3-t-robots', 'https://exemplo-p3t.com.br');
  v_m := pg_temp._mk(v_org, 'T-P3-m-falha-nossa', 'https://exemplo-p3m.com.br');
  r3 := pg_temp._req(ARRAY[v_t, v_m]);
  UPDATE public.lead_enrichment_queue SET status = 'skipped', completed_at = now(), result_reason = 'robots_disallow' WHERE lead_id = v_t;
  UPDATE public.lead_enrichment_queue SET status = 'skipped', completed_at = now(), result_reason = 'worker_error' WHERE lead_id = v_m;
  r4 := pg_temp._req(ARRAY[v_t, v_m]);
  PERFORM pg_temp._rec('B2', (r3 ->> 'enqueued')::int = 2 AND (r4 ->> 'enqueued')::int = 1
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = v_m AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = v_t AND status = 'pending'),
    'robots_disallow (site tocado) segura 24 h; worker_error (nada lido) não tranca o lead: ' || r4::text);

  -- B3: depois de 24 h a fila deixa de segurar (a linha antiga não conta)
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() - interval '25 hours', created_at = now() - interval '25 hours'
    WHERE lead_id = v_k;
  r5 := pg_temp._req(ARRAY[v_k]);
  PERFORM pg_temp._rec('B3', (r5 ->> 'enqueued')::int = 1, 'linha de 25 h atrás não segura mais o lead: ' || r5::text);

  -- C1: o worker (claim) não devolve o site de quem parou DEPOIS de enfileirado (descadastro de e-mail, de WhatsApp, pausa, descarte)
  c1 := pg_temp._mk(v_org, 'T-P3-c1-optout-email', 'https://exemplo-c1.com.br');
  c2 := pg_temp._mk(v_org, 'T-P3-c2-optout-wa', 'https://exemplo-c2.com.br');
  c3 := pg_temp._mk(v_org, 'T-P3-c3-pausa', 'https://exemplo-c3.com.br');
  c4 := pg_temp._mk(v_org, 'T-P3-c4-descartado', 'https://exemplo-c4.com.br');
  c5 := pg_temp._mk(v_org, 'T-P3-c5-normal', 'https://exemplo-c5.com.br');
  r6 := public.enqueue_lead_enrichment(v_org, ARRAY[c1, c2, c3, c4, c5]);
  UPDATE public.leads SET unsubscribed_email = true WHERE id = c1;
  UPDATE public.leads SET unsubscribed_whatsapp = true WHERE id = c2;
  UPDATE public.leads SET contact_pause_at = now() WHERE id = c3;
  UPDATE public.leads SET status = 'descartado' WHERE id = c4;
  CREATE TEMP TABLE _cl AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT website INTO w1 FROM _cl WHERE lead_id = c1; SELECT website INTO w2 FROM _cl WHERE lead_id = c2;
  SELECT website INTO w3 FROM _cl WHERE lead_id = c3; SELECT website INTO w4 FROM _cl WHERE lead_id = c4;
  SELECT website INTO w5 FROM _cl WHERE lead_id = c5;
  PERFORM pg_temp._rec('C1', (r6 ->> 'enqueued')::int = 5 AND (SELECT count(*) FROM _cl WHERE lead_id IN (c1, c2, c3, c4, c5)) = 5
    AND w1 IS NULL AND w2 IS NULL AND w3 IS NULL AND w4 IS NULL AND w5 = 'https://exemplo-c5.com.br',
    'claim devolve website NULL para descadastro de e-mail/WhatsApp, pausa e descarte, e o site normal intacto: ' || COALESCE(w5, 'NULL'));
  DROP TABLE _cl;
END $$;

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;
ROLLBACK;
