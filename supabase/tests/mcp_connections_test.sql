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

-- -- Seção 4: interruptor global (mcp_config) + liga/desliga por org ------------------------------------------------------------
-- Cobre a migration 613 (Task 5). Tudo dentro de UM DO block: PERFORM e BEGIN/EXCEPTION só existem em plpgsql, e _r
-- (TEMP, dono = sessão de teste) só pode ser escrita ANTES do SET ROLE / DEPOIS do RESET ROLE.
--
-- is_platform_admin() (migration 322) resolve auth.uid() = claim 'sub' do request.jwt.claims e confere platform_admins.
-- Então o admin de teste é um auth.users real inserido em platform_admins (FK exige usuário existente; ROLLBACK desfaz) e
-- o não-admin é um uuid qualquer fora de platform_admins (não precisa existir em auth.users, só vai no claim).
--
-- mcp_set_config(..., p_open_now=true) só CONFIRMA a vigência passada; o COALESCE mantém effective_at NULL se ela
-- não for passada. Por isso G3 passa uma vigência explícita no passado (now() - 1 min), que é o que 'abrir agora' quer dizer.
DO $$
DECLARE
  v_admin       uuid;
  v_user        uuid := gen_random_uuid();
  v_org_pro     uuid;
  v_org_basico  uuid;
  v_blocked     boolean := false;
BEGIN
  SELECT id INTO v_admin FROM auth.users LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'nenhum auth.users encontrado -- rode este teste num banco com pelo menos 1 usuário (só usado como FK)';
  END IF;
  INSERT INTO public.platform_admins (user_id, notes) VALUES (v_admin, '__test_mcp_config__')
    ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_cfg_pro__', '__test-mcp-cfg-pro-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org_pro;
  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_cfg_basico__', '__test-mcp-cfg-basico-' || gen_random_uuid()::text, 'basico')
  RETURNING id INTO v_org_basico;

  -- G1: 1 linha, desligado por padrão
  INSERT INTO _r VALUES ('G1 config singleton 1 linha', (SELECT count(*) FROM public.mcp_config) = 1);
  INSERT INTO _r VALUES ('G2 desligado por padrao', NOT public.mcp_enabled_for(v_org_pro));

  -- Ligar globalmente como platform admin, abrindo agora (vigência passada + p_open_now)
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM public.mcp_set_config(true, now() - interval '1 minute', NULL, true);
  RESET ROLE;

  INSERT INTO _r VALUES ('G3 habilitado para org pro', public.mcp_enabled_for(v_org_pro));
  INSERT INTO _r VALUES ('G4 bloqueado para org basico (limite 0)', NOT public.mcp_enabled_for(v_org_basico));

  UPDATE public.organizations SET mcp_disabled_at = now() WHERE id = v_org_pro;
  INSERT INTO _r VALUES ('G5 desligado por org vence o global', NOT public.mcp_enabled_for(v_org_pro));

  -- G6: não-admin não pode mexer no interruptor global (espera insufficient_privilege)
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.mcp_set_config(true);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  RESET ROLE;
  INSERT INTO _r VALUES ('G6 nao-admin bloqueado', v_blocked);
END $$;

