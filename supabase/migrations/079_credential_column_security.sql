-- Migration 079: Segurança em nível de coluna para credenciais sensíveis.
--
-- Problema: `smtp_password`, `gmail_refresh_token` e `evolution_key` eram
-- retornados em queries SELECT de roles `authenticated` e `anon`.
-- Um ataque XSS na UI poderia exfiltrar essas credenciais lendo a query
-- de configuração de email/WhatsApp do usuário autenticado.
--
-- Solução: revoga SELECT dessas colunas específicas de `authenticated` e `anon`.
-- - service_role (usado por Edge Functions) continua tendo acesso total.
-- - O frontend nunca pré-preenche senhas (inputs são write-only por design).
-- - Clientes existentes não precisam alterar nenhum código.

REVOKE SELECT (smtp_password, gmail_refresh_token)
  ON public.email_configs
  FROM authenticated, anon;

REVOKE SELECT (evolution_key)
  ON public.whatsapp_instances
  FROM authenticated, anon;
