-- ============================================================
-- MCP — api_tokens.kind + limite mcp_connections (plan_resource_limit)
-- Cobre a migration 613_mcp_connections.sql (plano docs/superpowers/plans/2026-10-18-mcp-server-plan.md, Task 2).
--
-- SELF-CONTIDO: cria a própria org e o token efêmeros dentro da transação; a única dependência
-- externa é 1 linha qualquer de auth.users (só como FK de created_by). Nenhum dado real é lido.
--
-- Rodar manualmente via psql: BEGIN;, colar o script inteiro, conferir a tabela _r, e SEMPRE
-- finalizar com ROLLBACK; (nunca COMMIT).
--
-- O que prova:
--   Seção 1 (L1-L5)  plan_resource_limit(plano, 'mcp_connections') = 0/1/3/10 para basico/inicial/pro/business,
--                    e 0 para qualquer outro valor
--   Seção 1 (K1-K2)  api_tokens.kind tem default 'api' e o CHECK rejeita valor fora de ('api','mcp')
--   Seção 2 (T1-T3)  limite de conexões MCP por kind: 2ª conexão bloqueada, tokens de API não consomem
--                    esse limite, conexão revogada libera vaga
-- ============================================================

BEGIN;

CREATE TEMP TABLE _r (check_name text, ok boolean);

-- -- Seção 1: kind + plan_resource_limit ----------------------------------------------------------------------------------------
INSERT INTO _r VALUES ('L1 basico=0',   public.plan_resource_limit('basico','mcp_connections') = 0);
INSERT INTO _r VALUES ('L2 inicial=1',  public.plan_resource_limit('inicial','mcp_connections') = 1);
INSERT INTO _r VALUES ('L3 pro=3',      public.plan_resource_limit('pro','mcp_connections') = 3);
INSERT INTO _r VALUES ('L4 business=10', public.plan_resource_limit('business','mcp_connections') = 10);
INSERT INTO _r VALUES ('L5 plano_invalido=0', public.plan_resource_limit('nao_existe','mcp_connections') = 0);

DO $$
DECLARE
  v_org  uuid;
  v_user uuid;
  v_kind text;
BEGIN
  SELECT id INTO v_user FROM auth.users LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (só usado como FK)';
  END IF;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_kind__', '__test-mcp-kind-' || gen_random_uuid()::text, 'business')
  RETURNING id INTO v_org;

  -- K1: kind default 'api'
  -- token_hash precisa ser sha256 hex minúsculo de 64 chars (CHECK api_tokens_token_hash_check) e
  -- token_prefix de 8 a 32 chars (CHECK char_length); mesmo formato que create_api_token (migration 567).
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes)
    VALUES (v_org, v_user, 'k1', 'pfx_k1_xx', encode(sha256(convert_to('k1','UTF8')),'hex'), ARRAY['leads:read']) RETURNING kind INTO v_kind;
  INSERT INTO _r VALUES ('K1 kind default api', v_kind = 'api');

  -- K2: kind inválido é rejeitado pelo CHECK
  BEGIN
    INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
      VALUES (v_org, v_user, 'k2', 'pfx_k2_xx', encode(sha256(convert_to('k2','UTF8')),'hex'), ARRAY['leads:read'], 'bogus');
    INSERT INTO _r VALUES ('K2 kind invalido rejeitado', false);
  EXCEPTION WHEN check_violation THEN
    INSERT INTO _r VALUES ('K2 kind invalido rejeitado', true);
  END;
END $$;

-- -- Seção 2: trigger de limite por kind ----------------------------------------------------------------------------------------
-- Org em plano 'inicial': limite mcp=1, limite api=2 (valores DIFERENTES de propósito, para provar isolamento).
-- api_tokens tem CHECKs: token_hash ~ '^[0-9a-f]{64}$' (encode(sha256(...),'hex')) e token_prefix com 8 a 32 chars.
DO $$
DECLARE
  v_org  uuid;
  v_user uuid;
BEGIN
  SELECT id INTO v_user FROM auth.users LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (só usado como FK)';
  END IF;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_limit__', '__test-mcp-limit-' || gen_random_uuid()::text, 'inicial')
  RETURNING id INTO v_org;

  -- T1: 1ª conexão MCP passa, 2ª é bloqueada
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'mcp-1', 'pfx_mcp_1', encode(sha256(convert_to('t3-m1','UTF8')),'hex'), ARRAY['leads:read'], 'mcp');
  BEGIN
    INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
      VALUES (v_org, v_user, 'mcp-2', 'pfx_mcp_2', encode(sha256(convert_to('t3-m2','UTF8')),'hex'), ARRAY['leads:read'], 'mcp');
    INSERT INTO _r VALUES ('T1 2a conexao mcp bloqueada', false);
  EXCEPTION WHEN check_violation THEN
    INSERT INTO _r VALUES ('T1 2a conexao mcp bloqueada', true);
  END;

  -- T2: ter 1 conexão mcp não consome o limite de api_tokens (limite=2, 2 tokens de api devem caber)
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'api-1', 'pfx_api_1', encode(sha256(convert_to('t3-a1','UTF8')),'hex'), ARRAY['leads:read'], 'api');
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'api-2', 'pfx_api_2', encode(sha256(convert_to('t3-a2','UTF8')),'hex'), ARRAY['leads:read'], 'api');
  INSERT INTO _r VALUES ('T2 2 tokens api cabem com 1 mcp presente',
    (SELECT count(*) FROM public.api_tokens WHERE org_id = v_org AND kind = 'api' AND revoked_at IS NULL) = 2);

  -- T3: revogar a conexão mcp libera vaga pra uma nova
  UPDATE public.api_tokens SET revoked_at = now() WHERE org_id = v_org AND kind = 'mcp' AND name = 'mcp-1';
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'mcp-3', 'pfx_mcp_3', encode(sha256(convert_to('t3-m3','UTF8')),'hex'), ARRAY['leads:read'], 'mcp');
  INSERT INTO _r VALUES ('T3 revogada nao conta, nova conexao passa', true); -- chega aqui = passou
END $$;

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