-- -- Seção 5: RPCs de usuário (get_mcp_status, set_mcp_enabled, create_mcp_connection, list_mcp_connections) --------------------
-- Cobre a migration 613 (Task 6). Depende do interruptor global já ligado pela Seção 4 (mcp_config.enabled=true,
-- effective_at no passado -- now() fica fixo (= início da transação) durante toda a transação, CLAUDE.md -- então
-- "passado" continua valendo aqui, mesmo sem nenhum tempo real ter passado).
--
-- Precisa de uma org em plano 'pro' (limite mcp_connections=3) COM assinatura ATIVA: assert_org_payment_ok()
-- (593:38-55, lido nesta sessão) só barra quando current_setting('role',true)='authenticated' -- por isso TODA
-- chamada às 4 RPCs abaixo roda dentro de SET LOCAL ROLE authenticated, senão a guarda de pagamento nunca
-- dispararia nem no caso negativo (P1). org_payment_ok() (592:36-44) chama check_subscription_active(my_org_id())
-- (473:26-), que só devolve 'ok' com uma linha em subscriptions com status='active' -- organizations sozinha, sem
-- subscriptions, resolve 'no_subscription' (473:67-70).
--
-- Precisa de DOIS perfis reais e distintos (as 4 RPCs leem public.profiles via auth.uid()): v_owner (role='owner',
-- can_manage_api_tokens sempre true, 565:118) e v_member_comum (role='member', permissions='{}' por default
-- (246:19) -> can_manage_api_tokens cai no ELSE de api_profile_has_permission e não está na lista default
-- (565:121-124) -> false). auth.users só exige id (mesmo padrão de whatsapp_lead_identities_test.sql:74);
-- profiles exige id+org_id (role e permissions têm default).
--
-- IMPORTANTE (achado de leitura, não estava explícito no brief): todo UPDATE em public.organizations
-- (mcp_disabled_at, suspended_at) é feito FORA de SET LOCAL ROLE authenticated. Desde a migration 035
-- (lock_organizations_writes), authenticated só tem policy de SELECT em organizations -- toda mutação passa por
-- RPC SECURITY DEFINER (update_org_name, etc.); não existe nenhuma policy de UPDATE/INSERT/DELETE pra
-- authenticated/public nessa tabela (confirmado por grep em todas as migrations). Um UPDATE direto como
-- authenticated não dá erro, só afeta 0 linhas (RLS filtra silenciosamente) -- faria C3/P1 testarem a condição
-- errada (mcp_disabled_at/suspended_at nunca seriam realmente setados).
--
-- Não existe hoje nenhum teste SQL que já simule org inadimplente/cancelada (grep por assert_org_payment_ok e
-- payment_gate em supabase/tests/*.sql não acha nada) -- o cenário de P1 foi montado lendo ao vivo o corpo de
-- check_subscription_active (473:47-58): marcar organizations.suspended_at já devolve 'suspended' ANTES de
-- olhar a tabela subscriptions, sem precisar mexer em subscriptions.status pra este caso.
--
-- ACHADO (leitura ao vivo de public.handle_new_user(), versão corrente na migration 384:31-): um
-- INSERT INTO auth.users bruto (sem raw_user_meta_data), o padrão usado em whatsapp_lead_identities_test.sql:74,
-- dispara o trigger on_auth_user_created, que cai no CASO 3 (signup normal) e cria sozinho uma org + profile
-- (role='owner') + subscription PRA CADA linha nova -- isso colidiria com a PK de public.profiles(id) no INSERT
-- manual logo abaixo. O próprio handle_new_user já expõe o bypass usado por create-org-member (CASO 1,
-- 384:52-55): raw_user_meta_data->>'_direct_creation' = 'true' faz o trigger virar no-op (só RETURN new, sem
-- criar nada). Setamos essa flag nos 2 usuários efêmeros abaixo pra evitar a colisão.
DO $$
DECLARE
  v_owner        uuid := gen_random_uuid();
  v_member_comum uuid := gen_random_uuid();
  v_org_pro      uuid;
  v_result       jsonb;
  v_status       jsonb;
  v_count        integer;
  v_has_api1     boolean;
  v_blocked      boolean;
BEGIN
  INSERT INTO auth.users (id, raw_user_meta_data) VALUES
    (v_owner, '{"_direct_creation": true}'::jsonb),
    (v_member_comum, '{"_direct_creation": true}'::jsonb);

  INSERT INTO public.organizations (name, slug, plan)
  VALUES ('__test_mcp_rpc_pro__', '__test-mcp-rpc-pro-' || gen_random_uuid()::text, 'pro')
  RETURNING id INTO v_org_pro;

  INSERT INTO public.subscriptions (org_id, status) VALUES (v_org_pro, 'active');

  INSERT INTO public.profiles (id, org_id, role) VALUES
    (v_owner, v_org_pro, 'owner'),
    (v_member_comum, v_org_pro, 'member');

  -- S1 + C1: status inicial (used=0, limit=3 do plano pro, enabled=true) e create_mcp_connection cria o
  -- token com o prefixo certo.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_status := public.get_mcp_status();
  v_result := public.create_mcp_connection('agente-1', ARRAY['leads:read']);
  RESET ROLE;

  INSERT INTO _r VALUES ('S1 status inicial',
    v_status = jsonb_build_object('enabled', true, 'limit', 3, 'used', 0, 'plan', 'pro'));
  INSERT INTO _r VALUES ('C1 token comeca com dzp_mcp_', left(v_result->>'token', 8) = 'dzp_mcp_');

  -- C2: depois de criar 1 conexão, used=1.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_status := public.get_mcp_status();
  RESET ROLE;

  INSERT INTO _r VALUES ('C2 status used=1', (v_status->>'used')::int = 1);

  -- C3: org desliga o MCP explicitamente (mcp_disabled_at) -- create_mcp_connection bloqueia
  -- (mcp_enabled_for devolve false, RAISE EXCEPTION sem ERRCODE específico -> WHEN OTHERS).
  UPDATE public.organizations SET mcp_disabled_at = now() WHERE id = v_org_pro;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.create_mcp_connection('agente-2', ARRAY['leads:read']);
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;
  RESET ROLE;

  INSERT INTO _r VALUES ('C3 bloqueado com mcp desligado na org', v_blocked);

  UPDATE public.organizations SET mcp_disabled_at = NULL WHERE id = v_org_pro;

  -- L1 + R1: list_mcp_connections só mostra kind='mcp', MESMO dentro da MESMA org (um token 'api-1' em
  -- OUTRA org, como Section 2/Task 3 já tem, provaria pouco -- list_mcp_connections filtra por
  -- t.org_id = v_org de qualquer forma, então um token de outra org nunca apareceria independente do
  -- filtro de kind existir). Por isso inserimos um token kind='api' NESTA MESMA v_org_pro antes de
  -- listar: token_hash precisa ser sha256 hex de 64 chars e token_prefix entre 8 e 32 chars (CHECKs já
  -- documentados na Seção 2 deste arquivo).
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org_pro, v_owner, 'api-same-org', 'pfx_samorg1',
            encode(sha256(convert_to('same-org-api','UTF8')), 'hex'), ARRAY['leads:read'], 'api');

  -- revoke_api_token funciona pra conexão MCP (opera por id, não filtra kind) e libera a vaga (used volta a 0).
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM public.list_mcp_connections();
  SELECT EXISTS (SELECT 1 FROM public.list_mcp_connections() WHERE name = 'api-same-org') INTO v_has_api1;
  PERFORM public.revoke_api_token((v_result->>'id')::uuid);
  v_status := public.get_mcp_status();
  RESET ROLE;

  INSERT INTO _r VALUES ('L1 lista so mcp (mesma org tem 1 mcp + 1 api)', v_count = 1 AND NOT v_has_api1);
  INSERT INTO _r VALUES ('R1 revoke_api_token funciona pra mcp', (v_status->>'used')::int = 0);

  -- E1: membro comum (role='member', sem can_manage_api_tokens) não pode mexer no toggle da própria org.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_member_comum, 'role', 'authenticated')::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.set_mcp_enabled(false);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  RESET ROLE;

  INSERT INTO _r VALUES ('E1 membro comum bloqueado', v_blocked);

  -- P1 (check adicional pedido pelo Step 1 do brief): o portão de pagamento bloqueia create_mcp_connection do
  -- mesmo jeito que já bloqueia create_api_token (assert_org_payment_ok injetada em ambas). Reusa v_org_pro
  -- (ainda em dia até aqui) e desfaz a suspensão no final, pra não vazar pra nenhum check posterior.
  UPDATE public.organizations SET suspended_at = now() WHERE id = v_org_pro;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_blocked := false;
  BEGIN
    PERFORM public.create_mcp_connection('agente-payment-gate', ARRAY['leads:read']);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  RESET ROLE;

  INSERT INTO _r VALUES ('P1 payment gate bloqueia create_mcp_connection (org suspensa)', v_blocked);

  UPDATE public.organizations SET suspended_at = NULL WHERE id = v_org_pro;
END $$;

-- -- Verificação de grants (Step 5 do brief): as 4 roles em todo objeto novo desta migration --------------------------------------
-- mcp_config / mcp_config_events: só service_role, só SELECT -- toda escrita passa por mcp_set_config
-- (SECURITY DEFINER, roda com os privilégios do dono da função, não precisa de GRANT de escrita pra service_role).
INSERT INTO _r VALUES ('X1 mcp_config: so service_role (SELECT), anon/authenticated/PUBLIC sem nada, RLS ligado',
  has_table_privilege('service_role', 'public.mcp_config', 'SELECT')
  AND NOT has_table_privilege('service_role', 'public.mcp_config', 'INSERT')
  AND NOT has_table_privilege('service_role', 'public.mcp_config', 'UPDATE')
  AND NOT has_table_privilege('service_role', 'public.mcp_config', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.mcp_config', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_config', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_config', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_config'::regclass));

INSERT INTO _r VALUES ('X2 mcp_config_events: so service_role (SELECT), anon/authenticated/PUBLIC sem nada, RLS ligado',
  has_table_privilege('service_role', 'public.mcp_config_events', 'SELECT')
  AND NOT has_table_privilege('service_role', 'public.mcp_config_events', 'INSERT')
  AND NOT has_table_privilege('service_role', 'public.mcp_config_events', 'UPDATE')
  AND NOT has_table_privilege('service_role', 'public.mcp_config_events', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.mcp_config_events', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.mcp_config_events', 'SELECT')
  AND NOT has_table_privilege('public', 'public.mcp_config_events', 'SELECT')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_config_events'::regclass));

-- Funções internas: só service_role executa; anon/authenticated/PUBLIC sem nada.
INSERT INTO _r VALUES ('X3 mcp_enabled_for: so service_role',
  has_function_privilege('service_role', 'public.mcp_enabled_for(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.mcp_enabled_for(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.mcp_enabled_for(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.mcp_enabled_for(uuid)', 'EXECUTE'));

INSERT INTO _r VALUES ('X4 enforce_mcp_connections_limit: so service_role',
  has_function_privilege('service_role', 'public.enforce_mcp_connections_limit()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.enforce_mcp_connections_limit()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.enforce_mcp_connections_limit()', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.enforce_mcp_connections_limit()', 'EXECUTE'));

-- mcp_set_config: authenticated+service_role podem EXECUTAR (a função confere is_platform_admin() por dentro,
-- mesmo padrão de toda RPC "admin-gated" deste projeto); anon/PUBLIC sem nada.
INSERT INTO _r VALUES ('X5 mcp_set_config: authenticated+service_role, anon/PUBLIC sem nada',
  has_function_privilege('authenticated', 'public.mcp_set_config(boolean,timestamptz,uuid[],boolean)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.mcp_set_config(boolean,timestamptz,uuid[],boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.mcp_set_config(boolean,timestamptz,uuid[],boolean)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.mcp_set_config(boolean,timestamptz,uuid[],boolean)', 'EXECUTE'));

-- As 4 RPCs de usuário (Task 6): authenticated+service_role executam; anon/PUBLIC sem nada.
INSERT INTO _r VALUES ('X6 get_mcp_status: authenticated+service_role, anon/PUBLIC sem nada',
  has_function_privilege('authenticated', 'public.get_mcp_status()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_mcp_status()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.get_mcp_status()', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.get_mcp_status()', 'EXECUTE'));

INSERT INTO _r VALUES ('X7 set_mcp_enabled: authenticated+service_role, anon/PUBLIC sem nada',
  has_function_privilege('authenticated', 'public.set_mcp_enabled(boolean)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.set_mcp_enabled(boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.set_mcp_enabled(boolean)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.set_mcp_enabled(boolean)', 'EXECUTE'));

INSERT INTO _r VALUES ('X8 create_mcp_connection: authenticated+service_role, anon/PUBLIC sem nada',
  has_function_privilege('authenticated', 'public.create_mcp_connection(text,text[],integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.create_mcp_connection(text,text[],integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.create_mcp_connection(text,text[],integer)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.create_mcp_connection(text,text[],integer)', 'EXECUTE'));

INSERT INTO _r VALUES ('X9 list_mcp_connections: authenticated+service_role, anon/PUBLIC sem nada',
  has_function_privilege('authenticated', 'public.list_mcp_connections(boolean)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.list_mcp_connections(boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.list_mcp_connections(boolean)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'public.list_mcp_connections(boolean)', 'EXECUTE'));

SELECT * FROM _r ORDER BY check_name;

ROLLBACK;
