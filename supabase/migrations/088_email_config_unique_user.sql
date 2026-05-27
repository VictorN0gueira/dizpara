-- Migration 088: Índice único em email_configs(org_id, smtp_user) — case-insensitive.
--
-- Impede que o mesmo endereço de email seja conectado duas vezes na mesma org.
-- O índice usa LOWER(smtp_user) para que "Email@Empresa.com" e "email@empresa.com"
-- sejam tratados como duplicatas.
--
-- Esta migration documenta o índice já aplicado em produção (2026-05-26) após
-- detecção de duplicata real: santoosvictor447@gmail.com estava em dois registros
-- na mesma org. A duplicata foi removida antes da criação do índice.

CREATE UNIQUE INDEX IF NOT EXISTS email_configs_org_user_unique
  ON public.email_configs (org_id, LOWER(smtp_user));
