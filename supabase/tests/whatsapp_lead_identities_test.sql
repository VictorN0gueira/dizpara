-- ============================================================
-- BSUID — lead_whatsapp_identities + whatsapp_messages sem telefone + erase_lead_data
-- Cobre as migrations 602 e 603 (plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md, Task 7).
--
-- O que prova (tudo como o papel REAL, nunca só como superusuário):
--   P   privilégios: ninguém além de service_role escreve (nem por coluna); anon/PUBLIC nem lê; authenticated lê SÓ POR COLUNA e
--       NUNCA bsuid/parent_bsuid (revisão da Task 30: o BSUID não chega ao navegador por imposição do banco);
--       EXECUTE de erase_lead_data continua só do service_role (nem PUBLIC, nem anon, nem authenticated)
--   B   authenticated: SELECT bsuid / parent_bsuid / * => 42501; SELECT username, lead_id => ok
--   G   trigger lead_whatsapp_identities_guard: identidade de OUTRA org (org_id != org do lead) => 23514; lead ANONIMIZADO => 23514
--   X   erase_lead_data cruzado (lead da org B pedido pela org E) => ok:false e nada da org B muda; lead SEM identidades =>
--       identity_messages_deleted = 0 e mensagens sem relação intactas
--   D   exclusão de org inteira (DELETE FROM organizations) com identidades e mensagem só-BSUID: o cascade funciona e nenhuma FK
--       nova bloqueia
--   S   RLS de whatsapp_messages para mensagem só-BSUID (lead_id NULL): owner vê, member NÃO vê
--   R1  owner NÃO-admin vê a identidade de um lead da PRÓPRIA org
--   R2  owner NÃO vê identidade de OUTRA org
--   R3  owner NÃO vê uma identidade com org_id da própria org apontando para lead de OUTRA org (a policy exige
--       que o lead seja visível sob a RLS de `leads` -- não é só olhar org_id)
--   R5  member da org: a identidade é visível SE E SOMENTE SE o lead é visível sob a RLS de `leads` (hoje
--       `leads_member_read_write` deixa o member ler TODOS os leads da org, então ele vê a identidade; a policy herda
--       essa regra sem duplicar papéis -- se a RLS de leads mudar, a identidade acompanha); R6 member não vê outra org
--   R4  admin de plataforma lê tudo (comportamento DOCUMENTADO da policy, igual às demais tabelas de coexistência)
--   W1-W3 owner (authenticated) não consegue INSERT / UPDATE / DELETE (42501); W4 anon nem lê (42501)
--   C1  service_role grava; (org_id, bsuid) duplicado => 23505; BSUID curto / linked_via inválido => 23514
--   M1  whatsapp_messages sem telefone E sem BSUID => 23514 (CHECK whatsapp_messages_contact_present_check)
--   M2  sem telefone, COM BSUID => aceito (a capacidade nova)
--   M3  COM telefone e sem BSUID => aceito (o comportamento de sempre NÃO mudou)
--   M4  BSUID curto demais => 23514
--   E   erase_lead_data: apaga as identidades do lead, as mensagens por lead_id (comportamento antigo) E as mensagens
--       que só carregam o BSUID (lead_id NULL, inclusive pelo BSUID PAI); NÃO toca vizinho, outra org nem mensagem
--       sem relação; anonimiza o lead; segunda chamada => "já foi apagado"; authenticated/anon não executam
--
-- ATENÇÃO (lição deste próprio teste): a conta de teste 55d5c7d9… (org "DizPara Admin") é ADMIN DE PLATAFORMA, então
-- NÃO serve para provar isolamento entre orgs -- a policy a deixa ler tudo de propósito. Por isso o isolamento (R1-R3,
-- R5-R6) usa usuários EFÊMEROS não-admin criados na transação; a conta de teste só entra no R4.
--
-- Self-contido: orgs, usuários, leads e mensagens são efêmeros (nada na org real, para não acionar automações/webhooks
-- dela). Tudo dentro de BEGIN ... ROLLBACK (nunca COMMIT). Saída: linhas "PASS|FAIL|SKIP id mensagem" e o resumo.
-- Rodar: psql -At -v ON_ERROR_STOP=1 -f whatsapp_lead_identities_test.sql
-- Para testar as migrations ANTES de aplicar: abra BEGIN;, cole 602 e 603 e depois este arquivo a partir do
-- primeiro `CREATE TEMP TABLE` (o ROLLBACK dele desfaz tudo) -- ver supabase/tests/README.md.
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (id text, status text, msg text);
CREATE TEMP TABLE _fx (k text PRIMARY KEY, v text);

