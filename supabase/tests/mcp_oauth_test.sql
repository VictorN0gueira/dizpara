-- ============================================================
-- MCP OAuth -- tabelas (clients/authorization_codes/refresh_tokens) + DCR + emissão de código +
-- troca de code/refresh por access token + revoke (RFC 7009).
-- Cobre a migration 620_mcp_oauth.sql (plano docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md, Tasks 1-2).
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
--
-- NOTA (achado do dry-run real contra produção): redeem_mcp_authorization_code e
-- redeem_mcp_refresh_token NUNCA lançam exceção pra falha de validação de negócio -- sempre
-- RETURN jsonb_build_object('error', 'invalid_grant'). RAISE EXCEPTION desfaria, junto com a
-- transação inteira, qualquer UPDATE de revoke que tivesse rodado ANTES na mesma função (uma
-- função plpgsql chamada via RPC é a transação inteira do request). Por isso os testes X2/X3/
-- X3b/X4/X5/X6/X8/X9 e Y2/Y3/Y4/Y5/Y6 abaixo checam `resultado ? 'error'`, nunca um BEGIN/EXCEPTION.
--
--   X1-X9       redeem_mcp_authorization_code: sucesso (PKCE real, vetor RFC 7636 Apêndice B,
--               nunca tem a chave error), verifier errado, redirect_uri/client_id/resource
--               divergente, código expirado, reuso (revoga a conexão + registra
--               mcp_connection_revoked_code_reuse em org_activity_log), pending_token zerado após
--               sucesso, code_challenge malformado (Amendment 1), conexão JÁ revogada pelo caminho
--               normal (revoke_api_token) ANTES da troca impede o redeem (X9, CRITICAL da revisão
--               de segurança)
--   Y1-Y6       redeem_mcp_refresh_token: sucesso (rotaciona, revoga a conexão anterior, registra
--               mcp_connection_rotated), replay de refresh já rotacionado (revoga a CADEIA inteira
--               via chain_id + registra mcp_connection_revoked_refresh_replay -- Review Focus #4),
--               refresh expirado (não revoga nada), client_id divergente, cadeia de 3 gerações
--               (replay do refresh mais antigo revoga a ponta corrente -- Y5, MINOR da revisão de
--               segurança), conexão JÁ revogada pelo caminho normal ANTES do refresh impede a
--               rotação (Y6, CRITICAL da revisão de segurança -- cenário completo do fix)
--   Z1-Z3       revoke_mcp_oauth_token (RFC 7009): revoga access_token, revoga refresh_token (sem
--               tocar na conexão associada), token desconhecido -> void sem erro
--   G1-G6       grants das 3 tabelas e das 3 funções da Task 1 (REVOKE/GRANT corretos nas 4 roles)
--   G7-G9       grants das 3 funções da Task 2: redeem_mcp_authorization_code/
--               redeem_mcp_refresh_token/revoke_mcp_oauth_token -- SÓ service_role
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

-- -- Verificação de grants (Task 1): as 4 roles em toda tabela/função da Task 1 -----------------------------------------------------
INSERT INTO _r VALUES ('G1 mcp_oauth_clients: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_clients', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_clients', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_clients', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_clients'::regclass));

INSERT INTO _r VALUES ('G2 mcp_oauth_authorization_codes: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_authorization_codes', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_authorization_codes'::regclass));

INSERT INTO _r VALUES ('G3 mcp_oauth_refresh_tokens: anon/authenticated/PUBLIC sem nada, RLS ligado',
  NOT has_table_privilege('anon', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_oauth_refresh_tokens', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_refresh_tokens'::regclass));

INSERT INTO _r VALUES ('G4 register_mcp_oauth_client: anon+authenticated+service_role podem executar, PUBLIC não',
  has_function_privilege('anon', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.register_mcp_oauth_client(text,text[])', 'EXECUTE'));

INSERT INTO _r VALUES ('G5 create_mcp_authorization_code: só authenticated, nunca anon/service_role/PUBLIC',
  has_function_privilege('authenticated', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.create_mcp_authorization_code(uuid,text,text,text,text,text)', 'EXECUTE'));

INSERT INTO _r VALUES ('G6 _mcp_oauth_valid_redirect_uri: só service_role',
  has_function_privilege('service_role', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public._mcp_oauth_valid_redirect_uri(text)', 'EXECUTE'));

-- Reseta o contador global de DCR de novo -- os blocos X/Y/Z abaixo chamam register_mcp_oauth_client
-- várias vezes (cada um pra criar o próprio client de teste); mesmo raciocínio do reset após R5
-- acima, pra não acoplar o resultado destes testes a quantos registros os blocos C1-C5 consumiram.
DELETE FROM public.rate_limit_counters WHERE key = 'mcp_oauth_register:global';

-- -- X1-X8: redeem_mcp_authorization_code --------------------------------------------------------------------------------------------
-- Vetor de teste REAL da RFC 7636 Apêndice B.1 (nunca calculado à mão nesta sessão -- é o exemplo
-- oficial da especificação): verifier 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' (43 chars) ->
-- SHA256 -> base64url = code_challenge 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM' (43 chars).
DO $$
DECLARE
  v_org        uuid;
  v_owner      uuid := gen_random_uuid();
  v_conn_id    uuid;
  v_client     jsonb;
  v_client_id  text;
  v_plaintext  text := 'dzp_mcp_x_plaintext_0000000000000001';
  v_verifier   text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge  text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect   text := 'https://x.example.com/cb';
  v_resource   text := 'https://mcp.dizpara.com';
  v_code       text;
  v_result     jsonb;
  v_row        record;
  v_blocked    boolean;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x__', '__test-mcp-oauth-x-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x-conn', 'pfx_x_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client    := public.register_mcp_oauth_client('x-client', ARRAY[v_redirect]);
  v_client_id := v_client->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, v_resource);
  RESET ROLE;

  -- X1: verifier correto -> sucesso, access_token = pending_token original, refresh_token novo, used_at preenchido.
  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, v_resource);
  SELECT * INTO v_row FROM public.mcp_oauth_authorization_codes
   WHERE code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex');

  INSERT INTO _r VALUES ('X1a access_token devolvido = pending_token original', v_result->>'access_token' = v_plaintext);
  INSERT INTO _r VALUES ('X1b token_type=bearer, expires_in=86400', v_result->>'token_type' = 'bearer' AND (v_result->>'expires_in')::int = 86400);
  INSERT INTO _r VALUES ('X1c refresh_token devolvido é string não vazia',
    v_result ? 'refresh_token' AND char_length(v_result->>'refresh_token') > 0);
  -- Contrato de retorno (achado do dry-run): sucesso NUNCA tem a chave 'error' -- é assim que
  -- Task 3 vai distinguir sucesso/falha, nunca capturando exceção do Postgres.
  INSERT INTO _r VALUES ('X1f sucesso não tem a chave error', NOT (v_result ? 'error'));
  INSERT INTO _r VALUES ('X1d used_at preenchido após sucesso', v_row.used_at IS NOT NULL);
  INSERT INTO _r VALUES ('X7 pending_token NULL após sucesso', v_row.pending_token IS NULL);

  -- X6 (Review Focus #3): reuso do MESMO código -> falha, E a conexão fica revogada.
  -- redeem_mcp_authorization_code NUNCA lança exceção pra falha de negócio (ver comentário de
  -- cabeçalho da função, achado no dry-run real: RAISE EXCEPTION desfaria o UPDATE de revoke
  -- junto com a transação inteira) -- a falha é detectada pela chave 'error' no jsonb devolvido.
  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, v_resource);
  v_blocked := (v_result ? 'error');
  INSERT INTO _r VALUES ('X6a reuso do código já trocado é recusado', v_blocked);
  INSERT INTO _r VALUES ('X6b reuso revoga a conexão MCP (sinal de vazamento)',
    (SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id = v_conn_id));
  INSERT INTO _r VALUES ('X6c reuso registra mcp_connection_revoked_code_reuse em org_activity_log',
    EXISTS (SELECT 1 FROM public.org_activity_log
             WHERE org_id = v_org AND event_type = 'mcp_connection_revoked_code_reuse'
               AND (metadata->>'connection_id')::uuid = v_conn_id));
END $$;

-- X2: code_verifier ERRADO -> {error:'invalid_grant'}, used_at continua NULL, conexão NÃO revogada.
DO $$
DECLARE
  v_org       uuid;
  v_owner     uuid := gen_random_uuid();
  v_conn_id   uuid;
  v_client_id text;
  v_plaintext text := 'dzp_mcp_x2_plaintext_000000000000001';
  v_challenge text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect  text := 'https://x2.example.com/cb';
  v_code      text;
  v_result    jsonb;
  v_row       record;
  v_blocked   boolean := false;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x2__', '__test-mcp-oauth-x2-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x2-conn', 'pfx_x2_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('x2-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  v_result := public.redeem_mcp_authorization_code(v_code, repeat('z', 43), v_client_id, v_redirect, NULL);
  v_blocked := (v_result ? 'error');

  SELECT * INTO v_row FROM public.mcp_oauth_authorization_codes
   WHERE code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex');

  INSERT INTO _r VALUES ('X2a verifier errado é recusado', v_blocked);
  INSERT INTO _r VALUES ('X2b used_at continua NULL (retry ainda é válido)', v_row.used_at IS NULL);
  INSERT INTO _r VALUES ('X2c conexão NÃO revogada (verifier errado não é reuso)',
    (SELECT revoked_at IS NULL FROM public.api_tokens WHERE id = v_conn_id));
END $$;

-- X3/X3b/X4: redirect_uri, client_id e resource divergentes do que foi gravado em create_mcp_authorization_code.
DO $$
DECLARE
  v_org        uuid;
  v_owner      uuid := gen_random_uuid();
  v_conn_id    uuid;
  v_client_id  text;
  v_other_client_id text;
  v_plaintext  text := 'dzp_mcp_x34_plaintext_00000000000001';
  v_verifier   text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge  text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect   text := 'https://x34.example.com/cb';
  v_resource   text := 'https://mcp.dizpara.com';
  v_code       text;
  v_result     jsonb;
  v_blocked3   boolean := false;
  v_blocked3b  boolean := false;
  v_blocked4   boolean := false;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x34__', '__test-mcp-oauth-x34-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x34-conn', 'pfx_x34_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id       := (public.register_mcp_oauth_client('x34-client', ARRAY[v_redirect]))->>'client_id';
  v_other_client_id := (public.register_mcp_oauth_client('x34-other-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, v_resource);
  RESET ROLE;

  -- X3: redirect_uri diferente do usado no authorize.
  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, 'https://outro-destino.example.com/cb', v_resource);
  v_blocked3 := (v_result ? 'error');

  -- X3b: client_id diferente do que gerou o código.
  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_other_client_id, v_redirect, v_resource);
  v_blocked3b := (v_result ? 'error');

  -- X4: resource diferente do usado no authorize.
  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, 'https://outro-resource.example.com');
  v_blocked4 := (v_result ? 'error');

  INSERT INTO _r VALUES ('X3 redirect_uri divergente é recusado', v_blocked3);
  INSERT INTO _r VALUES ('X3b client_id divergente é recusado', v_blocked3b);
  INSERT INTO _r VALUES ('X4 resource divergente é recusado', v_blocked4);
  -- Nenhuma das 3 tentativas inválidas consumiu o código -- ainda dá pra resgatá-lo corretamente.
  INSERT INTO _r VALUES ('X3/X3b/X4 código ainda não foi marcado como usado pelas tentativas inválidas',
    (SELECT used_at IS NULL FROM public.mcp_oauth_authorization_codes
      WHERE code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex')));
END $$;

-- X5: código já expirado -> {error:'invalid_grant'}.
DO $$
DECLARE
  v_org       uuid;
  v_owner     uuid := gen_random_uuid();
  v_conn_id   uuid;
  v_client_id text;
  v_plaintext text := 'dzp_mcp_x5_plaintext_000000000000001';
  v_verifier  text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect  text := 'https://x5.example.com/cb';
  v_code      text;
  v_result    jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x5__', '__test-mcp-oauth-x5-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x5-conn', 'pfx_x5_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('x5-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  UPDATE public.mcp_oauth_authorization_codes
     SET expires_at = now() - interval '1 minute'
   WHERE code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex');

  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);

  INSERT INTO _r VALUES ('X5 código expirado é recusado', v_result ? 'error');
END $$;

-- X8 (Amendment 1): code_challenge gravado com tamanho válido (43-128) mas que NÃO tem exatamente
-- 43 chars -- nunca pode "coincidentemente" bater; tratado como falha de PKCE.
DO $$
DECLARE
  v_org       uuid;
  v_owner     uuid := gen_random_uuid();
  v_conn_id   uuid;
  v_client_id text;
  v_plaintext text := 'dzp_mcp_x8_plaintext_000000000000001';
  v_redirect  text := 'https://x8.example.com/cb';
  v_code      text;
  v_result    jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x8__', '__test-mcp-oauth-x8-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x8-conn', 'pfx_x8_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('x8-client', ARRAY[v_redirect]))->>'client_id';

  -- 50 chars: passa o check de create_mcp_authorization_code (43-128), mas falha a regex exata
  -- de 43 chars de redeem_mcp_authorization_code.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, repeat('a', 50), NULL);
  RESET ROLE;

  v_result := public.redeem_mcp_authorization_code(v_code, repeat('a', 50), v_client_id, v_redirect, NULL);

  INSERT INTO _r VALUES ('X8 code_challenge malformado (não 43 chars) é tratado como falha de PKCE', v_result ? 'error');
END $$;

-- X9 (CRITICAL, achado da revisão de segurança): a conexão é revogada pelo caminho NORMAL (tela
-- "API e Integrações" -> revoke_api_token, migration 567 -- aqui simulado por UPDATE direto, já
-- que revoke_api_token exige auth.uid() e o que importa pro teste é o ESTADO que ela produziria)
-- ANTES do código (ainda não usado, ainda dentro do prazo, com verifier CORRETO) ser trocado -> a
-- troca tem que falhar. Sem o `AND revoked_at IS NULL` na Fase 2, isso passava e devolvia o
-- access_token de uma conexão que o dono já tinha acabado de desligar.
DO $$
DECLARE
  v_org       uuid;
  v_owner     uuid := gen_random_uuid();
  v_conn_id   uuid;
  v_client_id text;
  v_plaintext text := 'dzp_mcp_x9_plaintext_000000000000001';
  v_verifier  text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect  text := 'https://x9.example.com/cb';
  v_code      text;
  v_result    jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_x9__', '__test-mcp-oauth-x9-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'x9-conn', 'pfx_x9_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('x9-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  -- Revoga a conexão pelo caminho normal (estado que revoke_api_token produziria) ANTES da troca.
  UPDATE public.api_tokens SET revoked_at = now() WHERE id = v_conn_id;

  v_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);

  INSERT INTO _r VALUES ('X9 conexão revogada antes da troca impede o redeem (CRITICAL)', v_result ? 'error');
END $$;

-- -- Y1-Y4: redeem_mcp_refresh_token ---------------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_org          uuid;
  v_owner        uuid := gen_random_uuid();
  v_conn_id      uuid;
  v_client_id    text;
  v_plaintext    text := 'dzp_mcp_y1_plaintext_000000000000001';
  v_verifier     text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge    text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect     text := 'https://y1.example.com/cb';
  v_code         text;
  v_auth_result  jsonb;
  v_refresh1     text;
  v_refresh2     text;
  v_result1      jsonb;
  v_new_conn_id  uuid;
  v_row_old      record;
  v_blocked      boolean := false;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_y1__', '__test-mcp-oauth-y1-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'y1-conn-name', 'pfx_y1_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read', 'campaigns:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('y1-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  v_auth_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);
  v_refresh1 := v_auth_result->>'refresh_token';

  -- Y1: refresh válido -> access_token novo (nova linha em api_tokens, mesmo nome/escopos),
  -- conexão ANTERIOR revogada, refresh usado fica revoked_at+rotated_to preenchidos.
  v_result1 := public.redeem_mcp_refresh_token(v_refresh1, v_client_id);
  v_refresh2 := v_result1->>'refresh_token';

  SELECT id INTO v_new_conn_id FROM public.api_tokens
   WHERE token_hash = encode(sha256(convert_to(v_result1->>'access_token', 'UTF8')), 'hex');

  SELECT * INTO v_row_old FROM public.mcp_oauth_refresh_tokens
   WHERE token_hash = encode(sha256(convert_to(v_refresh1, 'UTF8')), 'hex');

  INSERT INTO _r VALUES ('Y1a access_token novo devolvido (string não vazia, != original)',
    v_result1 ? 'access_token' AND v_result1->>'access_token' <> v_plaintext);
  INSERT INTO _r VALUES ('Y1f sucesso não tem a chave error', NOT (v_result1 ? 'error'));
  INSERT INTO _r VALUES ('Y1b nova linha em api_tokens existe, kind=mcp, mesmo nome/escopos',
    (SELECT kind = 'mcp' AND name = 'y1-conn-name' AND scopes = ARRAY['leads:read', 'campaigns:read']
       FROM public.api_tokens WHERE id = v_new_conn_id));
  INSERT INTO _r VALUES ('Y1c conexão ANTERIOR revogada após o refresh',
    (SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id = v_conn_id));
  INSERT INTO _r VALUES ('Y1d refresh usado: revoked_at preenchido', v_row_old.revoked_at IS NOT NULL);
  INSERT INTO _r VALUES ('Y1e refresh usado: rotated_to aponta pro hash do novo',
    v_row_old.rotated_to = encode(sha256(convert_to(v_refresh2, 'UTF8')), 'hex'));
  INSERT INTO _r VALUES ('Y1g rotação registra mcp_connection_rotated em org_activity_log',
    EXISTS (SELECT 1 FROM public.org_activity_log
             WHERE org_id = v_org AND event_type = 'mcp_connection_rotated'
               AND (metadata->>'old_connection_id')::uuid = v_conn_id
               AND (metadata->>'new_connection_id')::uuid = v_new_conn_id));

  -- Y2 (Review Focus #4): reusar o refresh JÁ ROTACIONADO (v_refresh1) -> falha, E TODA a cadeia
  -- (conexão original v_conn_id JÁ revogada pelo Y1 + a conexão NOVA v_new_conn_id, ainda ativa)
  -- fica revogada. redeem_mcp_refresh_token NUNCA lança exceção pra falha de negócio (mesmo gotcha
  -- do Postgres documentado no cabeçalho da função) -- a falha é a chave 'error' no retorno.
  v_result1 := public.redeem_mcp_refresh_token(v_refresh1, v_client_id);
  v_blocked := (v_result1 ? 'error');

  INSERT INTO _r VALUES ('Y2a replay de refresh já rotacionado é recusado', v_blocked);
  INSERT INTO _r VALUES ('Y2b replay revoga a conexão MAIS RECENTE da cadeia (não só a original)',
    (SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id = v_new_conn_id));
  INSERT INTO _r VALUES ('Y2c replay registra mcp_connection_revoked_refresh_replay em org_activity_log',
    EXISTS (SELECT 1 FROM public.org_activity_log
             WHERE org_id = v_org AND event_type = 'mcp_connection_revoked_refresh_replay'));
END $$;

-- Y3: refresh token EXPIRADO -> falha, sem revogar nada.
DO $$
DECLARE
  v_org         uuid;
  v_owner       uuid := gen_random_uuid();
  v_conn_id     uuid;
  v_client_id   text;
  v_plaintext   text := 'dzp_mcp_y3_plaintext_000000000000001';
  v_verifier    text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge   text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect    text := 'https://y3.example.com/cb';
  v_code        text;
  v_auth_result jsonb;
  v_refresh     text;
  v_result      jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_y3__', '__test-mcp-oauth-y3-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'y3-conn', 'pfx_y3_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('y3-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  v_auth_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);
  v_refresh := v_auth_result->>'refresh_token';

  UPDATE public.mcp_oauth_refresh_tokens
     SET expires_at = now() - interval '1 day'
   WHERE token_hash = encode(sha256(convert_to(v_refresh, 'UTF8')), 'hex');

  v_result := public.redeem_mcp_refresh_token(v_refresh, v_client_id);

  INSERT INTO _r VALUES ('Y3a refresh token expirado é recusado', v_result ? 'error');
  INSERT INTO _r VALUES ('Y3b conexão NÃO revogada (expiração normal não é sinal de vazamento)',
    (SELECT revoked_at IS NULL FROM public.api_tokens WHERE id = v_conn_id));
END $$;

-- Y4: client_id no refresh não bate com o client_id original do refresh token.
DO $$
DECLARE
  v_org              uuid;
  v_owner            uuid := gen_random_uuid();
  v_conn_id          uuid;
  v_client_id        text;
  v_other_client_id  text;
  v_plaintext        text := 'dzp_mcp_y4_plaintext_000000000000001';
  v_verifier         text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge        text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect         text := 'https://y4.example.com/cb';
  v_code             text;
  v_auth_result      jsonb;
  v_refresh          text;
  v_result           jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_y4__', '__test-mcp-oauth-y4-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'y4-conn', 'pfx_y4_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id       := (public.register_mcp_oauth_client('y4-client', ARRAY[v_redirect]))->>'client_id';
  v_other_client_id := (public.register_mcp_oauth_client('y4-other-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  v_auth_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);
  v_refresh := v_auth_result->>'refresh_token';

  v_result := public.redeem_mcp_refresh_token(v_refresh, v_other_client_id);

  INSERT INTO _r VALUES ('Y4 client_id divergente no refresh é recusado', v_result ? 'error');
END $$;

-- Y5 (MINOR, achado da revisão de segurança): a lógica de revoke em cadeia (join por chain_id, sem
-- recursão) tem que generalizar além de 2 gerações. Cadeia de 3: code -> refresh1 -> refresh2 ->
-- refresh3 (conexão c3, ATIVA). Reusar o refresh MAIS ANTIGO da cadeia (refresh1, já rotacionado há
-- 2 gerações) tem que revogar c3 também, não só c1/c2 (que já estariam revogados pelas rotações
-- normais) -- prova que o join por chain_id realmente cobre a cadeia INTEIRA, não só o nó seguinte.
DO $$
DECLARE
  v_org          uuid;
  v_owner        uuid := gen_random_uuid();
  v_conn_id      uuid;
  v_client_id    text;
  v_plaintext    text := 'dzp_mcp_y5_plaintext_000000000000001';
  v_verifier     text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge    text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect     text := 'https://y5.example.com/cb';
  v_code         text;
  v_auth_result  jsonb;
  v_refresh1     text;
  v_result1      jsonb;
  v_refresh2     text;
  v_result2      jsonb;
  v_refresh3     text;
  v_conn3_id     uuid;
  v_result       jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_y5__', '__test-mcp-oauth-y5-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'y5-conn', 'pfx_y5_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('y5-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  -- Geração 1: code -> refresh1 (conexão v_conn_id).
  v_auth_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);
  v_refresh1 := v_auth_result->>'refresh_token';

  -- Geração 2: refresh1 -> refresh2 (conexão nova, v_conn_id revogada).
  v_result1 := public.redeem_mcp_refresh_token(v_refresh1, v_client_id);
  v_refresh2 := v_result1->>'refresh_token';

  -- Geração 3: refresh2 -> refresh3 (conexão v_conn3_id, ATIVA -- a ponta corrente da cadeia).
  v_result2 := public.redeem_mcp_refresh_token(v_refresh2, v_client_id);
  v_refresh3 := v_result2->>'refresh_token';
  SELECT id INTO v_conn3_id FROM public.api_tokens
   WHERE token_hash = encode(sha256(convert_to(v_result2->>'access_token', 'UTF8')), 'hex');

  -- Replay do refresh MAIS ANTIGO (2 gerações atrás) -> falha, e a conexão da 3a geração (a única
  -- ainda ativa da cadeia inteira) também é revogada.
  v_result := public.redeem_mcp_refresh_token(v_refresh1, v_client_id);

  INSERT INTO _r VALUES ('Y5a replay de refresh de 2 gerações atrás é recusado', v_result ? 'error');
  INSERT INTO _r VALUES ('Y5b replay revoga a conexão da 3a geração (ponta corrente da cadeia)',
    (SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id = v_conn3_id));
END $$;

-- Y6 (CRITICAL, achado da revisão de segurança -- cenário completo do fix): revogar a conexão pelo
-- caminho NORMAL (tela "API e Integrações" -> revoke_api_token, aqui simulado por UPDATE direto)
-- NÃO pode ser "desfeito" por um refresh token ainda válido e não expirado -- é exatamente o
-- cenário real que motivou o CRITICAL (usuário suspeita de vazamento, clica "Revogar", mas quem já
-- tinha o refresh token conseguia recriar a conexão mesmo assim, antes do fix).
DO $$
DECLARE
  v_org         uuid;
  v_owner       uuid := gen_random_uuid();
  v_conn_id     uuid;
  v_client_id   text;
  v_plaintext   text := 'dzp_mcp_y6_plaintext_000000000000001';
  v_verifier    text := 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  v_challenge   text := 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  v_redirect    text := 'https://y6.example.com/cb';
  v_code        text;
  v_auth_result jsonb;
  v_refresh     text;
  v_result      jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_y6__', '__test-mcp-oauth-y6-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'y6-conn', 'pfx_y6_conn',
            encode(sha256(convert_to(v_plaintext, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  v_client_id := (public.register_mcp_oauth_client('y6-client', ARRAY[v_redirect]))->>'client_id';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_code := public.create_mcp_authorization_code(v_conn_id, v_plaintext, v_client_id, v_redirect, v_challenge, NULL);
  RESET ROLE;

  v_auth_result := public.redeem_mcp_authorization_code(v_code, v_verifier, v_client_id, v_redirect, NULL);
  v_refresh := v_auth_result->>'refresh_token';

  -- Revoga a conexão pelo caminho normal (estado que revoke_api_token produziria) -- o refresh
  -- token em si continua válido (rotated_to/revoked_at NULL, dentro do prazo de 90 dias).
  UPDATE public.api_tokens SET revoked_at = now() WHERE id = v_conn_id;

  v_result := public.redeem_mcp_refresh_token(v_refresh, v_client_id);

  INSERT INTO _r VALUES ('Y6 conexão revogada pelo caminho normal impede o refresh (CRITICAL)', v_result ? 'error');
END $$;

-- -- Z1-Z3: revoke_mcp_oauth_token (RFC 7009) -------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_org          uuid;
  v_owner        uuid := gen_random_uuid();
  v_access_conn  uuid;
  v_refresh_conn uuid;
  v_access_plain text := 'dzp_mcp_z1_plaintext_000000000000001';
  v_refresh_plain text := 'dzp_mcp_rt_z2_plaintext_0000000000001';
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_z__', '__test-mcp-oauth-z-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;
  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  -- Z1: revoga um access_token real.
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'z1-conn', 'pfx_z1_conn',
            encode(sha256(convert_to(v_access_plain, 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_access_conn;

  PERFORM public.revoke_mcp_oauth_token(v_access_plain, 'access_token');

  INSERT INTO _r VALUES ('Z1 revoke_mcp_oauth_token revoga um access_token real',
    (SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id = v_access_conn));

  -- Z2: revoga um refresh_token real -- a conexão associada NÃO precisa ser revogada só por isso.
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'z2-conn', 'pfx_z2_conn',
            encode(sha256(convert_to('dzp_mcp_z2_access_0000000000000001', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_refresh_conn;

  INSERT INTO public.mcp_oauth_refresh_tokens (token_hash, client_id, connection_id, chain_id, expires_at)
  VALUES (
    encode(sha256(convert_to(v_refresh_plain, 'UTF8')), 'hex'),
    (public.register_mcp_oauth_client('z2-client', ARRAY['https://z2.example.com/cb']))->>'client_id',
    v_refresh_conn, gen_random_uuid(), now() + interval '90 days'
  );

  PERFORM public.revoke_mcp_oauth_token(v_refresh_plain, 'refresh_token');

  INSERT INTO _r VALUES ('Z2a revoke_mcp_oauth_token revoga um refresh_token real',
    (SELECT revoked_at IS NOT NULL FROM public.mcp_oauth_refresh_tokens
      WHERE token_hash = encode(sha256(convert_to(v_refresh_plain, 'UTF8')), 'hex')));
  INSERT INTO _r VALUES ('Z2b revogar o refresh NÃO revoga a conexão associada',
    (SELECT revoked_at IS NULL FROM public.api_tokens WHERE id = v_refresh_conn));

  -- Z3: token desconhecido -> RETURNS void sem erro (RFC 7009).
  PERFORM public.revoke_mcp_oauth_token('token-completamente-desconhecido-xxxxxxxx', NULL);
  INSERT INTO _r VALUES ('Z3 token desconhecido não lança exceção (RFC 7009)', true);
END $$;

-- -- Verificação de grants (Task 2): as 4 roles nas 3 funções novas -- SÓ service_role --------------------------------------------------
INSERT INTO _r VALUES ('G7 redeem_mcp_authorization_code: só service_role, nunca anon/authenticated/PUBLIC',
  has_function_privilege('service_role', 'public.redeem_mcp_authorization_code(text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.redeem_mcp_authorization_code(text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.redeem_mcp_authorization_code(text,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.redeem_mcp_authorization_code(text,text,text,text,text)', 'EXECUTE'));

INSERT INTO _r VALUES ('G8 redeem_mcp_refresh_token: só service_role, nunca anon/authenticated/PUBLIC',
  has_function_privilege('service_role', 'public.redeem_mcp_refresh_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.redeem_mcp_refresh_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.redeem_mcp_refresh_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.redeem_mcp_refresh_token(text,text)', 'EXECUTE'));

INSERT INTO _r VALUES ('G9 revoke_mcp_oauth_token: só service_role, nunca anon/authenticated/PUBLIC',
  has_function_privilege('service_role', 'public.revoke_mcp_oauth_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.revoke_mcp_oauth_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.revoke_mcp_oauth_token(text,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.revoke_mcp_oauth_token(text,text)', 'EXECUTE'));

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
