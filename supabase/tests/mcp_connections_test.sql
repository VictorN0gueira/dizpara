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
--   Seção 3 (V1-V2,   validate_api_token aceita o prefixo dzp_mcp_ e devolve kind='mcp'; prefixo
--            D0-D3)   desconhecido continua inválido; downgrade de plano (pro->inicial) com 3
--                    conexões no limite: só as N (=novo limite) mais antigas continuam valid:true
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

-- -- Seção 3: validate_api_token aceita kind='mcp' + limite por downgrade isolado por kind ----------------------------------------
-- Cobre a Task 4 do plano (validate_api_token devolve 'kind' no jsonb de sucesso; aceita o
-- prefixo dzp_mcp_ (8 chars) além de dzp_live_ (9 chars); o limite por downgrade usa
-- 'mcp_connections'+kind='mcp' quando a linha é kind='mcp', senão 'api_tokens'+kind='api' como
-- já era).
--
-- validate_api_token exige que o PERFIL do dono do token pertença à MESMA org do token
-- (profile_org_id = org_id) e tenha can_manage_api_tokens -- por isso o usuário arbitrário de
-- auth.users (só usado como FK nas Seções 1-2) tem org_id/role temporariamente redirecionados
-- pro org de teste AQUI DENTRO da transação, desfeitos pelo ROLLBACK no fim do arquivo (nenhum
-- dado real sobrevive). prevent_profile_sensitive_update (migration 504) bloqueia UPDATE de
-- role/org_id por padrão; o `role` GUC (current_setting('role')) é um parâmetro de sessão
-- DISTINTO de current_user/session_user e só é setado pelo PostgREST por requisição (via
-- `SET LOCAL role`) -- conectando direto via psql (ex.: `psql -U supabase_admin`),
-- current_setting('role', true) continua 'none', então o bypass por role NUNCA dispara aqui.
-- Por isso sinalizamos o bypass explícito que o próprio trigger já suporta desde a migration
-- 142: `PERFORM set_config('app.trusted_role_update', 'true', true)` imediatamente antes do
-- UPDATE -- o MESMO mecanismo que update_member_role() usa pra passar por este trigger.
DO $$
DECLARE
  v_org    uuid;
  v_user   uuid;
  v_token  text;
  v_result jsonb;
BEGIN
  SELECT id INTO v_user FROM auth.users LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (só usado como FK)';
  END IF;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_validate__', '__test-mcp-validate-' || gen_random_uuid()::text, 'business')
  RETURNING id INTO v_org;

  -- Redireciona o perfil pra esta org de teste como 'owner' (can_manage_api_tokens=true
  -- incondicionalmente pra owner, independente das permissions reais do perfil escolhido).
  -- set_config sinaliza o bypass de prevent_profile_sensitive_update (ver comentário da Seção 3).
  PERFORM set_config('app.trusted_role_update', 'true', true);
  UPDATE public.profiles SET org_id = v_org, role = 'owner' WHERE id = v_user;

  -- V1: token dzp_mcp_ válido devolve kind='mcp'
  v_token := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'v1', left(v_token,16), encode(sha256(convert_to(v_token,'UTF8')),'hex'), ARRAY['leads:read'], 'mcp');
  v_result := public.validate_api_token(v_token);
  INSERT INTO _r VALUES ('V1 kind mcp no retorno', (v_result->>'kind') = 'mcp');
  INSERT INTO _r VALUES ('V1b valid=true tambem', (v_result->>'valid')::boolean IS TRUE);

  -- V2: prefixo desconhecido nunca é válido (rejeitado só pelo formato, nem chega a tocar o banco)
  INSERT INTO _r VALUES ('V2 prefixo bogus invalido',
    (public.validate_api_token('dzp_bogus_' || repeat('a',64))->>'valid')::boolean IS NOT TRUE);
END $$;

