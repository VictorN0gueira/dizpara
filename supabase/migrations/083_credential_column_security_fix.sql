-- Migration 083: Corrige P2 — revoga SELECT a nível de tabela e re-concede apenas colunas seguras.
--
-- Problema da migration 079: REVOKE SELECT (coluna) não remove o privilégio quando o usuário
-- já tem GRANT SELECT na tabela inteira. O REVOKE por coluna simplesmente acrescenta uma
-- "restrição" que o PostgreSQL não aplica para revogar o privilégio pré-existente a nível de tabela.
--
-- Solução correta:
--   1. REVOKE SELECT na tabela toda (remove o wildcard)
--   2. GRANT SELECT nas colunas seguras individualmente
--
-- Colunas excluídas:
--   email_configs:       smtp_password, gmail_refresh_token
--   whatsapp_instances:  evolution_key

-- ── email_configs ────────────────────────────────────────────────────────────
REVOKE SELECT ON public.email_configs FROM authenticated, anon;

GRANT SELECT (
  id,
  org_id,
  name,
  provider,
  smtp_host,
  smtp_port,
  smtp_user,
  from_name,
  from_email,
  is_verified,
  created_at
) ON public.email_configs TO authenticated;

GRANT SELECT (
  id,
  org_id,
  name,
  provider,
  smtp_host,
  smtp_port,
  smtp_user,
  from_name,
  from_email,
  is_verified,
  created_at
) ON public.email_configs TO anon;

-- ── whatsapp_instances ───────────────────────────────────────────────────────
REVOKE SELECT ON public.whatsapp_instances FROM authenticated, anon;

GRANT SELECT (
  id,
  org_id,
  instance_name,
  phone_number,
  status,
  evolution_url,
  qr_code,
  connected_at,
  created_at,
  webhook_registered
) ON public.whatsapp_instances TO authenticated;

GRANT SELECT (
  id,
  org_id,
  instance_name,
  phone_number,
  status,
  evolution_url,
  qr_code,
  connected_at,
  created_at,
  webhook_registered
) ON public.whatsapp_instances TO anon;

-- ── Verificação ───────────────────────────────────────────────────────────────
-- Após aplicar, rodar:
-- SELECT grantee, table_name, column_name, privilege_type
-- FROM information_schema.column_privileges
-- WHERE table_schema = 'public'
--   AND table_name IN ('email_configs', 'whatsapp_instances')
--   AND grantee IN ('authenticated', 'anon')
--   AND column_name IN ('smtp_password', 'gmail_refresh_token', 'evolution_key')
-- ORDER BY table_name, column_name, grantee;
-- Deve retornar 0 linhas.