-- ── Fixtures (superusuário; gatilhos desligados SÓ aqui, para não acionar automações/cotas/webhooks) ──────────────────────
SET LOCAL session_replication_role = replica;

DO $$
DECLARE
  v_org_x  uuid;   -- org efêmera X: onde vivem os usuários não-admin do teste de RLS
  v_lead_x uuid;
  v_u_owner  uuid := gen_random_uuid();
  v_u_member uuid := gen_random_uuid();
  v_org_b  uuid;   -- org efêmera B: "outra org"
  v_lead_b uuid;
  v_org_e  uuid;   -- org efêmera E: cenário do erase_lead_data
  v_lead_e1 uuid;  -- lead que será apagado
  v_lead_e2 uuid;  -- vizinho (não pode ser tocado)
  v_lead_e3 uuid;  -- lead SEM identidades (erase não pode apagar mensagem nenhuma por BSUID)
  v_org_d  uuid;   -- org efêmera D: exclusão de org inteira
  v_lead_d uuid;
  v_lead_x_erased uuid; -- lead JÁ anonimizado da org X (guarda do trigger)
BEGIN
  INSERT INTO public.organizations (name, slug, plan) VALUES ('__test_bsuid_x__', '__test-bsuid-x-' || gen_random_uuid()::text, 'business') RETURNING id INTO v_org_x;
  INSERT INTO public.organizations (name, slug, plan) VALUES ('__test_bsuid_b__', '__test-bsuid-b-' || gen_random_uuid()::text, 'business') RETURNING id INTO v_org_b;
  INSERT INTO public.organizations (name, slug, plan) VALUES ('__test_bsuid_e__', '__test-bsuid-e-' || gen_random_uuid()::text, 'business') RETURNING id INTO v_org_e;

  -- Usuários efêmeros NÃO-admin (auth.users só exige id; profiles exige id e org_id)
  INSERT INTO auth.users (id) VALUES (v_u_owner), (v_u_member);
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_u_owner, v_org_x, 'owner'), (v_u_member, v_org_x, 'member');

  INSERT INTO public.leads (org_id, name) VALUES (v_org_x, '__bsuid_lead_x__') RETURNING id INTO v_lead_x;
  INSERT INTO public.leads (org_id, name) VALUES (v_org_b, '__bsuid_lead_b__') RETURNING id INTO v_lead_b;
  INSERT INTO public.leads (org_id, name, phone) VALUES (v_org_e, '__bsuid_lead_e1__', '5500000000001') RETURNING id INTO v_lead_e1;
  INSERT INTO public.leads (org_id, name, phone) VALUES (v_org_e, '__bsuid_lead_e2__', '5500000000002') RETURNING id INTO v_lead_e2;
  INSERT INTO public.leads (org_id, name, phone) VALUES (v_org_e, '__bsuid_lead_e3__', '5500000000007') RETURNING id INTO v_lead_e3;
  INSERT INTO public.organizations (name, slug, plan) VALUES ('__test_bsuid_d__', '__test-bsuid-d-' || gen_random_uuid()::text, 'business') RETURNING id INTO v_org_d;
  INSERT INTO public.leads (org_id, name, phone) VALUES (v_org_d, '__bsuid_lead_d__', '5500000000008') RETURNING id INTO v_lead_d;
  INSERT INTO public.leads (org_id, name, lgpd_erased_at) VALUES (v_org_x, '__bsuid_lead_x_erased__', now()) RETURNING id INTO v_lead_x_erased;

  -- Identidades para o teste de RLS (R1-R6)
  -- O `username` é o MARCADOR de cada linha: como authenticated NÃO lê `bsuid`, os testes filtram por username.
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, parent_bsuid, username, linked_via) VALUES (v_org_x, v_lead_x, 'US.TESTRLS0001', 'US.ENT.TESTRLSPAR01', 'rls-x', 'inbound');
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, username, linked_via) VALUES (v_org_b, v_lead_b, 'US.TESTRLS0002', 'rls-b', 'inbound');
  -- Forjada: org_id da org X, mas o lead é da org B (invisível para os usuários da org X sob a RLS de leads)
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, username, linked_via) VALUES (v_org_x, v_lead_b, 'US.TESTRLS0003', 'rls-forged', 'inbound');
  -- Org D: identidade + mensagem só-BSUID (lead_id NULL) para o teste de exclusão de org inteira
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_d, v_lead_d, 'US.TESTORGD0001', 'inbound');
  INSERT INTO public.whatsapp_messages (org_id, lead_id, phone, contact_bsuid, direction, body) VALUES (v_org_d, NULL, NULL, 'US.TESTORGD0001', 'inbound', 'mD');
  -- Org X: mensagem só-BSUID, sem lead (RLS: owner vê, member não)
  INSERT INTO public.whatsapp_messages (org_id, lead_id, phone, contact_bsuid, direction, body) VALUES (v_org_x, NULL, NULL, 'US.TESTRLS0001', 'inbound', 'mX');

  -- Cenário do erase_lead_data (org E): 2 identidades do lead E1 (uma com BSUID pai, uma antiga) + 1 do vizinho E2
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, parent_bsuid, username, linked_via)
    VALUES (v_org_e, v_lead_e1, 'US.TESTBSUID0001', 'US.ENT.TESTPARENT01', 'usuario_teste', 'inbound');
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via, superseded_at)
    VALUES (v_org_e, v_lead_e1, 'US.TESTBSUID0002', 'user_id_update', now());
  INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via)
    VALUES (v_org_e, v_lead_e2, 'US.TESTBSUID0099', 'inbound');

  -- m1 por lead_id (apagada pelo DELETE ANTIGO) | m2 sem lead, só BSUID do E1 | m3 sem lead, telefone + BSUID PAI do E1
  -- m4 sem lead, BSUID do vizinho (sobrevive) | m5 mensagem do vizinho (sobrevive) | m6 sem lead e sem relação (sobrevive)
  -- m7 OUTRA org com o MESMO BSUID do E1 (sobrevive: o erase é por org)
  INSERT INTO public.whatsapp_messages (org_id, lead_id, phone, contact_bsuid, contact_parent_bsuid, direction, body) VALUES
    (v_org_e, v_lead_e1, '5500000000001', NULL, NULL, 'inbound', 'm1'),
    (v_org_e, NULL, NULL, 'US.TESTBSUID0001', NULL, 'inbound', 'm2'),
    (v_org_e, NULL, '5500000000003', NULL, 'US.ENT.TESTPARENT01', 'inbound', 'm3'),
    (v_org_e, NULL, NULL, 'US.TESTBSUID0099', NULL, 'inbound', 'm4'),
    (v_org_e, v_lead_e2, '5500000000002', NULL, NULL, 'inbound', 'm5'),
    (v_org_e, NULL, '5500000000006', NULL, NULL, 'inbound', 'm6'),
    (v_org_b, NULL, NULL, 'US.TESTBSUID0001', NULL, 'inbound', 'm7');

  INSERT INTO _fx VALUES ('org_x', v_org_x::text), ('lead_x', v_lead_x::text), ('u_owner', v_u_owner::text), ('u_member', v_u_member::text),
                         ('org_b', v_org_b::text), ('lead_b', v_lead_b::text),
                         ('org_e', v_org_e::text), ('lead_e1', v_lead_e1::text), ('lead_e2', v_lead_e2::text), ('lead_e3', v_lead_e3::text),
                         ('org_d', v_org_d::text), ('lead_d', v_lead_d::text), ('lead_x_erased', v_lead_x_erased::text);
