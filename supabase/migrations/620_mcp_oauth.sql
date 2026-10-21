-- Migration 620: OAuth 2.1 para o servidor MCP da DizPara -- tabelas de bookkeeping (clients via
-- DCR, authorization codes de curta duração, refresh tokens) + RPCs de registro de cliente,
-- emissão de authorization code, troca de code/refresh por access token e revoke (RFC 7009).
-- Plano 3/N (docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md).
--
-- Task 1 (register_mcp_oauth_client/create_mcp_authorization_code) é PURAMENTE ADITIVA sobre
-- api_tokens -- só LÊ (confere connection_id/org_id), nunca escreve nem revoga. Task 2
-- (redeem_mcp_authorization_code/redeem_mcp_refresh_token/revoke_mcp_oauth_token) PASSA A
-- ESCREVER em api_tokens: insere uma linha nova a cada refresh bem-sucedido (o mesmo INSERT que
-- create_mcp_connection faria, inline -- Amendment 3 do plano vetou extrair um helper
-- compartilhado com a 613 já em produção) e revoga linhas existentes em 3 cenários de possível
-- vazamento de credencial (reuso de authorization_code, replay de refresh token já rotacionado,
-- chamada explícita a revoke_mcp_oauth_token). NUNCA chama create_mcp_connection/revoke_api_token
-- (613/567) em si -- só a tabela api_tokens que elas também usam, e nunca com auth.uid() (estas
-- RPCs rodam como service_role, sem sessão de usuário -- a prova de posse é o code/refresh token).

SET lock_timeout = '3s';

