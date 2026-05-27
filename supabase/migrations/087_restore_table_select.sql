-- Migration 087: Restaura SELECT de tabela para authenticated/anon.
--
-- Problema introduzido pela migration 083: revogar SELECT a nível de tabela e
-- conceder apenas colunas individuais é incompatível com o PostgREST.
-- O PostgREST verifica has_table_privilege(role, table, 'SELECT') antes de
-- expor a tabela via REST API — sem esse privilégio de tabela, retorna 0 linhas,
-- fazendo o frontend mostrar as conexões de e-mail e WhatsApp como vazias.
--
-- Por que é seguro restaurar:
-- A proteção das credenciais sensíveis agora é garantida pelo Vault (migration 085):
--   • smtp_password    → NULL em todas as linhas (dado no vault.secrets encriptado AES-256)
--   • evolution_key    → NULL em todas as linhas (fallback para variável de ambiente)
--   • gmail_refresh_token → NULL (0 registros tinham valor)
-- Revogar SELECT dessas colunas específicas virou redundante: não há nada sensível
-- nelas para retornar. O dado real só é acessado via get_smtp_password() /
-- get_evolution_key() (SECURITY DEFINER, service_role only).
-- As RLS policies continuam isolando linhas por org_id normalmente.

GRANT SELECT ON public.email_configs TO authenticated, anon;
GRANT SELECT ON public.whatsapp_instances TO authenticated, anon;