END $$;

SET LOCAL session_replication_role = origin;
-- As tabelas temporárias do teste precisam ser graváveis também quando o papel é trocado dentro dos blocos.
GRANT ALL ON _r, _fx TO PUBLIC;

-- ── P: privilégios (matriz) ────────────────────────────────────────────────────────────────────────────────────────────────
INSERT INTO _r
SELECT 'P1', CASE WHEN NOT (
         coalesce(bool_or(has_any_column_privilege(r, 'public.lead_whatsapp_identities', p)) FILTER (WHERE p IN ('INSERT','UPDATE','REFERENCES')), false)
         OR coalesce(bool_or(has_table_privilege(r, 'public.lead_whatsapp_identities', p)) FILTER (WHERE p IN ('DELETE','TRUNCATE','TRIGGER')), false)
       ) THEN 'PASS' ELSE 'FAIL' END,
       'ninguém além de service_role escreve na tabela, nem por coluna (PUBLIC/anon/authenticated sem INSERT/UPDATE/REFERENCES/DELETE/TRUNCATE/TRIGGER)'
FROM unnest(ARRAY['public','anon','authenticated']) r, unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p;
INSERT INTO _r SELECT 'P2',
  CASE WHEN NOT has_any_column_privilege('anon','public.lead_whatsapp_identities','SELECT')
        AND NOT has_any_column_privilege('public','public.lead_whatsapp_identities','SELECT')
        AND NOT has_table_privilege('authenticated','public.lead_whatsapp_identities','SELECT')
        AND NOT has_column_privilege('authenticated','public.lead_whatsapp_identities','bsuid','SELECT')
        AND NOT has_column_privilege('authenticated','public.lead_whatsapp_identities','parent_bsuid','SELECT')
        AND has_column_privilege('authenticated','public.lead_whatsapp_identities','username','SELECT')
        AND has_column_privilege('authenticated','public.lead_whatsapp_identities','lead_id','SELECT')
        AND has_column_privilege('authenticated','public.lead_whatsapp_identities','org_id','SELECT')
        AND has_table_privilege('service_role','public.lead_whatsapp_identities','INSERT')
        AND has_table_privilege('service_role','public.lead_whatsapp_identities','UPDATE') THEN 'PASS' ELSE 'FAIL' END,
  'anon/PUBLIC não leem nada; authenticated lê SÓ por coluna e NUNCA bsuid/parent_bsuid; service_role grava';
