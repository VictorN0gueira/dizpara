-- ============================================================
-- Enriquecimento de leads pelo site (migration 605) — prova do banco
--   P1  anon/authenticated sem NENHUM privilégio nas 3 tabelas novas; service_role tem acesso
--   P2  as 5 funções novas: PUBLIC/anon/authenticated sem EXECUTE; service_role executa enqueue/claim/settle
--   P3  lead_social_url_ok: aceita só a forma canônica (host fixo, handle saneado, sem query)
--   Q1  plan_resource_limit: ramo novo + amostra de TODOS os ramos antigos (pega o CASE colado errado — CLAUDE.md)
--   Q2  get_org_resource_limit cai no limite do plano para o recurso novo
--   R1  grants de erase_lead_data e plan_resource_limit preservados pelo CREATE OR REPLACE
--   E1  enqueue: só entra lead elegível (site, não apagado, da org, fora da janela de 30 dias); cobra a cota
--   E2  enqueue repetido do mesmo lead NÃO cobra de novo (índice único parcial)
--   E3  janela de 30 dias barra; p_force fura a janela
--   E4  org sem pagamento em dia => payment_required
--   E5  cota esgotada => nada entra; E6 vaga parcial => entra só o que cabe
--   E7  lote vazio e lote acima de 500
--   E8  o filtro "já está na fila" vale ANTES do corte por vaga (id já enfileirado não ocupa a única vaga)
--   E9  descadastrado (e-mail/WhatsApp), pausado e descartado não são enfileirados nem gastam cota
--   C1  claim(1) devolve EXATAMENTE 1 linha (armadilha do LIMIT + SKIP LOCKED); attempts sobe; devolve o site do lead
--   C2  linha 'processing' presa há >2 min é reaproveitada (attempts sobe de novo)
--   C3  lead apagado por LGPD: o claim devolve website NULL
--   S1  settle(done): grava e-mail (email_source='website') e redes; resultado 'found'; cota NÃO é devolvida; log sem PII
--   S2  nunca sobrescreve dado existente
--   S3  dado ruim do site (e-mail inválido, javascript:, outro domínio) vira "nada achado", sem exceção
--   S4  settle(skipped) SEM tocar o site (plataforma, rede social, DNS...) devolve a vaga e marca o lead; S4b com o site tocado (robots) NÃO devolve
--   S5  retry volta para 'pending' com atraso; ao esgotar as tentativas vira 'failed' (vaga fica gasta: o site foi consultado)
--   S6  settle fora de 'processing' / outcome inválido => erro limpo; motivo com cara de dado pessoal é descartado
--   S7  lead apagado pelo erase_lead_data entre o claim e o settle => 'skipped/lead_gone' e a vaga volta
--   S8  o estorno vai para o mês em que a vaga foi cobrada (quota_month), não para o corrente
--   S9  tentativa velha de um worker lento é recusada (stale_attempt); a vigente fecha a linha
--   S10 lead que optou por sair entre o enfileiramento e a leitura: nada é gravado (vaga gasta: o site foi lido); S10b cada bloqueio sozinho
--   R2  payment_required/worker_error devolvem a vaga, worker_timeout não; nenhum marca o lead como tentado; L4 id inexistente não derruba o lote
--   S11 contato já presente em outro lead da org (contato de plataforma / mesma caixa) não é gravado de novo
--   C4  claim justo entre organizações (round-robin por org)
--   L1  erase_lead_data apaga as colunas novas; a linha pendente SOBREVIVE; L2 o worker a encerra e estorna; L3 DELETE do lead => lead_id NULL
--   W1  só o apply COM e-mail dispara gatilho `UPDATE OF email` (webhook lead.updated); redes sociais não
--   A1  authenticated NÃO executa enqueue/claim/settle nem lê as tabelas (42501)
--   A2  authenticated escreve URL canônica no lead, mas o CHECK barra javascript: e outro domínio (23514)
-- Usa SÓ a org da conta de teste (DizPara Admin) e uma outra org existente (só para provar isolamento). Tudo em BEGIN ... ROLLBACK.
-- Rodar: psql -At -v ON_ERROR_STOP=1 -f lead_site_enrichment_test.sql   (depois da migration 605 aplicada)
-- ============================================================
BEGIN;
CREATE TEMP TABLE _r (id text, status text, msg text);
CREATE TEMP TABLE _ids (k text PRIMARY KEY, v uuid);

-- 607: o enqueue exige o interruptor do banco ligado e com vigência cumprida. Aberto só DENTRO desta transação (ROLLBACK no fim): em produção
-- o interruptor continua como estava.
SELECT public.site_enrich_set_config(true, now() - interval '1 day', '{}', true) IS NOT NULL AS interruptor_aberto_na_transacao;