-- Downgrade: org em 'pro' (limite mcp_connections=3) com 3 conexões MCP ativas -- já no
-- limite --, depois UPDATE organizations SET plan='inicial' (limite cai pra 1): as 2 MAIS NOVAS
-- devolvem {valid:false, reason:'plan_token_limit', limit:1}; a MAIS ANTIGA continua valid:true
-- (mesmo contrato já provado pra kind='api' desde a migration 579).
--
-- created_at é explícito e espaçado por INTERVAL: dentro da MESMA transação, now() é o INÍCIO
-- dela (CLAUDE.md) -- os 3 INSERTs teriam o MESMO created_at, e o desempate por id (uuid
-- aleatório via gen_random_uuid) não garantiria qual é "a mais antiga".
DO $$
DECLARE
  v_org   uuid;
  v_user  uuid;
  v_t_old text;
  v_t_mid text;
  v_t_new text;
  v_old   jsonb;
  v_mid   jsonb;
  v_new   jsonb;
BEGIN
  SELECT id INTO v_user FROM auth.users LIMIT 1;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (só usado como FK)';
  END IF;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_downgrade__', '__test-mcp-downgrade-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org;

  -- Mesmo bypass explicado na Seção 3 acima (prevent_profile_sensitive_update, migration 504).
  PERFORM set_config('app.trusted_role_update', 'true', true);
  UPDATE public.profiles SET org_id = v_org, role = 'owner' WHERE id = v_user;

  v_t_old := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_t_mid := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_t_new := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind, created_at)
    VALUES (v_org, v_user, 'mcp-old', left(v_t_old,16), encode(sha256(convert_to(v_t_old,'UTF8')),'hex'), ARRAY['leads:read'], 'mcp', now() - interval '3 minutes');
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind, created_at)
    VALUES (v_org, v_user, 'mcp-mid', left(v_t_mid,16), encode(sha256(convert_to(v_t_mid,'UTF8')),'hex'), ARRAY['leads:read'], 'mcp', now() - interval '2 minutes');
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind, created_at)
    VALUES (v_org, v_user, 'mcp-new', left(v_t_new,16), encode(sha256(convert_to(v_t_new,'UTF8')),'hex'), ARRAY['leads:read'], 'mcp', now() - interval '1 minute');

  -- As 3 cabem no limite do plano 'pro' (3) -- confirma que o setup está correto ANTES do downgrade.
  INSERT INTO _r VALUES ('D0 as 3 conexoes validas em pro (limite=3)',
    (public.validate_api_token(v_t_old)->>'valid')::boolean IS TRUE
    AND (public.validate_api_token(v_t_mid)->>'valid')::boolean IS TRUE
    AND (public.validate_api_token(v_t_new)->>'valid')::boolean IS TRUE);

  UPDATE public.organizations SET plan = 'inicial' WHERE id = v_org;

  v_old := public.validate_api_token(v_t_old);
  v_mid := public.validate_api_token(v_t_mid);
  v_new := public.validate_api_token(v_t_new);

  INSERT INTO _r VALUES ('D1 mais antiga continua valid=true apos downgrade', (v_old->>'valid')::boolean IS TRUE);
  -- 'kind' tem que vir JUNTO com plan_token_limit -- o gateway REST (auth.ts/authenticateToken)
  -- só revela o 402 distinto quando kind='api'; sem 'kind' aqui, essa checagem do lado TS fica
  -- sempre falsa (regressão real já achada uma vez: um token de API legítimo acima do limite
  -- caía no 401 genérico em vez do 402 esperado).
  INSERT INTO _r VALUES ('D2 do meio bloqueada por plan_token_limit limit=1 e kind=mcp',
    (v_mid->>'valid')::boolean IS NOT TRUE AND v_mid->>'reason' = 'plan_token_limit' AND (v_mid->>'limit')::int = 1
    AND v_mid->>'kind' = 'mcp');
  INSERT INTO _r VALUES ('D3 mais nova bloqueada por plan_token_limit limit=1 e kind=mcp',
    (v_new->>'valid')::boolean IS NOT TRUE AND v_new->>'reason' = 'plan_token_limit' AND (v_new->>'limit')::int = 1
    AND v_new->>'kind' = 'mcp');
END $$;

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