INSERT INTO _r SELECT 'P3',
  CASE WHEN NOT has_function_privilege('public','public.erase_lead_data(uuid,uuid)','EXECUTE')
        AND NOT has_function_privilege('anon','public.erase_lead_data(uuid,uuid)','EXECUTE')
        AND NOT has_function_privilege('authenticated','public.erase_lead_data(uuid,uuid)','EXECUTE')
        AND has_function_privilege('service_role','public.erase_lead_data(uuid,uuid)','EXECUTE') THEN 'PASS' ELSE 'FAIL' END,
  'EXECUTE de erase_lead_data: só service_role (nem PUBLIC, nem anon, nem authenticated)';
INSERT INTO _r SELECT 'P4',
  CASE WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.lead_whatsapp_identities'::regclass) THEN 'PASS' ELSE 'FAIL' END,
  'RLS ligada em lead_whatsapp_identities';

-- ── R1-R3 + W1-W3 + E9: owner NÃO-admin da org X ───────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_n int; v_state text; v_msg text;
  v_org_x uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_x');
  v_lead_b uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_b');
  v_owner text := (SELECT v FROM _fx WHERE k = 'u_owner');
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE username = 'rls-x';
  INSERT INTO _r VALUES ('R1', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'owner (não-admin) vê a identidade de um lead da PRÓPRIA org (' || v_n || ' linha(s), esperado 1)');

  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE username = 'rls-b';
  INSERT INTO _r VALUES ('R2', CASE WHEN v_n = 0 THEN 'PASS' ELSE 'FAIL' END, 'NÃO vê identidade de OUTRA org (' || v_n || ' linha(s), esperado 0)');

  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE username = 'rls-forged';
  INSERT INTO _r VALUES ('R3', CASE WHEN v_n = 0 THEN 'PASS' ELSE 'FAIL' END, 'NÃO vê identidade com org_id da própria org mas lead de OUTRA org (' || v_n || ' linha(s), esperado 0) -- a policy exige lead visível');

  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_x, v_lead_b, 'US.TESTW0001', 'inbound');
    INSERT INTO _r VALUES ('W1', 'FAIL', 'authenticated conseguiu INSERT (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('W1', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'INSERT como authenticated: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    UPDATE public.lead_whatsapp_identities SET username = 'hack' WHERE username = 'rls-x';
    INSERT INTO _r VALUES ('W2', 'FAIL', 'authenticated conseguiu UPDATE (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('W2', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'UPDATE como authenticated: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    DELETE FROM public.lead_whatsapp_identities WHERE username = 'rls-x';
    INSERT INTO _r VALUES ('W3', 'FAIL', 'authenticated conseguiu DELETE (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('W3', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'DELETE como authenticated: ' || v_state || ' ' || v_msg);
  END;

  -- authenticated também não executa erase_lead_data
  BEGIN
    PERFORM public.erase_lead_data(v_lead_b, v_org_x);
    INSERT INTO _r VALUES ('E9', 'FAIL', 'authenticated executou erase_lead_data (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('E9', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'erase_lead_data como authenticated: ' || v_state);
  END;
  RESET ROLE;
END $$;

-- ── R5-R6: member da org X (herda a visibilidade de leads) ──────────────────────────────────────────────
DO $$
DECLARE
  v_lead_visible int; v_ident_visible int; v_other_org int;
  v_member text := (SELECT v FROM _fx WHERE k = 'u_member');
  v_lead_x uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_x');
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_lead_visible FROM public.leads WHERE id = v_lead_x;
  SELECT count(*) INTO v_ident_visible FROM public.lead_whatsapp_identities WHERE username = 'rls-x';
  SELECT count(*) INTO v_other_org FROM public.lead_whatsapp_identities WHERE username IN ('rls-b', 'rls-forged');
  RESET ROLE;

  INSERT INTO _r VALUES ('R5', CASE WHEN v_ident_visible = v_lead_visible THEN 'PASS' ELSE 'FAIL' END,
    'member: identidade visível (' || v_ident_visible || ') == lead visível (' || v_lead_visible || ') -- a visibilidade herda a RLS de leads');
  INSERT INTO _r VALUES ('R6', CASE WHEN v_other_org = 0 THEN 'PASS' ELSE 'FAIL' END,
    'member NÃO vê identidade de OUTRA org (' || v_other_org || ' linha(s), esperado 0)');
END $$;

-- ── R4: admin de plataforma NÃO lê identidade de outra org (menor privilégio, decisão de 2026-10-07) ───────────────────────
DO $$
DECLARE v_n int;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  IF public.is_platform_admin() THEN
    SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE username = 'rls-b';
    INSERT INTO _r VALUES ('R4', CASE WHEN v_n = 0 THEN 'PASS' ELSE 'FAIL' END, 'admin de plataforma NÃO vê identidade de outra org (' || v_n || ' linha(s), esperado 0 -- a policy não tem cláusula de admin)');
  ELSE
    INSERT INTO _r VALUES ('R4', 'SKIP', 'a conta de teste deixou de ser admin de plataforma (R4 não foi exercitado)');
  END IF;
  RESET ROLE;
END $$;

-- ── W4: anon não lê ────────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_state text; v_n int;
BEGIN
  SET LOCAL ROLE anon;
  BEGIN
    SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities;
    INSERT INTO _r VALUES ('W4', 'FAIL', 'anon leu a tabela (CRITICO): ' || v_n);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('W4', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'SELECT como anon: ' || v_state);
  END;
  RESET ROLE;
END $$;

-- ── C1: service_role grava; unicidade; limites de tamanho ─────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_state text; v_org_e uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_e'); v_lead_e2 uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_e2');
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_e, v_lead_e2, 'US.TESTC0001', 'status');
    UPDATE public.lead_whatsapp_identities SET last_seen_at = now(), username = 'ok' WHERE bsuid = 'US.TESTC0001';
    INSERT INTO _r VALUES ('C1a', 'PASS', 'service_role insere e atualiza');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('C1a', 'FAIL', 'service_role não conseguiu gravar: ' || v_state);
  END;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_e, v_lead_e2, 'US.TESTC0001', 'inbound');
    INSERT INTO _r VALUES ('C1b', 'FAIL', '(org_id, bsuid) duplicado foi aceito');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('C1b', CASE WHEN v_state = '23505' THEN 'PASS' ELSE 'FAIL' END, '(org_id, bsuid) duplicado: ' || v_state || ' (esperado 23505)');
  END;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_e, v_lead_e2, 'x', 'inbound');
    INSERT INTO _r VALUES ('C1c', 'FAIL', 'BSUID de 1 caractere foi aceito');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('C1c', CASE WHEN v_state = '23514' THEN 'PASS' ELSE 'FAIL' END, 'BSUID curto demais: ' || v_state || ' (esperado 23514)');
  END;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_e, v_lead_e2, 'US.TESTC0002', 'valor-invalido');
    INSERT INTO _r VALUES ('C1d', 'FAIL', 'linked_via inválido foi aceito');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('C1d', CASE WHEN v_state = '23514' THEN 'PASS' ELSE 'FAIL' END, 'linked_via inválido: ' || v_state || ' (esperado 23514)');
  END;
  RESET ROLE;
