-- ============================================================
-- Lista de domínios bloqueados do enriquecimento pelo site (migration 606) — prova do banco
--   N1  normalização: esquema, www, porta, credenciais, caminho, consulta, ponto final, maiúsculas; inválido => NULL
--   M1  casamento: o domínio e os subdomínios; NUNCA meuexemplo.com.br, exemplo.com.br.outro.com, nem o sufixo público
--   M2  site NULL/vazio/sem ponto não casa (e não dá erro)
--   A1  site_enrich_block_domain: normaliza, é idempotente, recusa inválido/sufixo público/motivo inválido, conta os leads afetados
--   A2  site_enrich_unblock_domain remove; desbloquear o inexistente não dá erro
--   A3  authenticated não bloqueia nem lê a lista (42501)
--   E1  enqueue: lead de site bloqueado (inclusive subdomínio) NÃO entra e NÃO gasta cota; o resto do lote entra
--   E2  desbloquear devolve a elegibilidade (o mesmo lead entra)
--   C1  claim: linha enfileirada ANTES do bloqueio sai com website NULL; o worker a encerra skipped/no_website e a vaga volta
--   C2  claim de lead não bloqueado continua devolvendo o site
--   P1  anon/authenticated sem acesso à tabela e às 4 funções novas; service_role executa
--   P2  enqueue/claim/settle mantêm o ACL (CREATE OR REPLACE) e não ganharam sobrecarga
--   T1  a tabela recusa sufixo público e nome inválido (CHECK 23514)
--   N2  normalização espelha o `new URL` do worker: CR/LF/tab, "\", "//host", "http:///host", "\@", maiúsculas; Unicode/%-host => NULL (o worker consulta o punycode)
--   S1  sufixos públicos (.br de categoria, estado.gov.br, go.jp, me.uk, plataformas de sites) são recusados pela função e pelo CHECK; domínio comum passa
--   H1  domínio que casa com mais de 20 hosts distintos só é bloqueado com p_force; matching_leads/matching_hosts contam entre organizações
--   V1  trilha de eventos: bloqueio, desbloqueio e repetição (sem evento duplicado); desbloquear o inexistente não grava
--   F1  enqueue com p_force => true continua respeitando o bloqueio
--   C3  bloqueio feito por engano e desfeito: o lead NÃO fica trancado por 30 dias (no_website/domain_blocked não marcam o lead)
--   R3  settle(domain_blocked) devolve a vaga e não marca o lead
--   A4  authenticated não executa nenhuma das 5 funções novas nem lê as 2 tabelas
-- Usa SÓ a org da conta de teste (DizPara Admin). Tudo em BEGIN ... ROLLBACK.
-- Rodar: psql -At -v ON_ERROR_STOP=1 -f site_enrich_blocklist_test.sql   (depois das migrations 605 e 606 aplicadas)
-- ============================================================
BEGIN;
CREATE TEMP TABLE _r (id text, status text, msg text);

-- 607: o enqueue exige o interruptor do banco ligado e com vigência cumprida. Aberto só DENTRO desta transação (ROLLBACK no fim).
SELECT public.site_enrich_set_config(true, now() - interval '1 day', '{}', true) IS NOT NULL AS interruptor_aberto_na_transacao;

