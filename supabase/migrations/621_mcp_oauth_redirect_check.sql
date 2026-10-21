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
--
-- Rate limit (achado Minor #1 da revisão de segurança, defesa em profundidade): sem ele, qualquer
-- authenticated de QUALQUER org pode chamar esta função indefinidamente pra testar pares
-- (client_id, redirect_uri) adivinhados -- risco baixo (128 bits de entropia no client_id gerado
-- por register_mcp_oauth_client, nenhum dado sensível de org é exposto, é só um oráculo sim/não),
-- mas a função é SECURITY DEFINER contornando uma tabela sem NENHUMA policy de RLS, então vale a
-- defesa. 30 chamadas/minuto por usuário (chave por auth.uid(), nunca global como o DCR -- aqui já
-- existe sessão autenticada, diferente do registro de cliente): generoso pro uso normal (um clique
-- em "Cancelar" chama isso uma única vez), baixo o bastante pra não virar oráculo de força bruta.
-- `coalesce(..., 'anon')`: concatenar NULL::text com o resto da chave produziria uma chave NULL
-- inteira, e `WHERE key = NULL` nunca bate com nada em SQL -- um auth.uid() nulo (não deveria
-- acontecer, já que GRANT é só pra authenticated, mas é barato se proteger) bypassaria o limitador
-- por completo em vez de cair num balde "sem usuário" compartilhado.
--
-- Fail-closed por composição, não por RAISE EXCEPTION: se o rate limit estourar, a função conclui
-- normalmente devolvendo `false` -- o chamador (McpConsentPage, fluxo de Cancelar) já trata `false`
-- exatamente como "não é seguro redirecionar, mostra erro" (é o mesmo tratamento de "client/redirect
-- não bate"), então uma negação por rate limit é indistinguível de uma negação por correspondência
-- -- nenhuma mudança necessária no frontend.
CREATE OR REPLACE FUNCTION public.mcp_oauth_client_allows_redirect(p_client_id text, p_redirect_uri text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.check_rate_limit('mcp_oauth_allows_redirect:' || coalesce(auth.uid()::text, 'anon'), 30, 60) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.mcp_oauth_clients
     WHERE client_id = p_client_id
       AND p_redirect_uri = ANY (redirect_uris)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_oauth_client_allows_redirect(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mcp_oauth_client_allows_redirect(text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
