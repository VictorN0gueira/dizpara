-- Ultimate Code Review — achado real, descoberto na verificação ao vivo do
-- achado 26.6.
--
-- delete_ai_vault_secret (migration 233) chama vault.delete_secret(uuid) —
-- função que NÃO EXISTE nesta versão self-hosted do Vault (só create_secret
-- e update_secret existem no schema, confirmado ao vivo via pg_proc). Toda
-- chamada a esta função lança "function vault.delete_secret(uuid) does not
-- exist" — o rollback-on-failure de save-ai-credential (e agora
-- save-http-tool-credential, achado 26.6) SEMPRE falhava nesse ponto,
-- deixando o secret órfão no Vault pra sempre sempre que um insert de
-- credencial falhasse depois do secret já criado.
--
-- Fix: DELETE direto em vault.secrets (tabela real, confirmada existir) —
-- sem RPC de conveniência disponível nesta versão do Vault.

CREATE OR REPLACE FUNCTION public.delete_ai_vault_secret(p_secret_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM vault.secrets WHERE id = p_secret_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_ai_vault_secret(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.delete_ai_vault_secret(UUID) TO service_role;
