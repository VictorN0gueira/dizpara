-- Migration 621: valida (client_id, redirect_uri) contra mcp_oauth_clients pro FRONTEND -- a
-- tabela mcp_oauth_clients (migration 620) tem RLS ligado sem NENHUMA policy, então authenticated
-- não consegue ler direto. A tela de consentimento (/mcp/autorizar, Task 5 do plano
-- docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md) precisa confirmar que o
-- redirect_uri da própria query string é legítimo ANTES de redirecionar no fluxo de "Cancelar"
-- (achado de segurança da revisão da Task 3: sem isso, um atacante manda a vítima direto pra
-- /mcp/autorizar?client_id=qualquer&redirect_uri=evil.com, pulando a validação que
-- /oauth/authorize já faz, e o botão "Cancelar" redirecionaria pra evil.com a partir do domínio
-- confiável). O caminho de "Aprovar" já é protegido indiretamente por create_mcp_authorization_code
-- (620), que também valida isso e nunca gera um code se não bater -- esta função cobre o caminho
-- de "Cancelar", que não passa por nenhuma RPC de criação.
--
-- SECURITY DEFINER só pra contornar a ausência de policy em mcp_oauth_clients -- a função em si só
-- confirma/nega correspondência EXATA (nunca prefixo), não revela nenhum outro dado do client.
CREATE OR REPLACE FUNCTION public.mcp_oauth_client_allows_redirect(p_client_id text, p_redirect_uri text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.mcp_oauth_clients
     WHERE client_id = p_client_id
       AND p_redirect_uri = ANY (redirect_uris)
  );
$$;

REVOKE ALL ON FUNCTION public.mcp_oauth_client_allows_redirect(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mcp_oauth_client_allows_redirect(text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