END $$;

-- ── M: whatsapp_messages ───────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_state text; v_msg text; v_org_e uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_e');
BEGIN
  BEGIN
    INSERT INTO public.whatsapp_messages (org_id, phone, contact_bsuid, direction, body) VALUES (v_org_e, NULL, NULL, 'inbound', 'sem identificador');
    INSERT INTO _r VALUES ('M1', 'FAIL', 'mensagem sem telefone E sem BSUID foi aceita');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('M1', CASE WHEN v_state = '23514' AND v_msg LIKE '%whatsapp_messages_contact_present_check%' THEN 'PASS' ELSE 'FAIL' END, 'sem telefone e sem BSUID: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    INSERT INTO public.whatsapp_messages (org_id, phone, contact_bsuid, direction, body) VALUES (v_org_e, NULL, 'US.TESTM0002', 'inbound', 'só BSUID');
    INSERT INTO _r VALUES ('M2', 'PASS', 'mensagem sem telefone, COM BSUID: aceita (capacidade nova)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('M2', 'FAIL', 'mensagem só com BSUID recusada: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    INSERT INTO public.whatsapp_messages (org_id, phone, direction, body) VALUES (v_org_e, '5500000000004', 'outbound', 'como sempre');
    INSERT INTO _r VALUES ('M3', 'PASS', 'mensagem COM telefone e sem BSUID: aceita (o comportamento de sempre NÃO mudou)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('M3', 'FAIL', 'REGRESSÃO: mensagem só com telefone recusada: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    INSERT INTO public.whatsapp_messages (org_id, phone, contact_bsuid, direction, body) VALUES (v_org_e, '5500000000004', 'ab', 'inbound', 'bsuid curto');
    INSERT INTO _r VALUES ('M4', 'FAIL', 'contact_bsuid de 2 caracteres foi aceito');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('M4', CASE WHEN v_state = '23514' THEN 'PASS' ELSE 'FAIL' END, 'contact_bsuid curto demais: ' || v_state || ' (esperado 23514)');
  END;
END $$;

-- ── E: erase_lead_data ─────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_org_e uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_e');
  v_org_b uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_b');
  v_e1 uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_e1');
  v_e2 uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_e2');
  v_res jsonb; v_res2 jsonb; v_n int; v_bodies text; v_name text; v_erased timestamptz;
BEGIN
  SET LOCAL ROLE service_role;
  v_res := public.erase_lead_data(v_e1, v_org_e);
  v_res2 := public.erase_lead_data(v_e1, v_org_e);
  RESET ROLE;

  INSERT INTO _r VALUES ('E1', CASE WHEN (v_res->>'ok')::boolean THEN 'PASS' ELSE 'FAIL' END, 'erase_lead_data como service_role: ' || v_res::text);
  INSERT INTO _r VALUES ('E2', CASE WHEN (v_res->>'messages_deleted')::int = 1 THEN 'PASS' ELSE 'FAIL' END,
                         'DELETE antigo por lead_id continua apagando a m1 (messages_deleted=' || (v_res->>'messages_deleted') || ', esperado 1)');
  INSERT INTO _r VALUES ('E3', CASE WHEN (v_res->>'identity_messages_deleted')::int = 2 THEN 'PASS' ELSE 'FAIL' END,
                         'apagou as mensagens só-BSUID (m2) e as só-BSUID-PAI (m3) com lead_id NULL (identity_messages_deleted=' || (v_res->>'identity_messages_deleted') || ', esperado 2)');
  INSERT INTO _r VALUES ('E4', CASE WHEN (v_res->>'identities_deleted')::int = 2 THEN 'PASS' ELSE 'FAIL' END,
                         'apagou as 2 identidades do lead (identities_deleted=' || (v_res->>'identities_deleted') || ', esperado 2)');

  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE lead_id = v_e1;
  INSERT INTO _r VALUES ('E5', CASE WHEN v_n = 0 THEN 'PASS' ELSE 'FAIL' END, 'nenhuma identidade restou para o lead apagado (' || v_n || ')');

  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE lead_id = v_e2 AND bsuid = 'US.TESTBSUID0099';
  INSERT INTO _r VALUES ('E6a', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'a identidade do VIZINHO sobrevive');

  SELECT string_agg(body, ',' ORDER BY body) INTO v_bodies FROM public.whatsapp_messages WHERE org_id = v_org_e AND body IN ('m1','m2','m3','m4','m5','m6');
  INSERT INTO _r VALUES ('E6b', CASE WHEN v_bodies = 'm4,m5,m6' THEN 'PASS' ELSE 'FAIL' END,
                         'sobrevivem m4 (BSUID do vizinho), m5 (mensagem do vizinho) e m6 (sem relação): [' || coalesce(v_bodies, '') || '] (esperado m4,m5,m6)');

  SELECT count(*) INTO v_n FROM public.whatsapp_messages WHERE org_id = v_org_b AND body = 'm7';
  INSERT INTO _r VALUES ('E6c', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'a mensagem de OUTRA org com o MESMO BSUID sobrevive (o erase é por org)');

  SELECT name, lgpd_erased_at INTO v_name, v_erased FROM public.leads WHERE id = v_e1;
  INSERT INTO _r VALUES ('E7', CASE WHEN v_name = 'Dados removidos (LGPD)' AND v_erased IS NOT NULL THEN 'PASS' ELSE 'FAIL' END,
                         'o lead foi anonimizado como antes (nome e lgpd_erased_at)');

  INSERT INTO _r VALUES ('E8', CASE WHEN NOT (v_res2->>'ok')::boolean AND v_res2->>'error' = 'Lead já foi apagado anteriormente' THEN 'PASS' ELSE 'FAIL' END,
                         'segunda chamada: ' || v_res2::text);
END $$;

-- ── B: authenticated NÃO lê bsuid/parent_bsuid (grant por coluna); lê as colunas permitidas ───────────────────────────────
DO $$
DECLARE
  v_state text; v_n int; v_owner text := (SELECT v FROM _fx WHERE k = 'u_owner');
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM bsuid FROM public.lead_whatsapp_identities LIMIT 1;
    INSERT INTO _r VALUES ('B1', 'FAIL', 'authenticated leu a coluna bsuid (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('B1', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'SELECT bsuid como authenticated: ' || v_state);
  END;
  BEGIN
    PERFORM parent_bsuid FROM public.lead_whatsapp_identities LIMIT 1;
    INSERT INTO _r VALUES ('B2', 'FAIL', 'authenticated leu a coluna parent_bsuid (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('B2', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'SELECT parent_bsuid como authenticated: ' || v_state);
  END;
  BEGIN
    PERFORM * FROM public.lead_whatsapp_identities LIMIT 1;
    INSERT INTO _r VALUES ('B3', 'FAIL', 'authenticated conseguiu SELECT * (CRITICO)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('B3', CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END, 'SELECT * como authenticated: ' || v_state);
  END;
  BEGIN
    SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE username = 'rls-x';
    PERFORM username, lead_id, superseded_at, last_seen_at FROM public.lead_whatsapp_identities WHERE lead_id IS NOT NULL LIMIT 1;
    INSERT INTO _r VALUES ('B4', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'SELECT username/lead_id/superseded_at/last_seen_at (o que o hook usa) funciona e a policy continua valendo (' || v_n || ' linha, esperado 1)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    INSERT INTO _r VALUES ('B4', 'FAIL', 'colunas permitidas falharam: ' || v_state);
  END;
  RESET ROLE;
END $$;

-- ── G: trigger lead_whatsapp_identities_guard ──────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_state text; v_msg text;
  v_org_e uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_e');
  v_org_x uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_x');
  v_lead_b uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_b');
  v_lead_x_erased uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_x_erased');
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_e, v_lead_b, 'US.TESTG0001', 'inbound');
    INSERT INTO _r VALUES ('G1', 'FAIL', 'identidade com org_id diferente da org do lead foi aceita');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('G1', CASE WHEN v_state = '23514' AND v_msg LIKE '%org diferente%' THEN 'PASS' ELSE 'FAIL' END, 'org do lead != org da identidade: ' || v_state || ' ' || v_msg);
  END;
  BEGIN
    INSERT INTO public.lead_whatsapp_identities (org_id, lead_id, bsuid, linked_via) VALUES (v_org_x, v_lead_x_erased, 'US.TESTG0002', 'inbound');
    INSERT INTO _r VALUES ('G2', 'FAIL', 'identidade para lead ANONIMIZADO foi aceita (nunca mais seria limpa)');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('G2', CASE WHEN v_state = '23514' AND v_msg LIKE '%anonimizado%' THEN 'PASS' ELSE 'FAIL' END, 'lead anonimizado: ' || v_state || ' ' || v_msg);
  END;
  RESET ROLE;
END $$;

-- ── X: erase_lead_data cruzado e em lead sem identidades ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_org_e uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_e');
  v_org_b uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_b');
  v_lead_b uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_b');
  v_e3 uuid := (SELECT v::uuid FROM _fx WHERE k = 'lead_e3');
  v_res jsonb; v_n int; v_phone_only int;
BEGIN
  SET LOCAL ROLE service_role;
  v_res := public.erase_lead_data(v_lead_b, v_org_e);   -- lead da org B pedido pela org E
  RESET ROLE;
  INSERT INTO _r VALUES ('X1', CASE WHEN NOT (v_res->>'ok')::boolean THEN 'PASS' ELSE 'FAIL' END, 'erase cruzado (lead da org B pela org E): ' || v_res::text);
  SELECT count(*) INTO v_n FROM public.lead_whatsapp_identities WHERE lead_id = v_lead_b AND org_id = v_org_b;
  INSERT INTO _r VALUES ('X2', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'a identidade do lead da org B NÃO foi apagada pelo erase cruzado (' || v_n || ', esperado 1)');
  SELECT count(*) INTO v_n FROM public.whatsapp_messages WHERE org_id = v_org_b AND body = 'm7';
  INSERT INTO _r VALUES ('X3', CASE WHEN v_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'a mensagem da org B (m7) continua intacta depois do erase cruzado');

  SET LOCAL ROLE service_role;
  v_res := public.erase_lead_data(v_e3, v_org_e);       -- lead SEM identidades
  RESET ROLE;
  SELECT count(*) INTO v_phone_only FROM public.whatsapp_messages WHERE org_id = v_org_e AND body = 'm6';
  INSERT INTO _r VALUES ('X4', CASE WHEN (v_res->>'ok')::boolean AND (v_res->>'identity_messages_deleted')::int = 0 AND (v_res->>'identities_deleted')::int = 0 AND v_phone_only = 1 THEN 'PASS' ELSE 'FAIL' END,
                         'lead sem identidades: identity_messages_deleted=0, identities_deleted=0 e a mensagem sem relação (m6) intacta: ' || v_res::text);
END $$;

-- ── D: exclusão de org inteira (cascade) com identidades e mensagem só-BSUID ────────────────────────────────────────────────
DO $$
DECLARE
  v_org_d uuid := (SELECT v::uuid FROM _fx WHERE k = 'org_d');
  v_state text; v_msg text; v_i int; v_m int; v_l int;
BEGIN
  BEGIN
    DELETE FROM public.organizations WHERE id = v_org_d;
    SELECT count(*) INTO v_i FROM public.lead_whatsapp_identities WHERE org_id = v_org_d;
    SELECT count(*) INTO v_m FROM public.whatsapp_messages WHERE org_id = v_org_d;
    SELECT count(*) INTO v_l FROM public.leads WHERE org_id = v_org_d;
    INSERT INTO _r VALUES ('D1', CASE WHEN v_i = 0 AND v_m = 0 AND v_l = 0 THEN 'PASS' ELSE 'FAIL' END,
                           'exclusão da org: identidades=' || v_i || ', mensagens=' || v_m || ', leads=' || v_l || ' (esperado 0/0/0) -- nenhuma FK nova bloqueou o cascade');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO _r VALUES ('D1', 'FAIL', 'DELETE da org falhou: ' || v_state || ' ' || v_msg);
  END;
END $$;

-- ── S: RLS de whatsapp_messages para mensagem só-BSUID (lead_id NULL) ───────────────────────────────────────────────────────
DO $$
DECLARE
  v_owner_n int; v_member_n int;
  v_owner text := (SELECT v FROM _fx WHERE k = 'u_owner');
  v_member text := (SELECT v FROM _fx WHERE k = 'u_member');
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_owner_n FROM public.whatsapp_messages WHERE body = 'mX';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_member_n FROM public.whatsapp_messages WHERE body = 'mX';
  RESET ROLE;
  INSERT INTO _r VALUES ('S1', CASE WHEN v_owner_n = 1 THEN 'PASS' ELSE 'FAIL' END, 'owner vê a mensagem só-BSUID sem lead (' || v_owner_n || ', esperado 1)');
  INSERT INTO _r VALUES ('S2', CASE WHEN v_member_n = 0 THEN 'PASS' ELSE 'FAIL' END, 'member NÃO vê a mensagem só-BSUID sem lead (' || v_member_n || ', esperado 0 -- a policy do member exige lead atribuído a ele)');
END $$;

SELECT status || ' ' || id || ' -- ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL, ' || count(*) FILTER (WHERE status = 'SKIP') || ' SKIP' FROM _r;

ROLLBACK;
