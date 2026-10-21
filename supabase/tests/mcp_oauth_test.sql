-- ============================================================
-- MCP OAuth -- tabelas (clients/authorization_codes/refresh_tokens) + DCR + emissão de código
-- Cobre a migration 620_mcp_oauth.sql (plano docs/superpowers/sdd/2026-10-21-mcp-server-plan-3-oauth, Task 1).
--
-- SELF-CONTIDO: cria as próprias orgs/usuários efêmeros dentro da transação via o bypass
-- _direct_creation (handle_new_user, migration 384:52-55 -- raw_user_meta_data->>'_direct_creation'
-- = 'true' vira no-op no trigger on_auth_user_created, sem criar org/profile/subscription
-- sozinho). Nenhum dado real é lido nem tocado.
--
-- Rodar manualmente via psql: BEGIN;, colar o script inteiro, conferir a tabela _r, e SEMPRE
-- finalizar com ROLLBACK; (nunca COMMIT).
--
-- O que prova:
--   U1-U9       _mcp_oauth_valid_redirect_uri: https (qualquer host), http+localhost/127.0.0.1,
--               rejeita http de outro host, rejeita fragmento, rejeita host "parecido" (substring),
--               rejeita vazio/nulo
--   R1          register_mcp_oauth_client sem nenhuma autenticação (role anon) funciona e devolve
--               client_id+client_name+redirect_uris+token_endpoint_auth_method='none'
--   R2          redirect_uri com protocolo inválido (javascript:, http:// de outro host) -> RAISE
--               EXCEPTION, nenhum client criado
--   R3          aceita https:// e http://localhost/127.0.0.1, rejeita http:// de outro host
--   R4          client_id no formato mcp_client_+32 hex, único entre chamadas
--   R5          rate limit do DCR: 20/hora por chave global fixa -- a 21ª chamada na mesma janela
--               estoura
--   C1          create_mcp_authorization_code sem auth.uid() -> RAISE EXCEPTION insufficient_privilege
--   C2          connection_id que não pertence à org do chamador -> RAISE EXCEPTION (mensagem
--               genérica, não revela se a conexão existe)
--   C3          client_id inexistente OU redirect_uri não registrado -> RAISE EXCEPTION
--   C4          sucesso: devolve code (string); SELECT direto confirma code_hash (não o code em
--               claro), pending_token = texto plano passado, expires_at <= now()+5min, used_at NULL
--   C5          owner/admin da org pode gerar o código para uma conexão criada por OUTRO membro
--               (created_by não é checado -- mesma regra de create_mcp_connection)
--   X1-X6       grants das 3 tabelas e das 3 funções novas (REVOKE/GRANT corretos nas 4 roles)
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (check_name text, ok boolean);

-- -- Unit tests do helper _mcp_oauth_valid_redirect_uri -----------------------------------------------------------------------------
INSERT INTO _r VALUES ('U1 https aceito (qualquer host)', public._mcp_oauth_valid_redirect_uri('https://example.com/cb'));
INSERT INTO _r VALUES ('U2 http localhost aceito', public._mcp_oauth_valid_redirect_uri('http://localhost:3000/cb'));
INSERT INTO _r VALUES ('U3 http 127.0.0.1 aceito', public._mcp_oauth_valid_redirect_uri('http://127.0.0.1/cb'));
INSERT INTO _r VALUES ('U4 http outro host rejeitado', NOT public._mcp_oauth_valid_redirect_uri('http://evil.com/cb'));
INSERT INTO _r VALUES ('U5 javascript: rejeitado', NOT public._mcp_oauth_valid_redirect_uri('javascript:alert(1)'));
INSERT INTO _r VALUES ('U6 fragmento rejeitado', NOT public._mcp_oauth_valid_redirect_uri('https://example.com/cb#frag'));
INSERT INTO _r VALUES ('U7 host "parecido" via substring rejeitado (localhost.evil.com)',
  NOT public._mcp_oauth_valid_redirect_uri('http://localhost.evil.com/cb'));
INSERT INTO _r VALUES ('U8 string vazia rejeitada', NOT public._mcp_oauth_valid_redirect_uri(''));
INSERT INTO _r VALUES ('U9 NULL rejeitado', NOT public._mcp_oauth_valid_redirect_uri(NULL));

-- -- R1: DCR sem nenhuma autenticação (role anon) -----------------------------------------------------------------------------------
DO $$
DECLARE
  v_result jsonb;
BEGIN
  SET LOCAL ROLE anon;
  v_result := public.register_mcp_oauth_client('r1-client', ARRAY['https://r1.example.com/callback']);
  RESET ROLE;

  INSERT INTO _r VALUES ('R1a client_id presente e não vazio',
    (v_result ? 'client_id') AND char_length(v_result->>'client_id') > 0);
  INSERT INTO _r VALUES ('R1b client_name devolvido', v_result->>'client_name' = 'r1-client');
  INSERT INTO _r VALUES ('R1c redirect_uris devolvido',
    v_result->'redirect_uris' = to_jsonb(ARRAY['https://r1.example.com/callback']));
  INSERT INTO _r VALUES ('R1d token_endpoint_auth_method=none', v_result->>'token_endpoint_auth_method' = 'none');
END $$;

-- -- R2: protocolo inválido -> RAISE EXCEPTION, nenhum client criado ----------------------------------------------------------------
DO $$
DECLARE
  v_blocked1 boolean := false;
  v_blocked2 boolean := false;
BEGIN
  BEGIN
    PERFORM public.register_mcp_oauth_client('r2-client-a', ARRAY['javascript:alert(1)']);
  EXCEPTION WHEN OTHERS THEN
    v_blocked1 := true;
  END;
  BEGIN
    PERFORM public.register_mcp_oauth_client('r2-client-b', ARRAY['http://evil.com']);
  EXCEPTION WHEN OTHERS THEN
    v_blocked2 := true;
  END;

  INSERT INTO _r VALUES ('R2a javascript: bloqueado', v_blocked1);
  INSERT INTO _r VALUES ('R2b http de outro host bloqueado', v_blocked2);
  INSERT INTO _r VALUES ('R2c nenhum client criado pelas tentativas inválidas',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_clients WHERE client_name IN ('r2-client-a', 'r2-client-b')));
