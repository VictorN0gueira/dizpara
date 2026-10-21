-- ============================================================
-- MCP OAuth -- limpeza automática de mcp_oauth_authorization_codes e mcp_oauth_refresh_tokens.
-- Cobre a migration 622_mcp_oauth_cleanup_cron.sql (achado Important da revisão final de banco do
-- Plano 3/N, docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md).
--
-- SELF-CONTIDO: cria as próprias orgs/usuários efêmeros dentro da transação via o bypass
-- _direct_creation (handle_new_user, migration 384:52-55 -- raw_user_meta_data->>'_direct_creation'
-- = 'true' vira no-op no trigger on_auth_user_created). Nenhum dado real é lido nem tocado.
--
-- Rodar manualmente via psql: BEGIN;, colar o script inteiro, conferir a tabela _r, e SEMPRE
-- finalizar com ROLLBACK; (nunca COMMIT).
--
-- O que prova (testa a LÓGICA das 2 queries DELETE diretamente -- copiadas literalmente da
-- migration 622 -- sem depender do agendamento do pg_cron de fato disparar):
--   C1   mcp_oauth_authorization_codes: código expirado há MAIS de 1h (connection_id existente,
--        não-órfão) é removido pela query de limpeza
--   C2   código expirado há MENOS de 1h (ainda dentro da folga) NÃO é removido
--   C3   código cujo connection_id NÃO existe em api_tokens (órfão), mesmo com expires_at no
--        futuro, é removido
--   C4   código válido (não expirado, connection_id existente) NÃO é removido
--   C5   mcp_oauth_refresh_tokens: token revogado há MAIS de 90 dias (não expirado, connection_id
--        existente) é removido
--   C6   token revogado há MENOS de 90 dias NÃO é removido
--   C7   token órfão (connection_id não existe em api_tokens), mesmo sem estar revogado/expirado,
--        é removido
--   C8   token válido (nunca revogado, não expirado, connection_id existente) NÃO é removido
--   C9   (bônus, cobre o segundo ramo do OR que C5-C8 não exercitam) token nunca revogado mas
--        EXPIRADO há mais de 90 dias é removido
--   T1-T2  os 2 cron.schedule(...) da migration 622 (texto idêntico, copiado literalmente) rodam
--        sem erro e deixam o job correspondente em cron.job com o schedule esperado -- dry-run
--        agenda/testa a chamada de verdade, o que é esperado e aceitável aqui porque o controlador
--        SEMPRE roda isto com ROLLBACK; no final.
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (check_name text, ok boolean);

-- Tabela auxiliar pra compartilhar client_id/connection_id entre os blocos DO abaixo (cada DO $$
-- tem seu próprio escopo de variáveis -- mesma necessidade que levou _r a ser uma TEMP TABLE
-- top-level em vez de uma variável local).
CREATE TEMP TABLE _ctx (client_id text, conn_id uuid);

-- -- Setup: 1 client OAuth (FK obrigatória de client_id nas 2 tabelas) + 1 conexão MCP real
-- -- (org/usuário efêmeros) pra representar o caso "connection_id existe" nos testes abaixo --------
DO $$
DECLARE
  v_org     uuid;
  v_owner   uuid := gen_random_uuid();
  v_conn_id uuid;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES (v_owner, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_oauth_cleanup__', '__test-mcp-oauth-cleanup-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;

  INSERT INTO public.profiles (id, org_id, role) VALUES (v_owner, v_org, 'owner');

  INSERT INTO public.mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method)
  VALUES ('mcp_client_cleanup_test_0000000', 'cleanup-cron-test-client',
          ARRAY['https://cleanup-test.example.com/cb'], 'none');

  -- Conexão MCP real/ativa -- representa "connection_id existe em api_tokens" nos testes C1/C2/C4/C6/C8.
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_owner, 'cleanup-test-conn', 'pfx_cleanup_tst',
            encode(sha256(convert_to('cleanup-test-conn', 'UTF8')), 'hex'), ARRAY['leads:read'], 'mcp')
    RETURNING id INTO v_conn_id;

  INSERT INTO _ctx VALUES ('mcp_client_cleanup_test_0000000', v_conn_id);
END $$;

-- -- C1-C4: mcp_oauth_authorization_codes -----------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
  v_conn_id   uuid;
  v_orphan_id uuid := gen_random_uuid();