CREATE FUNCTION pg_temp._rec(p_id text, p_ok boolean, p_msg text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO _r VALUES (p_id, CASE WHEN p_ok IS TRUE THEN 'PASS' ELSE 'FAIL' END, p_msg) $$;

CREATE FUNCTION pg_temp._mk(p_org uuid, p_name text, p_website text) RETURNS uuid LANGUAGE sql AS
$$ INSERT INTO public.leads (org_id, name, website, source) VALUES (p_org, p_name, p_website, 'manual') RETURNING id $$;

DO $$
DECLARE
  u     constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_org uuid := (SELECT org_id FROM public.profiles WHERE id = u);
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_other uuid := (SELECT id FROM public.organizations WHERE id <> (SELECT org_id FROM public.profiles WHERE id = '55d5c7d9-c499-4f2a-90e8-f91317190eb2') ORDER BY created_at LIMIT 1);
  a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; g uuid; qd uuid;
  r jsonb; base integer; cnt integer; x integer; v_state text; qa uuid; ok boolean; fn text; role_name text; w text; v_check boolean; s text; st text; i integer;
  v_row public.leads%ROWTYPE;
BEGIN
  -- N1: normalização
  PERFORM pg_temp._rec('N1',
        public.site_enrich_normalize_domain('https://WWW.Exemplo.com.br:8080/contato?x=1#topo') = 'exemplo.com.br'
    AND public.site_enrich_normalize_domain('user:senha@exemplo.com.br') = 'exemplo.com.br'
    AND public.site_enrich_normalize_domain('EXEMPLO.com.br.') = 'exemplo.com.br'
    AND public.site_enrich_normalize_domain('  http://loja.exemplo.com.br/x  ') = 'loja.exemplo.com.br'
    AND public.site_enrich_normalize_domain('exemplo.com') = 'exemplo.com'
    AND public.site_enrich_normalize_domain('xn--exemplo-9ya.com.br') = 'xn--exemplo-9ya.com.br'
    AND public.site_enrich_normalize_domain('') IS NULL AND public.site_enrich_normalize_domain(NULL) IS NULL
    AND public.site_enrich_normalize_domain('semponto') IS NULL AND public.site_enrich_normalize_domain('a b.com') IS NULL
    AND public.site_enrich_normalize_domain('-exemplo.com') IS NULL AND public.site_enrich_normalize_domain('exemplo..com') IS NULL
    AND public.site_enrich_normalize_domain('https://') IS NULL,
    'normaliza esquema/www/porta/credenciais/caminho; inválido vira NULL');

  -- N2: o que o `new URL` do worker normaliza para o MESMO host precisa cair no mesmo domínio aqui (CRLF de CSV, barra invertida, etc.)
  PERFORM pg_temp._rec('N2',
        public.site_enrich_normalize_domain(E'exemplo-teste.com.br\r\n') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain(E'\texemplo-teste.com.br') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain(E'exemplo-\r\nteste.com.br') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('exemplo-teste.com.br\contato') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('exemplo-teste.com.br\@x.com') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('//exemplo-teste.com.br') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('/exemplo-teste.com.br/x') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('http:///exemplo-teste.com.br') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('HTTPS://user@WWW.Exemplo-Teste.com.br:443/') = 'exemplo-teste.com.br'
    AND public.site_enrich_normalize_domain('café.com.br') IS NULL
    AND public.site_enrich_normalize_domain('exemplo%2ecom') IS NULL,
    'CR/LF/tab, barra invertida, //host, http:///host, credenciais; Unicode e %-host viram NULL');

  -- S1: sufixos públicos
  ok := true;
  FOREACH s IN ARRAY ARRAY['com.br', 'org.br', 'blog.br', 'eti.br', 'adv.br', 'tv.br', 'sp.gov.br', 'rj.leg.br', 'go.jp', 'me.uk', 'ltd.uk', 'gouv.fr',
                           'blogspot.com', 'wixsite.com', 'github.io', 'myshopify.com'] LOOP
    IF NOT public.site_enrich_is_public_suffix(s) OR (public.site_enrich_block_domain(s) ->> 'error') IS DISTINCT FROM 'public_suffix' THEN
      ok := false;
      v_state := s;
    END IF;
  END LOOP;
  PERFORM pg_temp._rec('S1a', ok AND NOT EXISTS (SELECT 1 FROM public.site_enrich_blocked_domains WHERE domain IN ('com.br', 'blog.br', 'sp.gov.br', 'wixsite.com')),
    'sufixos públicos recusados pela função e nada gravado' || CASE WHEN ok THEN '' ELSE ' (falhou em ' || v_state || ')' END);
  PERFORM pg_temp._rec('S1b',
        NOT public.site_enrich_is_public_suffix('exemplo.com.br') AND NOT public.site_enrich_is_public_suffix('minhaloja.wixsite.com')
    AND NOT public.site_enrich_is_public_suffix('loja.com') AND NOT public.site_enrich_is_public_suffix('meusite.blog.br'),
    'domínio de empresa (inclusive subdomínio de plataforma) NÃO é sufixo público');
  v_state := 'sem erro';
  BEGIN INSERT INTO public.site_enrich_blocked_domains (domain) VALUES ('blog.br'); EXCEPTION WHEN check_violation THEN v_state := 'check'; END;
  PERFORM pg_temp._rec('S1c', v_state = 'check', 'o CHECK da tabela também recusa o sufixo público (mesma função)');

  -- A1: bloquear
  r := public.site_enrich_block_domain('https://www.Exemplo-Teste.com.br/contato');
  a := pg_temp._mk(v_org, 'T-BL-a', 'https://www.exemplo-teste.com.br');
  b := pg_temp._mk(v_org, 'T-BL-b', 'http://loja.exemplo-teste.com.br/produtos');
  c := pg_temp._mk(v_org, 'T-BL-c', 'https://meuexemplo-teste.com.br');
  d := pg_temp._mk(v_org, 'T-BL-d', 'https://exemplo-teste.com.br.outro.com');
  e := pg_temp._mk(v_org, 'T-BL-e', 'https://livre.com.br');
  PERFORM pg_temp._rec('A1a', (r ->> 'ok')::boolean AND (r ->> 'domain') = 'exemplo-teste.com.br' AND (r ->> 'added')::boolean, 'bloqueio normaliza o domínio digitado: ' || r::text);
  r := public.site_enrich_block_domain('exemplo-teste.com.br');
  SELECT count(*) INTO x FROM public.site_enrich_blocked_domains WHERE domain = 'exemplo-teste.com.br';
  PERFORM pg_temp._rec('A1b', (r ->> 'ok')::boolean AND NOT (r ->> 'added')::boolean AND x = 1 AND (r ->> 'matching_leads')::int >= 2, 'repetir é idempotente e conta os leads afetados: ' || r::text);
  PERFORM pg_temp._rec('A1c',
        (public.site_enrich_block_domain('com.br') ->> 'error') = 'public_suffix'
    AND (public.site_enrich_block_domain('org.br') ->> 'error') = 'public_suffix'
    AND (public.site_enrich_block_domain('semponto') ->> 'error') = 'invalid_domain'
    AND (public.site_enrich_block_domain('') ->> 'error') = 'invalid_domain'
    AND (public.site_enrich_block_domain('outro-exemplo.com.br', 'qualquer') ->> 'error') = 'invalid_reason'
    AND (public.site_enrich_block_domain('outro-exemplo.com.br', NULL) ->> 'error') = 'invalid_reason'
    AND NOT EXISTS (SELECT 1 FROM public.site_enrich_blocked_domains WHERE domain IN ('com.br', 'org.br', 'outro-exemplo.com.br')),
    'sufixo público, domínio inválido e motivo inválido são recusados sem gravar nada');

  -- H1: domínio com muitos hosts distintos (rede de segurança contra um sufixo público que a lista não conheça) + contagem entre organizações
  FOR i IN 1..22 LOOP
    PERFORM pg_temp._mk(v_org, 'T-BL-h' || i, 'https://filial' || i || '.rede-teste.com.br');
  END LOOP;
  PERFORM pg_temp._mk(v_other, 'T-BL-h-outra-org', 'https://www.rede-teste.com.br/contato');
  r := public.site_enrich_block_domain('rede-teste.com.br');
  PERFORM pg_temp._rec('H1a', NOT (r ->> 'ok')::boolean AND (r ->> 'error') = 'too_many_hosts' AND (r ->> 'matching_hosts')::int = 23 AND (r ->> 'matching_leads')::int = 23
    AND NOT EXISTS (SELECT 1 FROM public.site_enrich_blocked_domains WHERE domain = 'rede-teste.com.br'),
    'mais de 20 hosts distintos: recusa sem gravar e conta os leads das 2 organizações: ' || r::text);
  r := public.site_enrich_block_domain('rede-teste.com.br', 'owner_request', true);
  PERFORM pg_temp._rec('H1b', (r ->> 'ok')::boolean AND (r ->> 'added')::boolean AND public._site_enrich_blocked('https://filial7.rede-teste.com.br'), 'com p_force => true o bloqueio é gravado: ' || r::text);
  PERFORM public.site_enrich_unblock_domain('rede-teste.com.br');

  -- M1/M2: casamento
  PERFORM pg_temp._rec('M1',
        public._site_enrich_blocked('https://www.exemplo-teste.com.br/x')
    AND public._site_enrich_blocked('exemplo-teste.com.br')
    AND public._site_enrich_blocked('http://loja.exemplo-teste.com.br')
    AND public._site_enrich_blocked('https://a.b.exemplo-teste.com.br:8443/p?q=1')
    AND NOT public._site_enrich_blocked('https://meuexemplo-teste.com.br')
    AND NOT public._site_enrich_blocked('https://exemplo-teste.com.br.outro.com')
    AND NOT public._site_enrich_blocked('https://com.br')
    AND NOT public._site_enrich_blocked('https://livre.com.br'),
    'domínio e subdomínios casam; meuexemplo, sufixo trocado e o resto não');
  PERFORM pg_temp._rec('M2', NOT public._site_enrich_blocked(NULL) AND NOT public._site_enrich_blocked('') AND NOT public._site_enrich_blocked('semponto') AND NOT public._site_enrich_blocked('   '),
    'site nulo/vazio/inválido não casa e não dá erro');

  -- E1: enqueue
  SELECT COALESCE(max(count), 0) INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a, b, c, d, e]);
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT count(*) INTO x FROM public.lead_enrichment_queue WHERE lead_id IN (a, b);
  PERFORM pg_temp._rec('E1', (r ->> 'enqueued')::int = 3 AND cnt = base + 3 AND x = 0
    AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = c) AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = d) AND EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE lead_id = e),
    'domínio e subdomínio bloqueados ficam de fora (sem cota); os outros 3 entram: ' || r::text);
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id IN (c, d, e);

  -- F1: p_force => true (botão "Enriquecer agora" da Fase 3) NÃO fura o bloqueio
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a, b], 0, true);
  PERFORM pg_temp._rec('F1', (r ->> 'enqueued')::int = 0, 'enqueue com p_force => true continua respeitando o bloqueio: ' || r::text);

  -- A2/E2: desbloquear
  r := public.site_enrich_unblock_domain('https://WWW.exemplo-teste.com.br');
  PERFORM pg_temp._rec('A2a', (r ->> 'ok')::boolean AND (r ->> 'removed')::boolean AND NOT public._site_enrich_blocked('https://www.exemplo-teste.com.br'), 'desbloquear remove: ' || r::text);
  r := public.site_enrich_unblock_domain('nunca-bloqueado.com.br');
  PERFORM pg_temp._rec('A2b', (r ->> 'ok')::boolean AND NOT (r ->> 'removed')::boolean AND (public.site_enrich_unblock_domain('lixo') ->> 'error') = 'invalid_domain', 'desbloquear o inexistente não dá erro; entrada inválida é recusada');
  -- V1: trilha de eventos (bloqueio gravado 1x apesar da repetição; 1 desbloqueio; nada para o inexistente)
  PERFORM pg_temp._rec('V1',
        (SELECT count(*) FROM public.site_enrich_blocklist_events WHERE domain = 'exemplo-teste.com.br' AND action = 'block') = 1
    AND (SELECT count(*) FROM public.site_enrich_blocklist_events WHERE domain = 'exemplo-teste.com.br' AND action = 'unblock') = 1
    AND (SELECT count(*) FROM public.site_enrich_blocklist_events WHERE domain = 'nunca-bloqueado.com.br') = 0
    AND (SELECT reason FROM public.site_enrich_blocklist_events WHERE domain = 'exemplo-teste.com.br' AND action = 'block') = 'owner_request',
    'bloqueio e desbloqueio deixam 1 evento cada; repetir e desbloquear o inexistente não deixam nada');
  r := public.enqueue_lead_enrichment(v_org, ARRAY[a, b]);
  PERFORM pg_temp._rec('E2', (r ->> 'enqueued')::int = 2, 'depois de desbloquear os mesmos leads entram: ' || r::text);

  -- C1: bloqueio DEPOIS do enfileiramento: a linha pendente sai com website NULL e o worker a encerra com a vaga devolvida
  PERFORM public.site_enrich_block_domain('exemplo-teste.com.br');
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id IN (a);
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qa FROM _claimed WHERE lead_id = b AND website IS NULL;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := public.settle_lead_enrichment(qa, (SELECT attempts FROM public.lead_enrichment_queue WHERE id = qa), 'skipped', 'no_website');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  PERFORM pg_temp._rec('C1', qa IS NOT NULL AND (r ->> 'status') = 'skipped' AND cnt = base - 1, 'linha pendente de domínio bloqueado: website NULL, skipped e vaga devolvida: ' || r::text);

  -- C3: bloqueio feito por engano e DESFEITO: o lead não pode ter ficado trancado por 30 dias (no_website não marca o lead como tentado)
  SELECT * INTO v_row FROM public.leads WHERE id = b;
  PERFORM public.site_enrich_unblock_domain('exemplo-teste.com.br');
  r := public.enqueue_lead_enrichment(v_org, ARRAY[b]);
  PERFORM pg_temp._rec('C3', v_row.site_enriched_at IS NULL AND (r ->> 'enqueued')::int = 1,
    'depois de desbloquear, o lead que o claim encerrou como no_website volta a ser elegível (nada de 30 dias trancado): ' || r::text);
  PERFORM public.site_enrich_block_domain('exemplo-teste.com.br');
  UPDATE public.lead_enrichment_queue SET status = 'done', completed_at = now() WHERE lead_id = b;

  -- R3: o motivo do worker (domain_blocked) devolve a vaga e não marca o lead
  g := pg_temp._mk(v_org, 'T-BL-g', 'https://livre-r3.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[g]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT queue_id INTO qd FROM _claimed WHERE lead_id = g;
  SELECT count INTO base FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  r := public.settle_lead_enrichment(qd, (SELECT attempts FROM public.lead_enrichment_queue WHERE id = qd), 'skipped', 'domain_blocked');
  SELECT count INTO cnt FROM public.lead_enrichment_usage_monthly WHERE org_id = v_org AND month_start = v_month;
  SELECT * INTO v_row FROM public.leads WHERE id = g;
  PERFORM pg_temp._rec('R3', (r ->> 'status') = 'skipped' AND cnt = base - 1 AND v_row.site_enriched_at IS NULL, 'domain_blocked: vaga volta e o lead não é marcado: ' || r::text);

  -- C2: lead livre continua devolvendo o site
  f := pg_temp._mk(v_org, 'T-BL-f', 'https://livre-c2.com.br');
  PERFORM public.enqueue_lead_enrichment(v_org, ARRAY[f]);
  DROP TABLE _claimed;
  CREATE TEMP TABLE _claimed AS SELECT * FROM public.claim_lead_enrichment_requests(20);
  SELECT count(*) INTO x FROM _claimed WHERE lead_id = f AND website = 'https://livre-c2.com.br';
  PERFORM pg_temp._rec('C2', x = 1, 'o claim de um lead não bloqueado devolve o site');

  -- T1: o CHECK da tabela
  v_state := 'sem erro'; v_check := false;
  BEGIN INSERT INTO public.site_enrich_blocked_domains (domain) VALUES ('com.br'); EXCEPTION WHEN check_violation THEN v_state := 'check'; END;
  BEGIN INSERT INTO public.site_enrich_blocked_domains (domain) VALUES ('Nome Inválido.com'); EXCEPTION WHEN check_violation THEN v_check := true; END;
  PERFORM pg_temp._rec('T1', v_state = 'check' AND v_check, 'a tabela recusa sufixo público e nome inválido (23514)');

  -- P2: ACL de enqueue/claim/settle e nenhuma sobrecarga
  ok := true;
  FOREACH fn IN ARRAY ARRAY['public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)', 'public.claim_lead_enrichment_requests(integer)',
                            'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)'] LOOP
    IF has_function_privilege('public', fn, 'EXECUTE') OR has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE')
       OR NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN ok := false; END IF;
  END LOOP;
  SELECT count(*) INTO x FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('enqueue_lead_enrichment', 'claim_lead_enrichment_requests', 'settle_lead_enrichment');
  PERFORM pg_temp._rec('P2', ok AND x = 3, 'enqueue/claim/settle mantêm o ACL e continuam com 1 assinatura cada');

  -- P1: privilégios das peças novas
  ok := true;
  FOREACH fn IN ARRAY ARRAY['public.site_enrich_is_public_suffix(text)', 'public.site_enrich_normalize_domain(text)', 'public._site_enrich_blocked(text)',
                            'public.site_enrich_block_domain(text, text, boolean)', 'public.site_enrich_unblock_domain(text)'] LOOP
    FOREACH role_name IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
      IF has_function_privilege(role_name, fn, 'EXECUTE') THEN ok := false; END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN ok := false; END IF;
  END LOOP;
  FOREACH fn IN ARRAY ARRAY['public.site_enrich_blocked_domains', 'public.site_enrich_blocklist_events'] LOOP
    IF has_table_privilege('anon', fn, 'SELECT') OR has_table_privilege('authenticated', fn, 'SELECT') OR has_table_privilege('authenticated', fn, 'INSERT')
       OR has_table_privilege('authenticated', fn, 'UPDATE') OR has_table_privilege('authenticated', fn, 'DELETE')
       OR NOT has_table_privilege('service_role', fn, 'INSERT') OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = fn::regclass) THEN ok := false; END IF;
  END LOOP;
  -- a trilha só acrescenta: nem service_role atualiza ou apaga
  IF has_table_privilege('service_role', 'public.site_enrich_blocklist_events', 'UPDATE') OR has_table_privilege('service_role', 'public.site_enrich_blocklist_events', 'DELETE') THEN ok := false; END IF;
  PERFORM pg_temp._rec('P1', ok, '2 tabelas e 5 funções: só service_role; RLS ligada; a trilha de eventos só acrescenta');

  -- A3: authenticated não bloqueia nem lê a lista (42501). Resultados em variáveis; só gravados em _r depois do RESET ROLE.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  BEGIN PERFORM public.site_enrich_block_domain('qualquer.com.br'); w := 'FAIL executou';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; w := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' ' || v_state; END;
  v_state := NULL;
  BEGIN PERFORM 1 FROM public.site_enrich_blocked_domains LIMIT 1;
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE; END;
  -- A4: as outras 4 funções e a tabela de eventos, EXECUTANDO como authenticated (não só checagem estática de ACL)
  s := '';
  BEGIN PERFORM public.site_enrich_unblock_domain('qualquer.com.br'); s := s || 'unblock-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE; IF st <> '42501' THEN s := s || 'unblock-' || st || ' '; END IF; END;
  BEGIN PERFORM public._site_enrich_blocked('qualquer.com.br'); s := s || 'blocked-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE; IF st <> '42501' THEN s := s || 'blocked-' || st || ' '; END IF; END;
  BEGIN PERFORM public.site_enrich_normalize_domain('qualquer.com.br'); s := s || 'normalize-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE; IF st <> '42501' THEN s := s || 'normalize-' || st || ' '; END IF; END;
  BEGIN PERFORM public.site_enrich_is_public_suffix('qualquer.com.br'); s := s || 'suffix-executou ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE; IF st <> '42501' THEN s := s || 'suffix-' || st || ' '; END IF; END;
  BEGIN PERFORM 1 FROM public.site_enrich_blocklist_events LIMIT 1; s := s || 'eventos-leu ';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE; IF st <> '42501' THEN s := s || 'eventos-' || st || ' '; END IF; END;
  RESET ROLE;
  INSERT INTO _r VALUES ('A3a', split_part(w, ' ', 1), 'authenticated chamando site_enrich_block_domain: ' || w);
  INSERT INTO _r VALUES ('A3b', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'authenticated lendo a lista: ' || COALESCE(v_state, 'leu'));
  INSERT INTO _r VALUES ('A4', CASE WHEN s = '' THEN 'PASS' ELSE 'FAIL' END, 'authenticated nas outras 4 funções e na tabela de eventos (42501 em todas): ' || COALESCE(NULLIF(s, ''), 'tudo recusado'));
END $$;

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;
ROLLBACK;
