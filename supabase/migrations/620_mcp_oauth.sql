-- Migration 620: OAuth 2.1 para o servidor MCP da DizPara -- tabelas de bookkeeping (clients via
-- DCR, authorization codes de curta duração, refresh tokens) + RPCs de registro de cliente e
-- emissão de authorization code. Plano 3/N (docs/superpowers/sdd/2026-10-21-mcp-server-plan-3-oauth).
--
-- PURAMENTE ADITIVO: não toca em api_tokens, create_mcp_connection, nem em nenhuma
-- função/tabela das migrations 567/571/613. create_mcp_authorization_code é chamada pelo
-- FRONTEND depois que create_mcp_connection (613) já criou a conexão -- esta migration não cria
-- conexões, só emite o authorization code em cima de uma conexão que já existe.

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
  pending_token  text NOT NULL,
  resource       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

COMMENT ON TABLE public.mcp_oauth_authorization_codes IS
  'Authorization codes de curta duração (5 min, single-use) do fluxo OAuth do MCP. code_hash = sha256 hex do code devolvido ao cliente (nunca gravado em claro); pending_token = o token de conexão MCP em claro (dzp_mcp_...), devolvido ao cliente só na troca pelo access token (task futura, não implementada aqui).';

CREATE INDEX IF NOT EXISTS mcp_oauth_authorization_codes_client_id_idx
  ON public.mcp_oauth_authorization_codes (client_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_authorization_codes_connection_id_idx
  ON public.mcp_oauth_authorization_codes (connection_id);

CREATE TABLE IF NOT EXISTS public.mcp_oauth_refresh_tokens (
  token_hash    text PRIMARY KEY,
  client_id     text REFERENCES public.mcp_oauth_clients(client_id),
  connection_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  revoked_at    timestamptz,
  rotated_to    text
);

COMMENT ON TABLE public.mcp_oauth_refresh_tokens IS
  'Refresh tokens rotativos do fluxo OAuth do MCP (rotated_to aponta pro hash do substituto). Schema reservado -- nenhuma RPC desta migration escreve aqui; task futura (troca de code/refresh por access token) populará.';

CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_tokens_client_id_idx
  ON public.mcp_oauth_refresh_tokens (client_id);
CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_tokens_connection_id_idx
  ON public.mcp_oauth_refresh_tokens (connection_id);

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

NOTIFY pgrst, 'reload schema';