-- ── 1) Tabelas ───────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.mcp_oauth_clients (
  client_id                  text PRIMARY KEY,
  client_name                text NOT NULL,
  redirect_uris               text[] NOT NULL,
  token_endpoint_auth_method text NOT NULL DEFAULT 'none',
  created_at                 timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.mcp_oauth_clients IS
  'Clientes OAuth do servidor MCP registrados via DCR (RFC 7591, register_mcp_oauth_client). Só clients públicos (token_endpoint_auth_method=''none'') -- PKCE é obrigatório no authorization code flow.';

CREATE TABLE IF NOT EXISTS public.mcp_oauth_authorization_codes (
  code_hash      text PRIMARY KEY,
  client_id      text NOT NULL REFERENCES public.mcp_oauth_clients(client_id),
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  scopes         text[] NOT NULL DEFAULT '{}',
  connection_id  uuid NOT NULL,
  -- SEM NOT NULL (achado do dry-run real contra produção, Task 2): o contrato desta coluna
  -- sempre previa virar NULL no sucesso da troca (ver COMMENT ON TABLE logo abaixo, escrito
  -- ainda na Task 1 -- "zera esta coluna... no exato instante da troca bem-sucedida"), mas o
  -- NOT NULL original da Task 1 nunca foi ajustado pra permitir isso. redeem_mcp_authorization_code
  -- (Task 2) faz UPDATE ... SET pending_token = NULL no caminho de sucesso -- com NOT NULL esse
  -- UPDATE violava a constraint e travava TODA troca bem-sucedida.
  pending_token  text,
  resource       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

COMMENT ON TABLE public.mcp_oauth_authorization_codes IS
  'Authorization codes de curta duração (5 min, single-use) do fluxo OAuth do MCP. code_hash = sha256 hex do code devolvido ao cliente (nunca gravado em claro); pending_token = o token de conexão MCP em claro (dzp_mcp_...), devolvido ao cliente só na troca pelo access token via redeem_mcp_authorization_code (Task 2), que zera esta coluna (used_at preenchido) no exato instante da troca bem-sucedida.';

CREATE INDEX IF NOT EXISTS mcp_oauth_authorization_codes_client_id_idx
  ON public.mcp_oauth_authorization_codes (client_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_authorization_codes_connection_id_idx
  ON public.mcp_oauth_authorization_codes (connection_id);

CREATE TABLE IF NOT EXISTS public.mcp_oauth_refresh_tokens (
  token_hash    text PRIMARY KEY,
  client_id     text NOT NULL REFERENCES public.mcp_oauth_clients(client_id),
  connection_id uuid NOT NULL,
  -- chain_id agrupa TODA a linhagem de rotações derivadas de uma mesma troca de
  -- authorization_code original: gerado uma vez em redeem_mcp_authorization_code e copiado
  -- adiante a cada redeem_mcp_refresh_token. Não é possível "subir" a árvore a partir de
  -- rotated_to sozinho (ele só aponta pra FRENTE, pro substituto) -- chain_id é o jeito mais
  -- simples de achar TODAS as conexões de uma mesma linhagem (ativas ou já revogadas) numa
  -- query só, pra revogar a cadeia inteira quando um refresh token já rotacionado é reusado
  -- (Review Focus #4 do plano -- sinal de token roubado).
  chain_id      uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  rotated_to    text
);

COMMENT ON TABLE public.mcp_oauth_refresh_tokens IS
  'Refresh tokens rotativos do fluxo OAuth do MCP (rotated_to aponta pro hash do substituto; chain_id agrupa toda a linhagem derivada de uma mesma troca de authorization_code original -- replay de um token já rotacionado revoga TODAS as conexões do mesmo chain_id, não só a mais recente). Populada por redeem_mcp_authorization_code (nasce aqui, chain_id novo) e redeem_mcp_refresh_token (Task 2, chain_id herdado do nó anterior).';

CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_tokens_client_id_idx
  ON public.mcp_oauth_refresh_tokens (client_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_tokens_connection_id_idx
  ON public.mcp_oauth_refresh_tokens (connection_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_tokens_chain_id_idx
  ON public.mcp_oauth_refresh_tokens (chain_id);

-- RLS ligada, ZERO policies (nega tudo por padrão) -- só service_role toca estas tabelas
-- diretamente (ALTER DEFAULT PRIVILEGES do schema public já concede isso a service_role); todo
-- acesso de authenticated/anon passa pelas RPCs SECURITY DEFINER abaixo.
ALTER TABLE public.mcp_oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_oauth_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_oauth_refresh_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.mcp_oauth_clients FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mcp_oauth_authorization_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.mcp_oauth_refresh_tokens FROM PUBLIC, anon, authenticated;

-- ── 2) _mcp_oauth_valid_redirect_uri: https (qualquer host) OU http+localhost/127.0.0.1, sem fragmento ────────────────────────────
-- RFC 8252 (clientes nativos/CLI, o caso de uso do MCP): redirect_uri não deve carregar
-- fragmento; http:// só é seguro em loopback (o navegador/processo local é o próprio usuário).
-- Função pura (sem acesso a tabela) -- SECURITY INVOKER (default) é suficiente; quem a chama
-- (register_mcp_oauth_client, SECURITY DEFINER) já roda como o dono da migration, então o
-- REVOKE/GRANT abaixo é só defesa em profundidade (mesmo padrão aplicado a toda função nova
-- deste projeto, CLAUDE.md: ALTER DEFAULT PRIVILEGES concede EXECUTE a anon/authenticated por
-- padrão em qualquer função nova).
CREATE OR REPLACE FUNCTION public._mcp_oauth_valid_redirect_uri(p_uri text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_host text;
BEGIN
  IF p_uri IS NULL OR char_length(p_uri) = 0 OR char_length(p_uri) > 2000 THEN
    RETURN false;
  END IF;

  IF position('#' IN p_uri) > 0 THEN
    RETURN false;
  END IF;

  IF p_uri ~* '^https://[^/?#]+' THEN
    RETURN true;
  END IF;

  IF p_uri ~* '^http://' THEN
    v_host := lower(substring(p_uri FROM '^http://([^/:?#]+)'));
    RETURN v_host IN ('localhost', '127.0.0.1');
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public._mcp_oauth_valid_redirect_uri(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._mcp_oauth_valid_redirect_uri(text) TO service_role;

-- ── 3) register_mcp_oauth_client: Dynamic Client Registration (RFC 7591), sem autenticação ──────────────────────────────────────
-- Precisa ser chamável por um cliente MCP que ainda não tem NENHUMA credencial -- por isso
-- GRANT a anon também (não só authenticated/service_role). Fail-closed: o rate limit é
-- verificado ANTES do INSERT; se check_rate_limit (ou qualquer coisa antes dele) levantar
-- exceção, nada é commitado -- um erro no meio do caminho nunca vira passe livre.
CREATE OR REPLACE FUNCTION public.register_mcp_oauth_client(
  p_client_name text,
  p_redirect_uris text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name      text;
  v_uris      text[];
  v_uri       text;
  v_client_id text;
BEGIN
  v_name := btrim(coalesce(p_client_name, ''));
  IF char_length(v_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Nome do cliente deve ter entre 1 e 200 caracteres';
  END IF;

  v_uris := coalesce(p_redirect_uris, ARRAY[]::text[]);
  IF cardinality(v_uris) = 0 THEN
    RAISE EXCEPTION 'Informe ao menos um redirect_uri';
  END IF;
  IF cardinality(v_uris) > 10 THEN
    RAISE EXCEPTION 'No máximo 10 redirect_uris por cliente';
  END IF;

  FOREACH v_uri IN ARRAY v_uris LOOP
    IF NOT public._mcp_oauth_valid_redirect_uri(v_uri) THEN
      RAISE EXCEPTION 'redirect_uri inválido: % (use https://, ou http://localhost ou http://127.0.0.1, sem fragmento)', v_uri;
    END IF;
  END LOOP;

  -- Rate limit fixo e GLOBAL (a função não recebe IP -- um limite por IP é responsabilidade do
  -- gateway numa task futura). Chave fixa: 'mcp_oauth_register:' || 'global'.
  IF NOT public.check_rate_limit('mcp_oauth_register:global', 20, 3600) THEN
    RAISE EXCEPTION 'Muitas tentativas de registro de cliente. Tente novamente mais tarde.' USING ERRCODE = '54000';
  END IF;

  -- 128 bits de entropia, prefixo legível pra reconhecer no log/painel.
  v_client_id := 'mcp_client_' || encode(extensions.gen_random_bytes(16), 'hex');

  INSERT INTO public.mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method)
  VALUES (v_client_id, v_name, v_uris, 'none');

  RETURN jsonb_build_object(
    'client_id', v_client_id,
    'client_name', v_name,
    'redirect_uris', to_jsonb(v_uris),
    'token_endpoint_auth_method', 'none'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_mcp_oauth_client(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_mcp_oauth_client(text, text[]) TO anon, authenticated, service_role;

-- ── 4) create_mcp_authorization_code: emitida DEPOIS de create_mcp_connection (613) já ter criado a conexão ────────────────────────
-- GRANT só a authenticated (nunca anon -- exige sessão real; nunca service_role -- só uma sessão
-- de usuário de verdade chama isso, nunca o backend em nome de ninguém).
CREATE OR REPLACE FUNCTION public.create_mcp_authorization_code(
  p_connection_id uuid,
  p_plaintext_token text,
  p_client_id text,
  p_redirect_uri text,
  p_code_challenge text,
  p_resource text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid               uuid := auth.uid();
  v_org               uuid;
  v_role              text;
  v_perms             jsonb;
  v_conn_org          uuid;
  v_conn_scopes       text[];
  v_client_redirects  text[];
  v_code              text;
  v_code_hash         text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  -- Mesma regra de create_mcp_connection (613): qualquer membro com can_manage_api_tokens pode
  -- gerar o código pra uma conexão da própria org -- created_by NÃO é checado (não precisa ser
  -- quem criou a conexão).
  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar conexões MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Mensagem genérica -- a mesma pra "não existe" e "é de outra org" (não revela a existência de
  -- conexões alheias, mesmo padrão de revoke_api_token/567).
  SELECT t.org_id, t.scopes INTO v_conn_org, v_conn_scopes
    FROM public.api_tokens t
   WHERE t.id = p_connection_id AND t.kind = 'mcp';
  IF v_conn_org IS NULL OR v_conn_org <> v_org THEN
    RAISE EXCEPTION 'Conexão não encontrada';
  END IF;

  -- Correspondência EXATA (nunca prefixo/substring): redirect_uri precisa ser um elemento
  -- literal do array registrado no DCR para este client_id.
  SELECT c.redirect_uris INTO v_client_redirects
    FROM public.mcp_oauth_clients c
   WHERE c.client_id = p_client_id;
  IF v_client_redirects IS NULL OR NOT (p_redirect_uri = ANY (v_client_redirects)) THEN
    RAISE EXCEPTION 'client_id ou redirect_uri inválido';
  END IF;

  -- code_challenge (PKCE S256, RFC 7636): base64url de um SHA-256 tem sempre 43 chars; 128 é o
  -- teto do próprio RFC pro code_verifier (não validamos o método aqui, só o tamanho plausível).
  IF p_code_challenge IS NULL OR char_length(p_code_challenge) NOT BETWEEN 43 AND 128 THEN
    RAISE EXCEPTION 'code_challenge inválido';
  END IF;

  IF p_plaintext_token IS NULL OR char_length(p_plaintext_token) < 20 THEN
    RAISE EXCEPTION 'Token de conexão inválido';
  END IF;

  -- 256 bits de entropia. O code em claro só existe no valor de retorno -- a tabela guarda só o
  -- hash (mesmo raciocínio de token_hash em api_tokens).
  v_code      := encode(extensions.gen_random_bytes(32), 'hex');
  v_code_hash := encode(sha256(convert_to(v_code, 'UTF8')), 'hex');

  INSERT INTO public.mcp_oauth_authorization_codes (
    code_hash, client_id, redirect_uri, code_challenge, scopes,
    connection_id, pending_token, resource, expires_at
  )
  VALUES (
    v_code_hash, p_client_id, p_redirect_uri, p_code_challenge, coalesce(v_conn_scopes, ARRAY[]::text[]),
    p_connection_id, p_plaintext_token, p_resource, now() + interval '5 minutes'
  );

  RETURN v_code;
END;
$$;

-- ACHADO (dry-run do controller): ALTER DEFAULT PRIVILEGES do schema public concede EXECUTE a
-- service_role por padrão em função nova -- igual já documentado no CLAUDE.md pra anon/authenticated
-- (REVOKE incompleto é no-op silencioso pro role esquecido). service_role precisa ser nomeado
-- aqui explicitamente, já que esta função é authenticated-only por desenho (diferente de
-- create_mcp_connection/613, que concede a authenticated E service_role de propósito).
REVOKE ALL ON FUNCTION public.create_mcp_authorization_code(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_mcp_authorization_code(uuid, text, text, text, text, text) TO authenticated;

-- ── 5) redeem_mcp_authorization_code: troca o authorization_code por um access_token (= a própria
-- conexão MCP já criada pelo frontend) + refresh_token novo ──────────────────────────────────────
-- SERVICE_ROLE ONLY -- chamada pelo backend (Edge Function mcp-v1, Task 3) com a service role key,
-- nunca por uma sessão de usuário. A prova de posse é o par (code, code_verifier), não auth.uid().
--
-- NUNCA usa RAISE EXCEPTION pra falha de validação de negócio -- GOTCHA REAL DO POSTGRES, achado
-- no dry-run real contra produção desta task (não era artefato do script de teste): uma função
-- plpgsql chamada via RPC É a transação inteira daquele request (PostgREST/Supabase client abrem
-- uma transação por chamada de RPC). Se a função levanta uma exceção que se propaga sem ser
-- capturada DENTRO dela mesma, o Postgres desfaz TUDO que aquela chamada fez -- inclusive um UPDATE
-- que rodou ANTES do RAISE, na MESMA função. Isso quebrava exatamente o Review Focus #3 (revogar a
-- conexão no reuso do código): o UPDATE de revoke rodava, mas o RAISE EXCEPTION logo depois desfazia
-- o UPDATE junto com a transação inteira -- o revoke nunca chegava a ser commitado, não importa quem
-- chamasse a função (não era peculiaridade do BEGIN/EXCEPTION do script de teste). Por isso: TODA
-- falha (código inexistente/expirado, client_id/redirect_uri/resource divergente, PKCE que não
-- bate, challenge malformado, reuso) faz a função COMPLETAR NORMALMENTE, retornando SEMPRE o MESMO
-- literal jsonb_build_object('error', 'invalid_grant') -- nunca revela qual campo bateu errado
-- (Review Focus #1/#2/#3b), e qualquer efeito colateral que já tenha rodado no mesmo caminho (o
-- UPDATE de revoke no reuso) É COMMITADO junto, porque pro Postgres "função terminou sem lançar
-- exceção" = sucesso, independente do CONTEÚDO do jsonb devolvido. Sucesso devolve {access_token,
-- token_type, expires_in, refresh_token, scope} -- NUNCA tem a chave 'error'. Task 3 (fora desta
-- migration) decide sucesso/falha checando `result ? 'error'` (ou `result ? 'access_token'`), nunca
-- capturando uma exceção do Postgres.
--
-- DECISÃO: os parâmetros obrigatórios ausentes (p_code/p_code_verifier/p_client_id/p_redirect_uri
-- NULL) TAMBÉM retornam o mesmo jsonb de erro, em vez de RAISE EXCEPTION -- por consistência de
-- contrato (Task 3 só precisa checar UM shape de retorno pra QUALQUER chamada, nunca precisa saber
-- de antemão se aquela chamada específica pode ou não lançar exceção) e por robustez (se um bug
-- futuro no Edge Function passar NULL, o chamador recebe um jsonb previsível em vez de uma exceção
-- do Postgres não tratada).
CREATE OR REPLACE FUNCTION public.redeem_mcp_authorization_code(
  p_code text,
  p_code_verifier text,
  p_client_id text,
  p_redirect_uri text,
  p_resource text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code_hash     text;
  v_row           record;
  v_conn          record;
  v_challenge_b64 text;
  v_expected_hash text;
  v_refresh       text;
  v_refresh_hash  text;
  v_chain_id      uuid;
  v_log_org       uuid;
  v_log_actor     uuid;
BEGIN
  IF p_code IS NULL OR p_code_verifier IS NULL OR p_client_id IS NULL OR p_redirect_uri IS NULL THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- RFC 7636 §4.1: code_verifier tem entre 43 e 128 caracteres. Checagem barata ANTES de
  -- hashear (mesmo raciocínio de "formato barato primeiro" de validate_api_token/613).
  IF char_length(p_code_verifier) NOT BETWEEN 43 AND 128 THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  v_code_hash := encode(sha256(convert_to(p_code, 'UTF8')), 'hex');

  SELECT * INTO v_row
    FROM public.mcp_oauth_authorization_codes
   WHERE code_hash = v_code_hash
   FOR UPDATE;

  IF NOT FOUND OR v_row.expires_at <= now() THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- Reuso (Review Focus #3): o código já foi trocado antes. OAuth 2.1 trata isso como sinal de
  -- vazamento -- revoga a conexão que a 1a troca já havia liberado. O RETURN logo abaixo completa a
  -- função normalmente (sem exceção), então este UPDATE É COMMITADO junto com a resposta de erro --
  -- ver o comentário de cabeçalho acima sobre por que isso tem que ser RETURN, nunca RAISE.
  IF v_row.used_at IS NOT NULL THEN
    UPDATE public.api_tokens SET revoked_at = now()
     WHERE id = v_row.connection_id AND revoked_at IS NULL;

    -- IMPORTANT (revisão de segurança): registra a revogação por suspeita de vazamento no log de
    -- atividade da org -- sem isso, o dono veria revoked_at preenchido sem nenhuma explicação do
    -- motivo. log_org_event (170) captura qualquer exceção interna e nunca propaga (RAISE WARNING
    -- + segue em frente), então é seguro chamar mesmo já tendo decidido o RETURN de erro abaixo --
    -- não reintroduz o bug de atomicidade corrigido acima. org_id/created_by lidos de novo aqui
    -- porque v_conn (que teria esses campos) só é populado MAIS ADIANTE, depois deste branch.
    SELECT org_id, created_by INTO v_log_org, v_log_actor
      FROM public.api_tokens WHERE id = v_row.connection_id;
    PERFORM public.log_org_event(
      v_log_org, v_log_actor, 'mcp_connection_revoked_code_reuse', NULL,
      jsonb_build_object('connection_id', v_row.connection_id)
    );

    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- client_id/redirect_uri/resource têm que bater EXATAMENTE com o que create_mcp_authorization_code
  -- gravou (Review Focus #2 e #3b: um client/redirect diferente do usado no /authorize não pode
  -- resgatar o código). resource pode ser NULL dos dois lados -- IS DISTINCT FROM trata NULL=NULL
  -- como "não distinto" (bate).
  IF v_row.client_id <> p_client_id
     OR v_row.redirect_uri <> p_redirect_uri
     OR v_row.resource IS DISTINCT FROM p_resource THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- AMENDMENT 1 (revisão da Task 1, achado Minor #1): create_mcp_authorization_code só valida o
  -- TAMANHO do code_challenge na gravação (43-128, teto do próprio RFC pro verifier, não
  -- necessariamente 43 exatos de um S256 de verdade). Antes de comparar hash, exigimos aqui o
  -- formato EXATO de um SHA-256 em base64url (43 chars, alfabeto [A-Za-z0-9_-]) -- um
  -- code_challenge gravado fora desse formato nunca pode "coincidentemente" bater com um hash
  -- real; tratamos isso EXPLICITAMENTE como falha de PKCE (mesmo erro genérico), em vez de deixar
  -- a comparação de string simplesmente não bater por um motivo diferente do PKCE em si.
  IF v_row.code_challenge !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- PKCE S256 (RFC 7636): BASE64URL(SHA256(code_verifier)) == code_challenge armazenado.
  -- sha256() é a função built-in do core do Postgres (sem qualificar extensions., mesmo padrão já
  -- usado em todo o resto desta migration) -- devolve sempre 32 bytes, que em base64 (RFC 2045)
  -- nunca passa de 44 chars (1 de padding '='), ou seja, SEMPRE abaixo do limiar de 76 colunas em
  -- que o encode() do Postgres insere quebra de linha -- não há risco de newline embutido aqui.
  v_challenge_b64 := rtrim(translate(encode(sha256(convert_to(p_code_verifier, 'UTF8')), 'base64'), '+/', '-_'), '=');

  IF v_challenge_b64 <> v_row.code_challenge THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- AMENDMENT 2 (revisão da Task 1, achado Minor #4): nunca confiar cegamente em pending_token --
  -- confirma que ele é, de fato, o segredo por trás do token_hash gravado em api_tokens pro
  -- connection_id guardado. Se não bater (sinal de que algo gravou um valor errado em
  -- pending_token), trata como falha dura -- nunca devolve um token que não é o real da conexão.
  --
  -- CRITICAL (revisão de segurança): AND revoked_at IS NULL aqui é obrigatório -- sem ele, revogar
  -- a conexão pelo caminho normal (tela "API e Integrações" -> revoke_api_token, migration 567,
  -- que não sabe nada sobre authorization codes) não impedia a troca: o código ainda não tinha sido
  -- usado, então passava por todas as checagens acima e devolvia o access_token de uma conexão que
  -- o dono JÁ tinha revogado minutos antes -- ressuscitando silenciosamente algo que ele queria
  -- desligado. NOT FOUND (abaixo) cobre os dois motivos (conexão inexistente OU já revogada) com a
  -- MESMA mensagem genérica, nunca revela qual dos dois foi.
  SELECT id, org_id, created_by, name, scopes, token_hash INTO v_conn
    FROM public.api_tokens
   WHERE id = v_row.connection_id AND kind = 'mcp' AND revoked_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  v_expected_hash := encode(sha256(convert_to(v_row.pending_token, 'UTF8')), 'hex');
  IF v_expected_hash <> v_conn.token_hash THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- Sucesso: marca used_at e apaga o texto plano -- nunca sobrevive à troca ("O token em texto
  -- plano só existe UMA vez", Global Constraints do plano). v_row já é uma cópia em memória feita
  -- ANTES deste UPDATE, então v_row.pending_token continua disponível pro jsonb de retorno abaixo.
  UPDATE public.mcp_oauth_authorization_codes
     SET used_at = now(), pending_token = NULL
   WHERE code_hash = v_code_hash;

  -- Refresh token novo (90 dias, rotativo -- Global Constraints do plano). chain_id novo: esta é
  -- a RAIZ da árvore de rotações; um replay futuro desta linhagem (Review Focus #4) revoga tudo
  -- que compartilhar este chain_id.
  v_refresh      := 'dzp_mcp_rt_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_refresh_hash := encode(sha256(convert_to(v_refresh, 'UTF8')), 'hex');
  v_chain_id     := gen_random_uuid();

  INSERT INTO public.mcp_oauth_refresh_tokens (token_hash, client_id, connection_id, chain_id, expires_at)
  VALUES (v_refresh_hash, p_client_id, v_row.connection_id, v_chain_id, now() + interval '90 days');

  RETURN jsonb_build_object(
    'access_token', v_row.pending_token,
    'token_type', 'bearer',
    'expires_in', 86400,
    'refresh_token', v_refresh,
    'scope', array_to_string(coalesce(v_conn.scopes, ARRAY[]::text[]), ' ')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_mcp_authorization_code(text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_mcp_authorization_code(text, text, text, text, text) TO service_role;

-- ── 6) redeem_mcp_refresh_token: rotaciona o refresh_token (RFC 6749 §6) -- cada uso emite uma
-- conexão MCP NOVA (mesmo nome/escopos, novo token/hash, novo prazo de 1 dia) e revoga a anterior,
-- pro access_token nunca ultrapassar seu próprio prazo curto ────────────────────────────────────
-- SERVICE_ROLE ONLY, mesmo raciocínio de redeem_mcp_authorization_code acima -- INCLUSIVE o
-- contrato de retorno: NUNCA usa RAISE EXCEPTION pra falha de validação de negócio, pelo MESMO
-- gotcha real do Postgres documentado no cabeçalho de redeem_mcp_authorization_code (uma função
-- plpgsql chamada via RPC é a transação inteira do request -- RAISE EXCEPTION desfaz TUDO que a
-- própria chamada fez, inclusive um UPDATE que rodou antes do RAISE na mesma função; isso quebrava
-- justamente o revoke em cadeia do Review Focus #4 no replay de refresh já rotacionado, achado no
-- dry-run real contra produção desta task). Toda falha de validação RETORNA o MESMO literal
-- jsonb_build_object('error', 'invalid_grant'); sucesso devolve {access_token, token_type,
-- expires_in, refresh_token, scope} (nunca tem a chave 'error'). Os parâmetros obrigatórios
-- ausentes (p_refresh_token/p_client_id NULL) também retornam esse mesmo jsonb, pelo mesmo
-- raciocínio de consistência de contrato já explicado acima.
--
-- AMENDMENT 3 (OVERRIDE do plano original, travado no pre-flight scan): o plano original sugeria
-- extrair a lógica de criação de token numa função auxiliar compartilhada com create_mcp_connection
-- (613, já em produção e já revisada). Isso foi VETADO -- é exatamente a classe de incidente
-- "CREATE OR REPLACE perde lógica ao reescrever" que o CLAUDE.md deste projeto documenta como
-- causa-raiz histórica #1 de bugs reais, e mexer numa função já em produção só pra ganhar reuso
-- aqui não vale o risco. Esta função monta o token novo INLINE, copiando name/scopes/org_id/
-- created_by da conexão existente -- sem revalidar escopo-outorgável/tamanho-de-nome, porque isso
-- já foi validado quando a conexão original foi criada (aqui só é carregado adiante, não escolhido
-- de novo por um usuário final). NUNCA toca em create_mcp_connection/613.
CREATE OR REPLACE FUNCTION public.redeem_mcp_refresh_token(
  p_refresh_token text,
  p_client_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash              text;
  v_row               record;
  v_conn              record;
  v_new_token         text;
  v_new_prefix        text;
  v_new_hash          text;
  v_new_id            uuid;
  v_new_refresh       text;
  v_new_refresh_hash  text;
  v_log_org           uuid;
  v_log_actor         uuid;
  v_revoked_count     integer;
BEGIN
  IF p_refresh_token IS NULL OR p_client_id IS NULL THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  v_hash := encode(sha256(convert_to(p_refresh_token, 'UTF8')), 'hex');

  SELECT * INTO v_row
    FROM public.mcp_oauth_refresh_tokens
   WHERE token_hash = v_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- Replay (Review Focus #4): este refresh token JÁ foi trocado por um novo antes (rotated_to
  -- preenchido) -- sinal de vazamento, não dá pra saber até onde o atacante acompanhou a rotação.
  -- Revoga TODA a cadeia (toda api_tokens.id derivada do mesmo chain_id, ativa ou não -- o WHERE
  -- revoked_at IS NULL torna isso um no-op pras que já estavam revogadas), não só este nó. O
  -- RETURN logo abaixo completa a função normalmente, então este UPDATE É COMMITADO junto -- ver
  -- o comentário de cabeçalho acima sobre por que isso tem que ser RETURN, nunca RAISE EXCEPTION.
  IF v_row.rotated_to IS NOT NULL THEN
    UPDATE public.api_tokens t
       SET revoked_at = now()
      FROM public.mcp_oauth_refresh_tokens rt
     WHERE rt.chain_id = v_row.chain_id
       AND t.id = rt.connection_id
       AND t.revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

    -- IMPORTANT (revisão de segurança): registra a revogação em cadeia por suspeita de vazamento --
    -- sem isso, o dono veria N conexões reviradas pro revoked_at sem nenhuma explicação. Uma linha
    -- só por chain_id (não uma por conexão): connections_revoked guarda quantas foram atingidas
    -- (0 quando toda a cadeia já estava revogada por outro motivo -- ainda assim vale registrar a
    -- tentativa de replay). org_id/created_by lidos aqui porque v_conn só é populado mais adiante.
    SELECT org_id, created_by INTO v_log_org, v_log_actor
      FROM public.api_tokens WHERE id = v_row.connection_id;
    PERFORM public.log_org_event(
      v_log_org, v_log_actor, 'mcp_connection_revoked_refresh_replay', NULL,
      jsonb_build_object('chain_id', v_row.chain_id, 'connections_revoked', v_revoked_count)
    );

    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- Revogado explicitamente via revoke_mcp_oauth_token (sem ter sido rotacionado) -- falha comum,
  -- SEM o efeito colateral de revogar a cadeia inteira (não é sinal de roubo, é uma ação
  -- deliberada de quem já tinha posse legítima do token).
  IF v_row.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- Expiração normal NÃO é sinal de vazamento -- recusa sem revogar nada.
  IF v_row.expires_at <= now() THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  IF v_row.client_id <> p_client_id THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- CRITICAL (revisão de segurança): AND revoked_at IS NULL aqui é obrigatório -- sem ele, revogar
  -- a conexão pelo caminho normal (tela "API e Integrações" -> revoke_api_token, migration 567, que
  -- não sabe nada sobre refresh tokens) não impedia um refresh ainda válido de ressuscitá-la: o
  -- refresh token em si continua com rotated_to/revoked_at NULL (campo PRÓPRIO do refresh, não da
  -- conexão) e dentro do prazo, passava por todas as checagens acima e criava uma conexão NOVA e
  -- ativa -- desfazendo silenciosamente a revogação que o dono acabou de fazer. NOT FOUND (abaixo)
  -- cobre "conexão inexistente" OU "já revogada" com a MESMA mensagem genérica.
  -- FOR UPDATE: diferente de redeem_mcp_authorization_code (onde o código de uso único já serializa
  -- tentativas concorrentes via o FOR UPDATE na própria tabela de códigos, e o caminho de sucesso
  -- nunca revoga/recria com base em v_conn), aqui v_conn é a base direta do revoke-e-recria logo
  -- abaixo -- travar a linha fecha a janela entre ler e revogar/inserir contra uma segunda chamada
  -- concorrente (ex.: outro refresh do mesmo client, ou um revoke_api_token na mesma janela).
  SELECT id, org_id, created_by, name, scopes INTO v_conn
    FROM public.api_tokens
   WHERE id = v_row.connection_id AND kind = 'mcp' AND revoked_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;

  -- DECISÃO DE DESIGN (não especificada letra-por-letra no brief): revoga a conexão ANTERIOR
  -- ANTES de inserir a nova, não depois. enforce_mcp_connections_limit (613) conta linhas ATIVAS
  -- de kind='mcp' num trigger BEFORE INSERT -- se a ordem fosse "insere, depois revoga", uma org
  -- exatamente no teto do plano teria o refresh de uma conexão existente recusado pelo próprio
  -- limite (a antiga ainda contaria como ativa no instante do INSERT da nova). Essa reordenação
  -- continua segura depois de trocar os RAISE EXCEPTION de validação por RETURN acima: a única
  -- forma do INSERT abaixo levantar uma exceção de verdade agora é um erro genuíno (infra, ou o
  -- próprio trigger enforce_mcp_connections_limit/613 recusando por limite de plano) -- nunca mais
  -- uma falha de credencial OAuth, que já teria retornado mais cedo. Nesses casos É CORRETO que a
  -- exceção propague e desfaça a transação inteira (revoke incluído): não faz sentido deixar a org
  -- sem a conexão antiga só porque a substituta não coube no limite do plano.
  UPDATE public.api_tokens SET revoked_at = now()
   WHERE id = v_row.connection_id AND revoked_at IS NULL;

  v_new_token  := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_new_prefix := left(v_new_token, 16);
  v_new_hash   := encode(sha256(convert_to(v_new_token, 'UTF8')), 'hex');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, expires_at, kind)
  VALUES (v_conn.org_id, v_conn.created_by, v_conn.name, v_new_prefix, v_new_hash, v_conn.scopes, now() + interval '1 day', 'mcp')
  RETURNING id INTO v_new_id;

  v_new_refresh      := 'dzp_mcp_rt_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_new_refresh_hash := encode(sha256(convert_to(v_new_refresh, 'UTF8')), 'hex');

  -- chain_id HERDADO do nó anterior (nunca um novo) -- é o que permite achar a cadeia inteira
  -- numa query só se este novo nó também vier a ser reusado depois de rotacionado.
  INSERT INTO public.mcp_oauth_refresh_tokens (token_hash, client_id, connection_id, chain_id, expires_at)
  VALUES (v_new_refresh_hash, p_client_id, v_new_id, v_row.chain_id, now() + interval '90 days');

  UPDATE public.mcp_oauth_refresh_tokens
     SET rotated_to = v_new_refresh_hash, revoked_at = now()
   WHERE token_hash = v_hash;

  -- IMPORTANT (revisão de segurança): registra a rotação bem-sucedida -- create_mcp_connection
  -- (613) grava mcp_connection_created, revoke_api_token (567) grava api_token_revoked, mas até
  -- aqui nenhuma rotação por refresh deixava rastro nenhum no log de atividade da org.
  PERFORM public.log_org_event(
    v_conn.org_id, v_conn.created_by, 'mcp_connection_rotated', v_conn.name,
    jsonb_build_object('old_connection_id', v_row.connection_id, 'new_connection_id', v_new_id)
  );

  RETURN jsonb_build_object(
    'access_token', v_new_token,
    'token_type', 'bearer',
    'expires_in', 86400,
    'refresh_token', v_new_refresh,
    'scope', array_to_string(coalesce(v_conn.scopes, ARRAY[]::text[]), ' ')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_mcp_refresh_token(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_mcp_refresh_token(text, text) TO service_role;

-- ── 7) revoke_mcp_oauth_token: RFC 7009 (OAuth 2.0 Token Revocation) ─────────────────────────────
-- SERVICE_ROLE ONLY. Aceita um access_token OU refresh_token em texto puro; revoga o que achar.
-- RFC 7009 §2.2: "the authorization server responds with HTTP status code 200 [...] if the token
-- has been revoked successfully or if the client submitted an invalid token" -- por isso NUNCA
-- lança exceção por token desconhecido, mesmo formato inválido.
-- p_token_type_hint é só uma dica de otimização (RFC 7009 §2.1) -- aqui, verificamos as DUAS
-- tabelas sempre (o custo é um lookup por PK a mais, desprezível), então uma dica errada nunca
-- impede a revogação de funcionar.
CREATE OR REPLACE FUNCTION public.revoke_mcp_oauth_token(
  p_token text,
  p_token_type_hint text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_token IS NULL OR char_length(p_token) < 20 OR char_length(p_token) > 200 THEN
    RETURN;
  END IF;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  -- Revogar o refresh NÃO revoga o access token já emitido a partir dele (mesma semântica OAuth
  -- padrão) -- por isso são dois UPDATEs independentes, nenhum efeito cascata entre eles aqui
  -- (diferente da cascata de chain_id em redeem_mcp_refresh_token, que é especificamente sobre
  -- REPLAY detectado, não sobre uma revogação explícita e deliberada como esta).
  UPDATE public.api_tokens
     SET revoked_at = now()
   WHERE token_hash = v_hash AND kind = 'mcp' AND revoked_at IS NULL;

  UPDATE public.mcp_oauth_refresh_tokens
     SET revoked_at = now()
   WHERE token_hash = v_hash AND revoked_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_mcp_oauth_token(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_mcp_oauth_token(text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