CREATE FUNCTION pg_temp._rec(p_id text, p_ok boolean, p_msg text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO _r VALUES (p_id, CASE WHEN p_ok IS TRUE THEN 'PASS' ELSE 'FAIL' END, p_msg) $$;

CREATE FUNCTION pg_temp._mk(p_org uuid, p_name text, p_website text) RETURNS uuid LANGUAGE sql AS
$$ INSERT INTO public.leads (org_id, name, website, source) VALUES (p_org, p_name, p_website, 'manual') RETURNING id $$;

-- settle com a tentativa ATUAL da linha (o worker passa a que reivindicou); os testes de tentativa velha chamam a função direto
CREATE FUNCTION pg_temp._st(p_queue uuid, p_outcome text, p_reason text DEFAULT NULL, p_contacts jsonb DEFAULT NULL,
  p_pages integer DEFAULT NULL, p_bytes integer DEFAULT NULL, p_ms integer DEFAULT NULL, p_retry integer DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS
$$ SELECT public.settle_lead_enrichment(p_queue, (SELECT attempts FROM public.lead_enrichment_queue WHERE id = p_queue),
                                        p_outcome, p_reason, p_contacts, p_pages, p_bytes, p_ms, p_retry) $$;

-- ── estático: privilégios, formato, limites ────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text; f text; ok boolean;
BEGIN
  ok := true;
  FOREACH t IN ARRAY ARRAY['lead_enrichment_usage_monthly', 'lead_enrichment_queue', 'lead_enrichment_usage_log'] LOOP
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') OR has_table_privilege('anon', 'public.' || t, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT') OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE') OR has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       OR NOT (has_table_privilege('service_role', 'public.' || t, 'SELECT') AND has_table_privilege('service_role', 'public.' || t, 'INSERT')
               AND has_table_privilege('service_role', 'public.' || t, 'UPDATE'))
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      ok := false;
    END IF;
  END LOOP;
  PERFORM pg_temp._rec('P1', ok, 'privilégios das 3 tabelas + RLS ligada');

  ok := true;
  FOREACH f IN ARRAY ARRAY[
    'public._log_lead_enrichment(uuid, uuid, text, text, integer, integer, integer, boolean, integer)',
    'public._apply_lead_site_contacts(uuid, uuid, jsonb)',
    'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)',
    'public.claim_lead_enrichment_requests(integer)',
    'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)',
    'public.erase_lead_data(uuid, uuid)'
  ] LOOP
    IF has_function_privilege('public', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      ok := false;
    END IF;
  END LOOP;
  IF NOT (has_function_privilege('service_role', 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)', 'EXECUTE')
      AND has_function_privilege('service_role', 'public.claim_lead_enrichment_requests(integer)', 'EXECUTE')
      AND has_function_privilege('service_role', 'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)', 'EXECUTE')) THEN
    ok := false;
  END IF;
  PERFORM pg_temp._rec('P2', ok, 'EXECUTE das 5 funções novas + erase_lead_data (3 roles fechadas, service_role nas 3 públicas do worker)');

  PERFORM pg_temp._rec('P3',
        public.lead_social_url_ok('instagram', 'https://www.instagram.com/loja.exemplo/')
    AND NOT public.lead_social_url_ok('instagram', 'https://www.instagram.com/../')
    AND NOT public.lead_social_url_ok('instagram', 'http://www.instagram.com/x/')
    AND NOT public.lead_social_url_ok('instagram', 'https://instagram.com/x/')
    AND NOT public.lead_social_url_ok('instagram', 'https://www.instagram.com/x')
    AND NOT public.lead_social_url_ok('instagram', 'https://www.instagram.com/x/?igsh=1')
    AND public.lead_social_url_ok('facebook', 'https://www.facebook.com/loja.exemplo')
    AND NOT public.lead_social_url_ok('facebook', 'https://www.facebook.com/ab')
    AND NOT public.lead_social_url_ok('facebook', 'https://www.facebook.com/.-_')
    AND public.lead_social_url_ok('linkedin', 'https://www.linkedin.com/company/acme-ltda/')
    AND NOT public.lead_social_url_ok('linkedin', 'https://www.linkedin.com/in/fulano/')
    AND public.lead_social_url_ok('whatsapp', 'https://wa.me/5511999998888')
    AND NOT public.lead_social_url_ok('whatsapp', 'https://wa.me/123')
    AND NOT public.lead_social_url_ok('whatsapp', 'https://wa.me/5511999998888?text=oi')
    AND NOT public.lead_social_url_ok('whatsapp', E'https://wa.me/5511999998888\n')
    AND NOT public.lead_social_url_ok('whatsapp', 'javascript:alert(1)')
    AND NOT public.lead_social_url_ok('outro', 'https://www.instagram.com/x/'),
    'formato canônico das URLs sociais');

  PERFORM pg_temp._rec('Q1',
        public.plan_resource_limit('basico', 'lead_enrichment_monthly') = 400
    AND public.plan_resource_limit('inicial', 'lead_enrichment_monthly') = 900
    AND public.plan_resource_limit('pro', 'lead_enrichment_monthly') = 2600
    AND public.plan_resource_limit('business', 'lead_enrichment_monthly') = 30000
    AND public.plan_resource_limit('desconhecido', 'lead_enrichment_monthly') = 0
    AND public.plan_resource_limit('inicial', 'email_configs') = 2 AND public.plan_resource_limit('basico', 'email_configs') = 1
    AND public.plan_resource_limit('pro', 'whatsapp_instances') = 5 AND public.plan_resource_limit('basico', 'whatsapp_instances') = 0
    AND public.plan_resource_limit('business', 'flow_automations') = 25 AND public.plan_resource_limit('pro', 'triggers') = 10
    AND public.plan_resource_limit('business', 'radar_monitors') = 9999 AND public.plan_resource_limit('inicial', 'campaign_schedules') = 3
    AND public.plan_resource_limit('pro', 'whatsapp_templates') = 30 AND public.plan_resource_limit('inicial', 'official_automations') = 2
    AND public.plan_resource_limit('pro', 'pipeline_followup_rules') = 3 AND public.plan_resource_limit('basico', 'pipeline_followup_volume_monthly') = 30
    AND public.plan_resource_limit('pro', 'automation_send_volume_monthly') = 3000 AND public.plan_resource_limit('business', 'flow_send_volume_monthly') = 10000
    AND public.plan_resource_limit('pro', 'api_tokens') = 5 AND public.plan_resource_limit('business', 'api_webhook_endpoints') = 25
    AND public.plan_resource_limit('pro', 'recurso_que_nao_existe') = 0,
    'ramo novo + amostra dos ramos antigos intactos');

  PERFORM pg_temp._rec('Q2',
    public.get_org_resource_limit((SELECT org_id FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2'), 'lead_enrichment_monthly')
      = public.plan_resource_limit((SELECT o.plan FROM public.organizations o JOIN public.profiles p ON p.org_id = o.id WHERE p.id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2'), 'lead_enrichment_monthly'),
    'get_org_resource_limit devolve o limite do plano');

  PERFORM pg_temp._rec('R1',
        NOT has_function_privilege('public', 'public.erase_lead_data(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.erase_lead_data(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.erase_lead_data(uuid,uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.erase_lead_data(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.plan_resource_limit(text,text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.plan_resource_limit(text,text)', 'EXECUTE'),
    'grants de erase_lead_data e plan_resource_limit iguais aos de antes da migration');
END $$;

-- ── fluxo: enfileirar, cota, claim, settle ────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  u     constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_org   uuid := (SELECT org_id FROM public.profiles WHERE id = u);
  v_other uuid := (SELECT id FROM public.organizations WHERE id <> (SELECT org_id FROM public.profiles WHERE id = u) ORDER BY created_at LIMIT 1);
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_lim   integer := public.get_org_resource_limit((SELECT org_id FROM public.profiles WHERE id = u), 'lead_enrichment_monthly');
  a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; g1 uuid; g2 uuid; h uuid; i uuid; j uuid; k uuid; n1 uuid; n2 uuid;
  qa uuid; qd uuid; qg1 uuid; qh uuid; qi uuid; qj uuid; qk uuid; qn1 uuid; qn2 uuid;
  m1 uuid; h2 uuid; i2 uuid; qh2 uuid; qi2 uuid; l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid; qx uuid; qy uuid; v_prev date; x2 integer;
  r jsonb; base integer; cnt integer; x integer; v_pay jsonb; v_pay_status text; v_row public.leads%ROWTYPE; v_q public.lead_enrichment_queue%ROWTYPE;
  v_state text;
BEGIN
  a  := pg_temp._mk(v_org, 'T-A', 'https://exemplo-a.com.br');
  b  := pg_temp._mk(v_org, 'T-B', NULL);
  c  := pg_temp._mk(v_org, 'T-C', '   ');
  d  := pg_temp._mk(v_org, 'T-D', 'https://exemplo-d.com.br');
  e  := pg_temp._mk(v_org, 'T-E', 'https://exemplo-e.com.br');
  f  := pg_temp._mk(v_other, 'T-F', 'https://exemplo-f.com.br');
  g1 := pg_temp._mk(v_org, 'T-G1', 'https://exemplo-g1.com.br');
  g2 := pg_temp._mk(v_org, 'T-G2', 'https://exemplo-g2.com.br');
  UPDATE public.leads SET site_enriched_at = now() - interval '3 days' WHERE id = d;   -- dentro da janela de 30 dias, fora do mínimo de 24 h da releitura forçada
  UPDATE public.leads SET lgpd_erased_at = now() WHERE id = e;
  INSERT INTO _ids VALUES ('a', a), ('d', d), ('org', v_org);

  SELECT COALESCE(max(count), 0) INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;

  -- E1
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a, b, c, d, e, f]);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id IN (a, b, c, d, e, f);
  PERFORM pg_temp._rec('E1', (r ->> 'enqueued')::int = 1 AND cnt = base + 1 AND x = 1
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = a),
    'só o lead elegível entra (sem site, site em branco, na janela, apagado e de outra org ficam de fora) e cobra 1: ' || r::text);

  -- E2
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a]);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('E2', (r ->> 'enqueued')::int = 0 AND cnt = base + 1, 'lead já na fila não entra de novo nem cobra: ' || r::text);

  -- E3
  r := public.enqueue_lead_enrichment(v_org, ARRAY[d]);
  x := (r ->> 'enqueued')::int;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[d], 0, true);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('E3', x = 0 AND (r ->> 'enqueued')::int = 1 AND cnt = base + 2, 'janela de 30 dias barra; p_force fura e cobra');

  -- E4: assinatura cancelada só dentro de um bloco desfeito
  v_pay := NULL; v_pay_status := NULL;
  BEGIN
    UPDATE public.subscriptions SET status = 'canceled' WHERE org_id = v_org;
    v_pay_status := public.check_subscription_active(v_org);
    v_pay := public.enqueue_lead_enrichment(v_org, ARRAY[g1]);
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'UT001';
  EXCEPTION WHEN SQLSTATE 'UT001' THEN NULL;
  END;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id = g1;
  PERFORM pg_temp._rec('E4', v_pay_status IS DISTINCT FROM 'ok' AND (v_pay ->> 'error') = 'payment_required' AND x = 0,
    'org sem pagamento em dia não enfileira (status=' || COALESCE(v_pay_status, 'null') || ', resp=' || COALESCE(v_pay::text, 'null') || ')');

  -- E5: cota esgotada
  UPDATE public.lead_enrichment_usage_monthly SET count = v_lim WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[g1]);
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id = g1;
  PERFORM pg_temp._rec('E5', (r ->> 'enqueued')::int = 0 AND (r ->> 'quota_exhausted')::boolean AND x = 0, 'cota esgotada não enfileira: ' || r::text);

  -- E6: cabe só um
  UPDATE public.lead_enrichment_usage_monthly SET count = v_lim - 1 WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[g1, g2]);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id IN (g1, g2);
  PERFORM pg_temp._rec('E6', (r ->> 'enqueued')::int = 1 AND cnt = v_lim AND x = 1, 'com 1 vaga entra só 1 e o contador fecha no teto: ' || r::text);
  UPDATE public.lead_enrichment_usage_monthly SET count = 10 WHERE org_id = v_org AND month_start = v_month;
  -- g1 ou g2 (o que não entrou) entra agora, para termos 3 linhas ativas: a, d e um G
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[g1, g2]);

  -- E7
  r := public.enqueue_lead_enrichment(v_org, ARRAY[]::uuid[]);
  x := (r ->> 'enqueued')::int;
  r := public.enqueue_lead_enrichment(v_org, (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 501)));
  PERFORM pg_temp._rec('E7', x = 0 AND (r ->> 'error') = 'batch_too_large', 'lote vazio e lote > 500');

  -- E8: o filtro de "já está na fila" vale ANTES do corte por vaga (com 1 vaga, um id já enfileirado não pode ocupá-la)
  m1 := pg_temp._mk(v_org, 'T-M1', 'https://exemplo-m1.com.br');
  UPDATE public.lead_enrichment_usage_monthly SET count = v_lim - 1 WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a, m1]);
  PERFORM pg_temp._rec('E8', (r ->> 'enqueued')::int = 1 AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = m1),
    'com 1 vaga e o 1º id já na fila, o 2º (novo) entra: ' || r::text);
  UPDATE public.lead_enrichment_usage_monthly SET count = 10 WHERE org_id = v_org AND month_start = v_month;

  -- E9: quem pediu para parar / está em pausa / foi descartado não é enfileirado (nem gasta cota)
  l1 := pg_temp._mk(v_org, 'T-OPT1', 'https://exemplo-opt1.com.br');
  l2 := pg_temp._mk(v_org, 'T-OPT2', 'https://exemplo-opt2.com.br');
  l3 := pg_temp._mk(v_org, 'T-OPT3', 'https://exemplo-opt3.com.br');
  l4 := pg_temp._mk(v_org, 'T-OPT4', 'https://exemplo-opt4.com.br');
  UPDATE public.leads SET unsubscribed_email = true WHERE id = l1;
  UPDATE public.leads SET unsubscribed_whatsapp = true WHERE id = l2;
  UPDATE public.leads SET contact_pause_at = now() WHERE id = l3;
  UPDATE public.leads SET status = 'descartado' WHERE id = l4;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[l1, l2, l3, l4]);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('E9', (r ->> 'enqueued')::int = 0 AND cnt = base, 'descadastrado (e-mail e WhatsApp), pausado e descartado ficam de fora: ' || r::text);

  -- C1: o claim de 1 devolve 1, mesmo com várias pendentes
  SELECT count(*) INTO x FROM public.claim_lead_enrichment_requests(1);
  PERFORM pg_temp._rec('C1a', x = 1, 'claim(1) devolve exatamente 1 linha');
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE org_id = v_org AND status = 'processing' AND attempts = 1;
  PERFORM pg_temp._rec('C1b', x >= 3 AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE org_id = v_org AND status = 'pending'),
    'as pendentes viram processing com attempts=1 (' || x || ' linhas)');
  SELECT q.id INTO qa FROM public.lead_enrichment_queue q WHERE q.lead_id = a AND q.status = 'processing';
  SELECT q.id INTO qd FROM public.lead_enrichment_queue q WHERE q.lead_id = d AND q.status = 'processing';
  SELECT q.id, q.lead_id INTO qg1, g1 FROM public.lead_enrichment_queue q WHERE q.lead_id IN (g1, g2) AND q.status = 'processing' LIMIT 1;
  PERFORM pg_temp._rec('C1c', qa IS NOT NULL AND qd IS NOT NULL AND qg1 IS NOT NULL, 'as 3 linhas do teste estão em processing');

  -- C2: processing preso é reaproveitado, attempts sobe
  UPDATE public.lead_enrichment_queue SET claimed_at = now() - interval '3 minutes' WHERE id = qa;
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT count(*) INTO x FROM _claimed WHERE queue_id = qa AND attempts = 2 AND website = 'https://exemplo-a.com.br';
  SELECT count(*) INTO cnt FROM _claimed WHERE queue_id IN (qd, qg1);
  PERFORM pg_temp._rec('C2', x = 1 AND cnt = 0, 'processing preso volta com attempts=2 e o site do lead; os frescos não');

  -- C3: lead apagado => website NULL
  h := pg_temp._mk(v_org, 'T-H', 'https://exemplo-h.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[h]);
  UPDATE public.leads SET lgpd_erased_at = now() WHERE id = h;
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qh FROM _claimed WHERE lead_id = h AND website IS NULL;
  PERFORM pg_temp._rec('C3', qh IS NOT NULL, 'claim de lead apagado devolve website NULL');

  -- S1: done aplica tudo e não devolve a cota
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qa, 'done', NULL,
        jsonb_build_object('email', 'Contato@Exemplo-A.com.br', 'instagram', 'https://www.instagram.com/exemplo_a/', 'facebook', 'https://www.facebook.com/exemploa',
                           'linkedin', 'https://www.linkedin.com/company/exemplo-a/', 'whatsapp', 'https://wa.me/5511999998888'), 2, 1234, 800);
  SELECT * INTO v_row FROM public.leads WHERE id = a;
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('S1a', v_row.email = 'contato@exemplo-a.com.br' AND v_row.email_source = 'website'
    AND v_row.instagram_url = 'https://www.instagram.com/exemplo_a/' AND v_row.facebook_url = 'https://www.facebook.com/exemploa'
    AND v_row.linkedin_url = 'https://www.linkedin.com/company/exemplo-a/' AND v_row.whatsapp_link = 'https://wa.me/5511999998888'
    AND v_row.site_enriched_result = 'found' AND v_row.site_enriched_at IS NOT NULL AND cnt = base,
    'done grava e-mail (minúsculo, origem website) e as 4 redes; resultado found; cota mantida: ' || r::text);
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qa;
  PERFORM pg_temp._rec('S1b', v_q.status = 'done' AND v_q.completed_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_usage_log WHERE lead_id = a AND outcome = 'done' AND email_found AND socials_found = 4 AND pages = 2 AND bytes = 1234 AND duration_ms = 800),
    'fila concluída e log com contagens (sem dado pessoal)');

  -- S2: nunca sobrescreve
  UPDATE public.leads SET email = 'dono@exemplo-d.com.br', email_source = 'manual', instagram_url = 'https://www.instagram.com/original/' WHERE id = d;
  r := pg_temp._st(qd, 'done', NULL,
        jsonb_build_object('email', 'outro@exemplo-d.com.br', 'instagram', 'https://www.instagram.com/outro/', 'linkedin', 'https://www.linkedin.com/company/exemplo-d/'));
  SELECT * INTO v_row FROM public.leads WHERE id = d;
  PERFORM pg_temp._rec('S2', v_row.email = 'dono@exemplo-d.com.br' AND v_row.email_source = 'manual'
    AND v_row.instagram_url = 'https://www.instagram.com/original/' AND v_row.linkedin_url = 'https://www.linkedin.com/company/exemplo-d/',
    'e-mail e Instagram já existentes ficam; só o LinkedIn vazio é preenchido: ' || r::text);

  -- S3: dado ruim
  BEGIN
    r := pg_temp._st(qg1, 'done', NULL,
          jsonb_build_object('email', 'nao-e-email', 'instagram', 'javascript:alert(1)', 'facebook', 'https://evil.example/x', 'linkedin', 'https://www.linkedin.com/in/fulano/', 'whatsapp', 'https://wa.me/12'));
    v_state := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_state := 'exceção ' || SQLSTATE;
  END;
  SELECT * INTO v_row FROM public.leads WHERE id = g1;
  PERFORM pg_temp._rec('S3', v_state = 'ok' AND v_row.email IS NULL AND v_row.instagram_url IS NULL AND v_row.facebook_url IS NULL
    AND v_row.linkedin_url IS NULL AND v_row.whatsapp_link IS NULL AND v_row.site_enriched_result = 'empty',
    'dado ruim vira "nada achado" (' || v_state || ')');

  -- S4: skipped SEM contato com o site de terceiro (rede social, plataforma, DNS, URL inválida...) devolve a vaga
  i := pg_temp._mk(v_org, 'T-I', 'https://exemplo-i.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[i]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qi FROM _claimed WHERE lead_id = i;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qi, 'skipped', 'platform_site');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = i;
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qi;
  PERFORM pg_temp._rec('S4', cnt = base - 1 AND v_q.status = 'skipped' AND v_q.result_reason = 'platform_site'
    AND v_row.site_enriched_result = 'skipped' AND v_row.site_enriched_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_usage_log WHERE lead_id = i AND outcome = 'skipped' AND reason = 'platform_site'),
    'skipped sem tocar o site devolve 1 vaga, marca o lead e registra o motivo');

  -- S4b: skipped DEPOIS de pedir o site (robots, 4xx, TLS...) NÃO devolve: estornar tudo abriria sondagem grátis de sites alheios
  i2 := pg_temp._mk(v_org, 'T-I2', 'https://exemplo-i2.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[i2]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qi2 FROM _claimed WHERE lead_id = i2;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qi2, 'skipped', 'robots_disallow');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = i2;
  PERFORM pg_temp._rec('S4b', cnt = base AND v_row.site_enriched_result = 'skipped', 'robots_disallow mantém a vaga gasta (o site foi consultado)');

  -- S5: retry
  j := pg_temp._mk(v_org, 'T-J', 'https://exemplo-j.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[j]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qj FROM _claimed WHERE lead_id = j;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qj, 'retry', 'timeout', NULL, NULL, NULL, NULL, 60);
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qj;
  SELECT count(*) INTO x FROM public.claim_lead_enrichment_requests(20) WHERE lead_id = j;
  PERFORM pg_temp._rec('S5a', v_q.status = 'pending' AND v_q.next_attempt_at > now() AND v_q.attempts = 1 AND x = 0,
    'retry volta para pending com atraso e o claim não a devolve antes da hora');
  UPDATE public.lead_enrichment_queue SET next_attempt_at = now() - interval '1 second' WHERE id = qj;
  SELECT count(*) INTO x FROM public.claim_lead_enrichment_requests(20) WHERE lead_id = j AND attempts = 2;
  r := pg_temp._st(qj, 'retry', 'timeout');
  UPDATE public.lead_enrichment_queue SET next_attempt_at = now() - interval '1 second' WHERE id = qj;
  SELECT count(*) INTO cnt FROM public.claim_lead_enrichment_requests(20) WHERE lead_id = j AND attempts = 3;
  r := pg_temp._st(qj, 'retry', 'timeout');
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qj;
  SELECT * INTO v_row FROM public.leads WHERE id = j;
  SELECT count INTO x2 FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  -- timeout/5xx esgotados: o site foi consultado, então a vaga continua gasta (x2 = base, que foi lido antes dos retries)
  PERFORM pg_temp._rec('S5b', x = 1 AND cnt = 1 AND v_q.status = 'failed' AND v_q.result_reason = 'timeout' AND v_row.site_enriched_result = 'failed'
    AND (r ->> 'status') = 'failed' AND x2 = base, 'na 3ª tentativa o retry vira failed e a vaga fica gasta (' || r::text || ')');

  -- S6
  r := pg_temp._st(qa, 'done');
  PERFORM pg_temp._rec('S6a', (r ->> 'error') = 'not_processing' AND NOT (r ->> 'ok')::boolean, 'settle de linha já concluída é recusado limpo');
  r := pg_temp._st(qa, 'qualquer');
  PERFORM pg_temp._rec('S6b', (r ->> 'error') = 'bad_outcome', 'outcome inválido é recusado limpo');
  k := pg_temp._mk(v_org, 'T-K', 'https://exemplo-k.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[k]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qk FROM _claimed WHERE lead_id = k;
  r := pg_temp._st(qk, 'skipped', 'fulano@exemplo.com');
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qk;
  PERFORM pg_temp._rec('S6c', v_q.status = 'skipped' AND v_q.result_reason IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_usage_log WHERE reason LIKE '%@%'), 'motivo com cara de e-mail é descartado (sem PII na fila nem no log)');

  -- S7: lead apagado de verdade (erase_lead_data) entre o claim e o settle
  h2 := pg_temp._mk(v_org, 'T-H2', 'https://exemplo-h2.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[h2]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qh2 FROM _claimed WHERE lead_id = h2;
  PERFORM public.erase_lead_data(h2, v_org);
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qh2, 'done', NULL, jsonb_build_object('email', 'x@exemplo-h2.com.br'));
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = h2;
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qh2;
  PERFORM pg_temp._rec('S7', (r ->> 'status') = 'skipped' AND v_q.result_reason = 'lead_gone' AND cnt = base AND v_row.email IS NULL,
    'lead apagado pelo erase_lead_data DEPOIS da leitura vira skipped/lead_gone, nada é gravado e a vaga fica gasta (o site foi lido)');

  -- S8: o estorno vai para o MÊS em que a vaga foi cobrada (a linha guarda quota_month), não para o mês corrente
  v_prev := (v_month - interval '1 month')::date;
  l5 := pg_temp._mk(v_org, 'T-S8', 'https://exemplo-s8.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l5]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qx FROM _claimed WHERE lead_id = l5;
  UPDATE public.lead_enrichment_queue SET quota_month = v_prev WHERE id = qx;
  INSERT INTO public.lead_enrichment_usage_monthly (org_id, month_start, count) VALUES (v_org, v_prev, 5) ON CONFLICT (org_id, month_start) DO UPDATE SET count = 5;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qx, 'skipped', 'social_site');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT count INTO x2 FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_prev;
  PERFORM pg_temp._rec('S8', x2 = 4 AND cnt = base, 'a vaga volta ao mês anterior (5 -> 4) e o mês corrente não muda');

  -- S9: worker lento (tentativa velha) não fecha a linha que outro worker reivindicou de novo
  l1 := pg_temp._mk(v_org, 'T-S9', 'https://exemplo-s9.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l1]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qy FROM _claimed WHERE lead_id = l1;
  UPDATE public.lead_enrichment_queue SET claimed_at = now() - interval '3 minutes' WHERE id = qy;
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  r := public.settle_lead_enrichment(qy, 1, 'skipped', 'social_site');
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qy;
  PERFORM pg_temp._rec('S9a', (r ->> 'error') = 'stale_attempt' AND v_q.status = 'processing' AND v_q.attempts = 2, 'tentativa 1 recusada (stale_attempt); a linha segue em processing: ' || r::text);
  r := public.settle_lead_enrichment(qy, 2, 'skipped', 'social_site');
  PERFORM pg_temp._rec('S9b', (r ->> 'ok')::boolean AND (r ->> 'status') = 'skipped', 'a tentativa vigente (2) fecha a linha');

  -- S10: o lead optou por sair entre o enfileiramento e a leitura: nada é gravado, a vaga volta
  l2 := pg_temp._mk(v_org, 'T-S10', 'https://exemplo-s10.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l2]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qx FROM _claimed WHERE lead_id = l2;
  UPDATE public.leads SET unsubscribed_whatsapp = true WHERE id = l2;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := pg_temp._st(qx, 'done', NULL, jsonb_build_object('email', 'contato@exemplo-s10.com.br', 'instagram', 'https://www.instagram.com/s10/'));
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = l2;
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qx;
  PERFORM pg_temp._rec('S10', v_q.result_reason = 'lead_opted_out' AND v_row.email IS NULL AND v_row.instagram_url IS NULL AND cnt = base,
    'lead que pediu para parar (WhatsApp) não ganha e-mail/rede; a vaga fica gasta (o site foi lido): ' || r::text);

  -- S10b: o mesmo para descadastro de e-mail, pausa de contato e status descartado (cada um tem de bloquear sozinho)
  FOREACH v_state IN ARRAY ARRAY['unsubscribed_email', 'contact_pause_at', 'descartado'] LOOP
    l4 := pg_temp._mk(v_org, 'T-S10-' || v_state, 'https://exemplo-s10-' || replace(v_state, '_', '') || '.com.br');
    PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l4]);
    DROP TABLE _claimed;
    CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
    SELECT queue_id INTO qx FROM _claimed WHERE lead_id = l4;
    IF v_state = 'unsubscribed_email' THEN UPDATE public.leads SET unsubscribed_email = true WHERE id = l4;
    ELSIF v_state = 'contact_pause_at' THEN UPDATE public.leads SET contact_pause_at = now() WHERE id = l4;
    ELSE UPDATE public.leads SET status = 'descartado' WHERE id = l4;
    END IF;
    r := pg_temp._st(qx, 'done', NULL, jsonb_build_object('email', 'contato@exemplo-s10b.com.br'));
    SELECT * INTO v_row FROM public.leads WHERE id = l4;
    SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qx;
    PERFORM pg_temp._rec('S10b-' || v_state, v_q.result_reason = 'lead_opted_out' AND v_row.email IS NULL, 'bloqueia sozinho: ' || r::text);
  END LOOP;

  -- S11: contato que já está em outro lead da org não é gravado (contato de plataforma / mesma caixa duas vezes)
  l3 := pg_temp._mk(v_org, 'T-S11A', 'https://exemplo-s11a.com.br');
  UPDATE public.leads SET email = 'sac@plataforma-s11.com.br', email_source = 'manual', instagram_url = 'https://www.instagram.com/plataforma_s11/' WHERE id = l3;
  l4 := pg_temp._mk(v_org, 'T-S11B', 'https://exemplo-s11b.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l4]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qx FROM _claimed WHERE lead_id = l4;
  r := pg_temp._st(qx, 'done', NULL, jsonb_build_object('email', 'SAC@plataforma-s11.com.br', 'instagram', 'https://www.instagram.com/plataforma_s11/',
                                                        'facebook', 'https://www.facebook.com/lojaexemploS11'));
  SELECT * INTO v_row FROM public.leads WHERE id = l4;
  SELECT * INTO v_q FROM public.lead_enrichment_queue WHERE id = qx;
  PERFORM pg_temp._rec('S11', v_row.email IS NULL AND v_row.instagram_url IS NULL AND v_row.facebook_url = 'https://www.facebook.com/lojaexemploS11'
    AND v_row.site_enriched_result = 'found' AND v_q.status = 'done' AND v_q.result_reason = 'contact_in_org'
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_usage_log WHERE lead_id = l4 AND outcome = 'done' AND reason = 'contact_in_org'),
    'e-mail e Instagram já presentes em outro lead da org são descartados (motivo contact_in_org visível); o que é novo entra: ' || r::text);

  -- C4: justiça entre organizações — a 1ª linha de CADA org vem antes da 2ª de qualquer uma (FIFO global deixaria a org A segurar a B)
  l1 := pg_temp._mk(v_org, 'T-C4A1', 'https://exemplo-c4a1.com.br');
  l2 := pg_temp._mk(v_org, 'T-C4A2', 'https://exemplo-c4a2.com.br');
  l3 := pg_temp._mk(v_org, 'T-C4A3', 'https://exemplo-c4a3.com.br');
  INSERT INTO public.lead_enrichment_queue (org_id, lead_id, quota_month, created_at) VALUES
    (v_org, l1, v_month, now() - interval '3 minutes'), (v_org, l2, v_month, now() - interval '2 minutes'), (v_org, l3, v_month, now() - interval '1 minute'),
    (v_other, f, v_month, now());
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(2);
  SELECT count(DISTINCT org_id) INTO x FROM _claimed WHERE lead_id IN (l1, l2, l3, f);
  PERFORM pg_temp._rec('C4', x = 2, 'claim(2) com 3 linhas da org A (mais antigas) e 1 da org B devolve uma de cada, não duas da A');
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id IN (l1, l2, l3, f);

  -- L1: erase_lead_data
  n1 := pg_temp._mk(v_org, 'T-N1', 'https://exemplo-n1.com.br');
  UPDATE public.leads SET instagram_url = 'https://www.instagram.com/n1/', facebook_url = 'https://www.facebook.com/n1page',
    linkedin_url = 'https://www.linkedin.com/company/n1/', whatsapp_link = 'https://wa.me/5511988887777', site_enriched_at = now() - interval '3 days', site_enriched_result = 'found' WHERE id = n1;
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[n1], 0, true);
  r := public.erase_lead_data(n1, v_org);
  SELECT * INTO v_row FROM public.leads WHERE id = n1;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id = n1 AND status = 'pending';
  PERFORM pg_temp._rec('L1', (r ->> 'ok')::boolean AND v_row.instagram_url IS NULL AND v_row.facebook_url IS NULL AND v_row.linkedin_url IS NULL
    AND v_row.whatsapp_link IS NULL AND v_row.site_enriched_at IS NULL AND v_row.site_enriched_result IS NULL AND v_row.website IS NULL
    AND v_row.lgpd_erased_at IS NOT NULL AND x = 1, 'erase_lead_data apaga as colunas novas; a linha pendente SOBREVIVE (o worker a encerra e estorna): ' || r::text);

  -- L2: a linha pendente do lead apagado é encerrada pelo caminho normal (claim devolve website NULL -> skipped/no_website) e a vaga volta
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qx FROM _claimed WHERE lead_id = n1 AND website IS NULL;
  r := pg_temp._st(qx, 'skipped', 'no_website');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = n1;
  PERFORM pg_temp._rec('L2', qx IS NOT NULL AND cnt = base - 1 AND v_row.site_enriched_at IS NULL, 'lead apagado: a vaga volta e o lead anonimizado não ganha marca de leitura');

  -- L3: excluir o lead (DELETE físico) com linha pendente: a fila NÃO tem FK, a linha sobrevive; o claim devolve website NULL (LEFT JOIN),
  -- o worker encerra como skipped/no_website e a vaga volta (nenhum site foi lido)
  l5 := pg_temp._mk(v_org, 'T-L3', 'https://exemplo-l3.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l5]);
  DELETE FROM public.leads WHERE id = l5;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id = l5 AND status = 'pending';
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qy FROM _claimed WHERE lead_id = l5 AND website IS NULL;
  r := pg_temp._st(qy, 'skipped', 'no_website');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('L3', x = 1 AND qy IS NOT NULL AND cnt = base - 1, 'lead excluído: a linha sobrevive, o claim devolve website NULL, é encerrada e a vaga volta');

  -- L4: o enqueue com id que não existe mais (lead excluído no meio) não derruba o lote (sem FK, sem 23503)
  r := public.enqueue_lead_enrichment(v_org, ARRAY[l5, gen_random_uuid()]);
  PERFORM pg_temp._rec('L4', (r ->> 'ok')::boolean AND (r ->> 'enqueued')::int = 0, 'ids inexistentes/excluídos são ignorados sem derrubar o lote: ' || r::text);

  -- R2: motivos "nossos" (pagamento, worker) devolvem a vaga; worker_timeout NÃO (as tentativas tocaram o site); nenhum dos três marca o lead
  FOREACH v_state IN ARRAY ARRAY['payment_required', 'worker_error', 'worker_timeout'] LOOP
    l4 := pg_temp._mk(v_org, 'T-R2-' || v_state, 'https://exemplo-r2-' || replace(v_state, '_', '') || '.com.br');
    PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[l4]);
    DROP TABLE _claimed;
    CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
    SELECT queue_id INTO qx FROM _claimed WHERE lead_id = l4;
    SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
    r := pg_temp._st(qx, CASE WHEN v_state = 'worker_timeout' THEN 'failed' ELSE 'skipped' END, v_state);
    SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
    SELECT * INTO v_row FROM public.leads WHERE id = l4;
    PERFORM pg_temp._rec('R2-' || v_state, cnt = base - CASE WHEN v_state = 'worker_timeout' THEN 0 ELSE 1 END AND v_row.site_enriched_at IS NULL,
      'vaga ' || CASE WHEN v_state = 'worker_timeout' THEN 'fica gasta' ELSE 'volta' END || ' e o lead NÃO é marcado como tentado');
  END LOOP;

  -- W1: gatilho UPDATE OF email só dispara quando o e-mail é gravado
  CREATE TEMP TABLE _trg (n integer);
  INSERT INTO _trg VALUES (0);
  CREATE FUNCTION public._test_email_trg() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN UPDATE _trg SET n = n + 1; RETURN NEW; END $f$;
  CREATE TRIGGER _test_email_trg AFTER UPDATE OF email ON public.leads FOR EACH ROW EXECUTE FUNCTION public._test_email_trg();
  n1 := pg_temp._mk(v_org, 'T-W1', 'https://exemplo-w1.com.br');
  n2 := pg_temp._mk(v_org, 'T-W2', 'https://exemplo-w2.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[n1, n2]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qn1 FROM _claimed WHERE lead_id = n1;
  SELECT queue_id INTO qn2 FROM _claimed WHERE lead_id = n2;
  PERFORM pg_temp._st(qn1, 'done', NULL, jsonb_build_object('instagram', 'https://www.instagram.com/w1/'));
  SELECT n INTO x FROM _trg;
  PERFORM pg_temp._st(qn2, 'done', NULL, jsonb_build_object('email', 'w2@exemplo-w2.com.br'));
  SELECT n INTO cnt FROM _trg;
  PERFORM pg_temp._rec('W1', x = 0 AND cnt = 1, 'redes sociais não disparam o gatilho de e-mail (' || x || '), o e-mail dispara uma vez (' || cnt || ')');
  DROP TRIGGER _test_email_trg ON public.leads;
  DROP FUNCTION public._test_email_trg();
END $$;

-- ── authenticated: nada de executar nem ler; CHECK barra URL fora do formato ────────────────────────────────────────────────────────
DO $$
DECLARE
  u constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_org uuid; v_lead uuid;
  v_enq text; v_claim text; v_settle text; v_read text; v_ok text; v_js text; v_dom text; v_state text; n integer;
BEGIN
  SELECT v INTO v_org FROM _ids WHERE k = 'org';
  SELECT v INTO v_lead FROM _ids WHERE k = 'a';
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);

  BEGIN PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[v_lead]); v_enq := 'FAIL executou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_enq := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  BEGIN PERFORM * FROM public.claim_lead_enrichment_requests(1); v_claim := 'FAIL executou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_claim := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  BEGIN PERFORM public.settle_lead_enrichment(gen_random_uuid(), 1, 'skipped'); v_settle := 'FAIL executou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_settle := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  BEGIN PERFORM 1 FROM public.lead_enrichment_queue LIMIT 1; v_read := 'FAIL leu a fila';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_read := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;

  -- A2: URL canônica passa (e o RLS deixa a conta de teste escrever); javascript: e outro domínio caem no CHECK
  BEGIN
    UPDATE public.leads SET instagram_url = 'https://www.instagram.com/escrita_do_usuario/' WHERE id = v_lead AND instagram_url IS NOT NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    v_ok := CASE WHEN n = 1 THEN 'PASS' ELSE 'FAIL linhas=' || n END;
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_ok := 'FAIL ' || v_state; END;
  BEGIN UPDATE public.leads SET whatsapp_link = 'javascript:alert(1)' WHERE id = v_lead; v_js := 'FAIL aceitou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_js := CASE WHEN v_state = '23514' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  BEGIN UPDATE public.leads SET instagram_url = 'https://evil.example/x/' WHERE id = v_lead; v_dom := 'FAIL aceitou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; v_dom := CASE WHEN v_state = '23514' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  RESET ROLE;

  INSERT INTO _r VALUES ('A1a', split_part(v_enq, ' ', 1), 'enqueue como authenticated: ' || v_enq);
  INSERT INTO _r VALUES ('A1b', split_part(v_claim, ' ', 1), 'claim como authenticated: ' || v_claim);
  INSERT INTO _r VALUES ('A1c', split_part(v_settle, ' ', 1), 'settle como authenticated: ' || v_settle);
  INSERT INTO _r VALUES ('A1d', split_part(v_read, ' ', 1), 'SELECT na fila como authenticated: ' || v_read);
  INSERT INTO _r VALUES ('A2a', split_part(v_ok, ' ', 1), 'URL canônica escrita pelo usuário: ' || v_ok);
  INSERT INTO _r VALUES ('A2b', split_part(v_js, ' ', 1), 'javascript: barrado pelo CHECK: ' || v_js);
  INSERT INTO _r VALUES ('A2c', split_part(v_dom, ' ', 1), 'outro domínio barrado pelo CHECK: ' || v_dom);
END $$;

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;
ROLLBACK;