END $$;

-- -- R3: aceita https:// e http://localhost/127.0.0.1, rejeita http:// de outro host -------------------------------------------------
DO $$
DECLARE
  v_https     jsonb;
  v_localhost jsonb;
  v_loopback  jsonb;
  v_blocked   boolean := false;
BEGIN
  v_https     := public.register_mcp_oauth_client('r3-https', ARRAY['https://r3.example.com/cb']);
  v_localhost := public.register_mcp_oauth_client('r3-localhost', ARRAY['http://localhost:4000/cb']);
  v_loopback  := public.register_mcp_oauth_client('r3-loopback', ARRAY['http://127.0.0.1:4000/cb']);

  BEGIN
    PERFORM public.register_mcp_oauth_client('r3-other-host', ARRAY['http://other-host.example.com/cb']);
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;

  INSERT INTO _r VALUES ('R3a https aceito', v_https ? 'client_id');
  INSERT INTO _r VALUES ('R3b http localhost aceito', v_localhost ? 'client_id');
  INSERT INTO _r VALUES ('R3c http 127.0.0.1 aceito', v_loopback ? 'client_id');
  INSERT INTO _r VALUES ('R3d http de outro host bloqueado', v_blocked);
END $$;

-- -- R4: client_id único e imprevisível (mcp_client_ + 32 hex) ----------------------------------------------------------------------
DO $$
DECLARE
  v_r1 jsonb;
  v_r2 jsonb;
BEGIN
  v_r1 := public.register_mcp_oauth_client('r4-client-1', ARRAY['https://r4.example.com/cb']);
  v_r2 := public.register_mcp_oauth_client('r4-client-2', ARRAY['https://r4.example.com/cb']);

  INSERT INTO _r VALUES ('R4a client_id no formato mcp_client_+32 hex',
    (v_r1->>'client_id') ~ '^mcp_client_[0-9a-f]{32}$');
  INSERT INTO _r VALUES ('R4b client_id distinto entre chamadas', (v_r1->>'client_id') <> (v_r2->>'client_id'));
END $$;

-- -- R5: rate limit do DCR (teto fixo 20/hora, chave global 'mcp_oauth_register:global') ----------------------------------------------
-- Reseta a janela ANTES (R1/R3/R4 acima já consumiram parte do teto compartilhado nesta mesma
-- transação -- deletar a linha do contador faz o próximo check_rate_limit (migration 116) começar
-- do zero, já que é um insert...on conflict do update). R2 não consome nada: a validação de
-- redirect_uri falha ANTES de check_rate_limit ser chamado.
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_register:global';

DO $$
DECLARE
  i integer;
  v_blocked boolean := false;