BEGIN
  SELECT client_id, conn_id INTO v_client_id, v_conn_id FROM _ctx;

  INSERT INTO public.mcp_oauth_authorization_codes
    (code_hash, client_id, redirect_uri, code_challenge, connection_id, expires_at)
  VALUES
    -- C1: expirado há mais de 1h, connection_id EXISTE (isola o ramo "expirado" do OR).
    ('cleanup_c1_code_hash', v_client_id, 'https://cleanup-test.example.com/cb', repeat('a', 43),
     v_conn_id, now() - interval '2 hours'),
    -- C2: expirado há menos de 1h (ainda na folga), connection_id EXISTE.
    ('cleanup_c2_code_hash', v_client_id, 'https://cleanup-test.example.com/cb', repeat('a', 43),
     v_conn_id, now() - interval '10 minutes'),
    -- C3: NÃO expirado (futuro), connection_id ÓRFÃO (isola o ramo "órfão" do OR).
    ('cleanup_c3_code_hash', v_client_id, 'https://cleanup-test.example.com/cb', repeat('a', 43),
     v_orphan_id, now() + interval '1 hour'),
    -- C4: NÃO expirado, connection_id EXISTE -- não deve ser tocado por nenhum ramo.
    ('cleanup_c4_code_hash', v_client_id, 'https://cleanup-test.example.com/cb', repeat('a', 43),
     v_conn_id, now() + interval '1 hour');

  -- Query DELETE copiada literalmente da migration 622 (mesmo texto, mesmas condições).
  DELETE FROM public.mcp_oauth_authorization_codes
   WHERE expires_at < now() - interval '1 hour'
      OR NOT EXISTS (
           SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_authorization_codes.connection_id
         );

  INSERT INTO _r VALUES ('C1 código expirado há mais de 1h é removido',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_authorization_codes WHERE code_hash = 'cleanup_c1_code_hash'));
  INSERT INTO _r VALUES ('C2 código expirado há menos de 1h NÃO é removido',
    EXISTS (SELECT 1 FROM public.mcp_oauth_authorization_codes WHERE code_hash = 'cleanup_c2_code_hash'));
  INSERT INTO _r VALUES ('C3 código órfão (connection_id inexistente) é removido mesmo não expirado',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_authorization_codes WHERE code_hash = 'cleanup_c3_code_hash'));
  INSERT INTO _r VALUES ('C4 código válido (não expirado, connection_id existe) NÃO é removido',
    EXISTS (SELECT 1 FROM public.mcp_oauth_authorization_codes WHERE code_hash = 'cleanup_c4_code_hash'));
END $$;

-- -- C5-C9: mcp_oauth_refresh_tokens -----------------------------------------------------------------
DO $$
DECLARE
  v_client_id text;
  v_conn_id   uuid;
  v_orphan_id uuid := gen_random_uuid();
  v_chain     uuid := gen_random_uuid();
