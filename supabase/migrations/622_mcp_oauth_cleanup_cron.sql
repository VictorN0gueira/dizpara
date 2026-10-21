-- Migration 622: limpeza automática das 2 tabelas efêmeras de 620_mcp_oauth.sql
-- (mcp_oauth_authorization_codes, mcp_oauth_refresh_tokens) -- achado Important da revisão final
-- de banco do Plano 3/N (docs/superpowers/plans/2026-10-21-mcp-server-plan-3-oauth.md), 2026-10-21.
--
-- Nenhuma das 2 tabelas tinha rotina de limpeza, diferente do padrão já estabelecido no projeto
-- pra dados efêmeros (118_rate_limit_cleanup_cron.sql é o modelo seguido aqui -- mesma forma de
-- cron.schedule com DELETE inline, mesmo prefixo de nome de job 'dizpara-').
--
-- NÃO MUDA a lógica de "só o caminho de SUCESSO zera pending_token" (redeem_mcp_authorization_code,
-- 620) -- isso está correto por desenho (um retry legítimo de verifier errado precisa que
-- used_at/pending_token sobrevivam) e esta migration não toca em nenhuma RPC.
--
-- O problema real era a AUSÊNCIA de qualquer expiração: um fluxo abandonado (usuário fecha o
-- navegador antes de completar o PKCE) deixava uma linha em mcp_oauth_authorization_codes com
-- pending_token em TEXTO PLANO (um token de conexão MCP válido) para sempre -- e nenhuma das 2
-- tabelas tem org_id nem FK de connection_id pra api_tokens.id, então excluir uma organização
-- (LGPD) também deixava linhas ÓRFÃS e inatribuíveis a qualquer org nas duas.
--
-- Cada DELETE cobre os dois motivos juntos:
--   1) expirado há mais que a folga de segurança (nunca a janela de validade crua -- ver comentário
--      de cada cron abaixo pro porquê da folga escolhida);
--   2) órfão: connection_id que não existe (mais) em api_tokens -- cobre tanto exclusão de
--      organização (api_tokens.org_id tem ON DELETE CASCADE; estas 2 tabelas não têm org_id pra
--      acompanhar) quanto qualquer outro caminho que já tenha apagado a linha de api_tokens.

-- ── mcp_oauth_authorization_codes ────────────────────────────────────────────────────────────────
-- expires_at é só 5 minutos (620: now() + interval '5 minutes' em create_mcp_authorization_code),
-- mas um código nunca trocado fica com pending_token em claro pra sempre sem este cron. Folga de
-- 1 hora (bem maior que os 5 min de validade) garante que nenhum retry legítimo em andamento seja
-- afetado -- X2 em mcp_oauth_test.sql exige que used_at/pending_token sobrevivam a um verifier
-- errado, e este cron nunca precisa rodar mais rápido que isso pra cumprir a promessa de "só por
-- até 5 minutos" (1h de folga é desprezível frente ao vazamento permanente que existia antes).
-- Cadência a cada 30min, mesmo período de 118_rate_limit_cleanup_cron.sql (tabela igualmente
-- pequena e de giro rápido).
SELECT cron.schedule(
  'dizpara-mcp-oauth-codes-cleanup',
  '*/30 * * * *',
  $$ DELETE FROM public.mcp_oauth_authorization_codes
     WHERE expires_at < now() - interval '1 hour'
        OR NOT EXISTS (
             SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_authorization_codes.connection_id
           ); $$
);

-- ── mcp_oauth_refresh_tokens ─────────────────────────────────────────────────────────────────────
-- Refresh tokens revogados (replay detectado em redeem_mcp_refresh_token, rotação normal, ou
-- revoke_mcp_oauth_token explícito) ou expirados (90 dias, 620) não precisam de retenção nenhuma
-- pro funcionamento do sistema -- ninguém volta a consultá-los depois disso. Mantemos 90 dias de
-- folga pós-revogação/expiração só por precaução de auditoria (nenhum requisito formal do plano
-- exige isso; ajustável sem risco -- encurtar ou alongar não muda nenhum comportamento funcional,
-- só por quanto tempo uma investigação retroativa consegue achar o rastro de uma rotação/replay).
-- Cadência diária às 04:00 UTC, mesmo horário de 080_ai_rate_limiting.sql (tabela de giro mais
-- lento que a de códigos, não precisa de 30min).
SELECT cron.schedule(
  'dizpara-mcp-oauth-refresh-cleanup',
  '0 4 * * *',
  $$ DELETE FROM public.mcp_oauth_refresh_tokens
     WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '90 days')
        OR expires_at < now() - interval '90 days'
        OR NOT EXISTS (
             SELECT 1 FROM public.api_tokens t WHERE t.id = mcp_oauth_refresh_tokens.connection_id
           ); $$
);