BEGIN
  FOR i IN 1..20 LOOP
    PERFORM public.register_mcp_oauth_client('client-rl-' || i, ARRAY['https://rl.example.com/cb']);
  END LOOP;

  BEGIN
    PERFORM public.register_mcp_oauth_client('client-rl-over', ARRAY['https://rl.example.com/cb']);
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;

  INSERT INTO _r VALUES ('R5 21a chamada de registro na mesma janela estoura o rate limit', v_blocked);
END $$;

-- Reseta de novo pra não vazar consumo pros testes de C1-C5 abaixo (que também chamam
-- register_mcp_oauth_client pra montar os próprios clients de teste).
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_register:global';

-- -- C1: sem auth.uid() (fora de sessão authenticated) -> insufficient_privilege ------------------------------------------------------
-- Chamada direta, SEM SET LOCAL ROLE authenticated nem request.jwt.claims -- auth.uid() lê
-- current_setting('request.jwt.claims', true), que aqui nunca foi setado nesta sessão = NULL.
DO $$
DECLARE
  v_blocked boolean := false;
BEGIN
  BEGIN
    PERFORM public.create_mcp_authorization_code(
      gen_random_uuid(), 'tok-c1-xxxxxxxxxxxxxxxxxxxx', 'mcp_client_naoexiste00000000000', 'https://example.com/cb',
      repeat('a', 43), NULL
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  INSERT INTO _r VALUES ('C1 sem auth.uid() bloqueado com insufficient_privilege', v_blocked);
END $$;

-- -- C2: connection_id que NÃO pertence à org do chamador ----------------------------------------------------------------------------
DO $$
DECLARE
  v_org_a   uuid;
  v_org_b   uuid;
  v_user_a  uuid := gen_random_uuid();
  v_user_b  uuid := gen_random_uuid();
  v_conn_b  uuid;
  v_client  jsonb;
  v_blocked boolean := false;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES
    (v_user_a, '{"_direct_creation": true}'::jsonb),
    (v_user_b, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_c2a__', '__test-mcp-oauth-c2a-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org_a;
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_c2b__', '__test-mcp-oauth-c2b-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org_b;

  INSERT INTO public.profiles (id, org_id, role) VALUES
    (v_user_a, v_org_a, 'owner'),
    (v_user_b, v_org_b, 'owner');

  -- Conexão MCP pertence à org B.
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org_b, v_user_b, 'c2-conn-b', 'pfx_c2_connb',
            encode(sha256(convert_to('c2-conn-b', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_b;

  v_client := public.register_mcp_oauth_client('c2-client', ARRAY['https://c2.example.com/cb']);

  -- Usuário A (org A) tenta gerar código pra conexão da org B.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.create_mcp_authorization_code(
      v_conn_b, 'tok-c2-xxxxxxxxxxxxxxxxxxxx', v_client->>'client_id', 'https://c2.example.com/cb',
      repeat('a', 43), NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;
  RESET ROLE;

  INSERT INTO _r VALUES ('C2 conexão de outra org bloqueada (mensagem genérica)', v_blocked);
END $$;

-- -- C3: client_id inexistente OU redirect_uri não registrado --------------------------------------------------------------------------
DO $$
DECLARE
  v_org      uuid;
  v_user     uuid := gen_random_uuid();
  v_conn_id  uuid;
  v_client   jsonb;
  v_blocked1 boolean := false;
  v_blocked2 boolean := false;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_user, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_c3__', '__test-mcp-oauth-c3-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;

  INSERT INTO public.profiles (id, org_id, role) VALUES (v_user, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'c3-conn', 'pfx_c3_conn',
            encode(sha256(convert_to('c3-conn', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client := public.register_mcp_oauth_client('c3-client', ARRAY['https://c3.example.com/cb']);

  -- client_id inexistente.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.create_mcp_authorization_code(
      v_conn_id, 'tok-c3a-xxxxxxxxxxxxxxxxxxx', 'mcp_client_naoexiste00000000000', 'https://c3.example.com/cb',
      repeat('a', 43), NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_blocked1 := true;
  END;
  RESET ROLE;

  -- client_id existe, mas redirect_uri não está na lista registrada.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.create_mcp_authorization_code(
      v_conn_id, 'tok-c3b-xxxxxxxxxxxxxxxxxxx', v_client->>'client_id', 'https://nao-registrado.example.com/cb',
      repeat('a', 43), NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_blocked2 := true;
  END;
  RESET ROLE;

  INSERT INTO _r VALUES ('C3a client_id inexistente bloqueado', v_blocked1);
  INSERT INTO _r VALUES ('C3b redirect_uri não registrado bloqueado', v_blocked2);
END $$;

-- -- C4: sucesso -- code devolvido, code_hash gravado (não o code em claro), pending_token, expires_at, used_at ------------------------
DO $$
DECLARE
  v_org     uuid;
  v_owner   uuid := gen_random_uuid();
  v_conn_id uuid;
  v_client  jsonb;
  v_code    text;
  v_row     record;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_c4__', '__test-mcp-oauth-c4-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;

  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'c4-conn', 'pfx_c4_conn',
            encode(sha256(convert_to('c4-conn', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client := public.register_mcp_oauth_client('c4-client', ARRAY['https://c4.example.com/cb']);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(
    v_conn_id, 'dzp_mcp_plaintext_c4_0123456789', v_client->>'client_id', 'https://c4.example.com/cb',
    repeat('b', 43), 'https://api.dizpara.com'
  );
  RESET ROLE;

  SELECT * INTO v_row FROM public.mcp_oauth_authorization_codes
   WHERE pending_token = 'dzp_mcp_plaintext_c4_0123456789';

  INSERT INTO _r VALUES ('C4a code devolvido é string não vazia', v_code IS NOT NULL AND char_length(v_code) > 0);
  INSERT INTO _r VALUES ('C4b code_hash != code em claro (não grava em texto puro)', v_row.code_hash <> v_code);
  INSERT INTO _r VALUES ('C4c code_hash bate com sha256 hex do code devolvido',
    v_row.code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex'));
  INSERT INTO _r VALUES ('C4d pending_token = texto plano passado', v_row.pending_token = 'dzp_mcp_plaintext_c4_0123456789');
  INSERT INTO _r VALUES ('C4e expires_at <= now() + 5min', v_row.expires_at <= now() + interval '5 minutes');
  INSERT INTO _r VALUES ('C4f used_at IS NULL', v_row.used_at IS NULL);
END $$;

-- -- C5: owner/admin da org também gera o código pra conexão criada por OUTRO membro ----------------------------------------------------
DO $$
DECLARE
  v_org     uuid;
  v_member  uuid := gen_random_uuid();
  v_owner   uuid := gen_random_uuid();
  v_conn_id uuid;
  v_client  jsonb;
  v_code    text;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES
    (v_member, '{"_direct_creation": true}'::jsonb),
    (v_owner, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_c5__', '__test-mcp-oauth-c5-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;

  INSERT INTO public.profiles (id, org_id, role) VALUES
    (v_member, v_org, 'member'),
    (v_owner, v_org, 'owner');

  -- Conexão MCP criada pelo MEMBRO (created_by = v_member) -- inserida direto na tabela (o que
  -- importa pro teste é o estado que create_mcp_connection produziria, não repassar por ela).
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_member, 'c5-conn', 'pfx_c5_conn',
            encode(sha256(convert_to('c5-conn', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client := public.register_mcp_oauth_client('c5-client', ARRAY['https://c5.example.com/cb']);

  -- O OWNER (outro usuário da mesma org, NÃO quem criou a conexão) gera o código.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(
    v_conn_id, 'plaintext-token-c5-xxxxxxxx', v_client->>'client_id', 'https://c5.example.com/cb',
    repeat('a', 43), NULL
  );
  RESET ROLE;

  INSERT INTO _r VALUES ('C5 owner gera código p/ conexão criada por outro membro',
    v_code IS NOT NULL AND char_length(v_code) > 0);
END $$;

-- -- Verificação de grants: as 4 roles em toda tabela/função nova desta migration -------------------------------------------------------
INSERT INTO _r VALUES ('X1 mcp_oauth_clients: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_clients', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_clients', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_clients', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_clients'::regclass));

INSERT INTO _r VALUES ('X2 mcp_oauth_authorization_codes: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_authorization_codes'::regclass));

INSERT INTO _r VALUES ('X3 mcp_oauth_refresh_tokens: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_refresh_tokens'::regclass));

INSERT INTO _r VALUES ('X4 register_mcp_oauth_client: anon+authenticated+service_role podem executar, PUBLIC não',
  has_function_privilege('anon', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE'));

INSERT INTO _r VALUES ('X5 create_mcp_authorization_code: só authenticated, nunca anon/service_role/PUBLIC',
  has_function_privilege('authenticated', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE'));

INSERT INTO _r VALUES ('X6 _mcp_oauth_valid_redirect_uri: só service_role',
  has_function_privilege('service_role', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE'));

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