BEGIN
  SELECT client_id, conn_id INTO v_client_id, v_conn_id FROM _ctx;

  INSERT INTO public.mcp_oauth_refresh_tokens
    (token_hash, client_id, connection_id, chain_id, expires_at, revoked_at)
  VALUES
    -- C5: revogado há mais de 90 dias, NÃO expirado, connection_id EXISTE (isola o ramo "revogado").
    ('cleanup_c5_refresh_hash', v_client_id, v_conn_id, v_chain, now() + interval '1 day',
     now() - interval '91 days'),
    -- C6: revogado há menos de 90 dias, NÃO expirado, connection_id EXISTE.
    ('cleanup_c6_refresh_hash', v_client_id, v_conn_id, v_chain, now() + interval '1 day',
     now() - interval '10 days'),
    -- C7: NUNCA revogado, NÃO expirado, connection_id ÓRFÃO (isola o ramo "órfão").
    ('cleanup_c7_refresh_hash', v_client_id, v_orphan_id, v_chain, now() + interval '1 day', NULL),
    -- C8: NUNCA revogado, NÃO expirado, connection_id EXISTE -- não deve ser tocado por nenhum ramo.
    ('cleanup_c8_refresh_hash', v_client_id, v_conn_id, v_chain, now() + interval '1 day', NULL),
    -- C9 (bônus): NUNCA revogado, mas EXPIRADO há mais de 90 dias, connection_id EXISTE (isola o
    -- ramo "expires_at", que C5-C8 não exercitam -- o cron também precisa limpar tokens que nunca
    -- chegaram a ser revogados/rotacionados e só venceram pelo prazo normal de 90 dias).
    ('cleanup_c9_refresh_hash', v_client_id, v_conn_id, v_chain, now() - interval '91 days', NULL);

  -- Query DELETE copiada literalmente da migration 622 (mesmo texto, mesmas condições).
  DELETE FROM public.mcp_oauth_refresh_tokens
   WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '90 days')
      OR expires_at < now() - interval '90 days'
      OR NOT EXISTS (
           SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_refresh_tokens.connection_id
         );

  INSERT INTO _r VALUES ('C5 refresh token revogado há mais de 90 dias é removido',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_refresh_tokens WHERE token_hash = 'cleanup_c5_refresh_hash'));
  INSERT INTO _r VALUES ('C6 refresh token revogado há menos de 90 dias NÃO é removido',
    EXISTS (SELECT 1 FROM public.mcp_oauth_refresh_tokens WHERE token_hash = 'cleanup_c6_refresh_hash'));
  INSERT INTO _r VALUES ('C7 refresh token órfão é removido mesmo não revogado/expirado',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_refresh_tokens WHERE token_hash = 'cleanup_c7_refresh_hash'));
  INSERT INTO _r VALUES ('C8 refresh token válido (nunca revogado, não expirado, connection_id existe) NÃO é removido',
    EXISTS (SELECT 1 FROM public.mcp_oauth_refresh_tokens WHERE token_hash = 'cleanup_c8_refresh_hash'));
  INSERT INTO _r VALUES ('C9 (bônus) refresh token nunca revogado mas expirado há mais de 90 dias é removido',
    NOT EXISTS (SELECT 1 FROM public.mcp_oauth_refresh_tokens WHERE token_hash = 'cleanup_c9_refresh_hash'));
END $$;

-- -- T1-T2: os 2 cron.schedule(...) da migration 622 rodam sem erro e aparecem em cron.job -----------
-- Texto idêntico ao da migration 622 (inclusive o nome do job) -- se já tiver sido aplicada nesta
-- mesma transação de dry-run, cron.schedule faz upsert pelo nome do job (mesmo comportamento que
-- este projeto já depende em 165_fix_cron_settings.sql, que reagenda 'dizpara-generate-blog-post'
-- por cima de um job homônimo criado pela migration anterior); se ainda não tiver sido aplicada,
-- cria o job do zero. Em qualquer um dos 2 casos, não deve lançar exceção.
DO $$
DECLARE
  v_ok1 boolean := true;
  v_ok2 boolean := true;
BEGIN
  BEGIN
    PERFORM cron.schedule(
      'dizpara-mcp-oauth-codes-cleanup',
      '*/30 * * * *',
      $cron_cmd$ DELETE FROM public.mcp_oauth_authorization_codes
         WHERE expires_at < now() - interval '1 hour'
            OR NOT EXISTS (
                 SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_authorization_codes.connection_id
               ); $cron_cmd$
    );
  EXCEPTION WHEN OTHERS THEN
    v_ok1 := false;
  END;

  BEGIN
    PERFORM cron.schedule(
      'dizpara-mcp-oauth-refresh-cleanup',
      '0 4 * * *',
      $cron_cmd$ DELETE FROM public.mcp_oauth_refresh_tokens
         WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '90 days')
            OR expires_at < now() - interval '90 days'
            OR NOT EXISTS (
                 SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_refresh_tokens.connection_id
               ); $cron_cmd$
    );
  EXCEPTION WHEN OTHERS THEN
    v_ok2 := false;
  END;

  INSERT INTO _r VALUES ('T1a cron.schedule(dizpara-mcp-oauth-codes-cleanup) roda sem erro', v_ok1);
  INSERT INTO _r VALUES ('T1b job dizpara-mcp-oauth-codes-cleanup aparece em cron.job com schedule */30 * * * *',
    EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-mcp-oauth-codes-cleanup' AND schedule = '*/30 * * * *'));
  INSERT INTO _r VALUES ('T2a cron.schedule(dizpara-mcp-oauth-refresh-cleanup) roda sem erro', v_ok2);
  INSERT INTO _r VALUES ('T2b job dizpara-mcp-oauth-refresh-cleanup aparece em cron.job com schedule 0 4 * * *',
    EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dizpara-mcp-oauth-refresh-cleanup' AND schedule = '0 4 * * *'));
END $$;

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
