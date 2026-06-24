-- Migration 233: Wrappers públicos para o Vault de credenciais de IA.
--
-- Problema: a Edge Function save-ai-credential tentava chamar vault.create_secret
-- via supabase.schema('vault').rpc(), mas o schema vault não é exposto pelo PostgREST.
-- Resultado: 500 Internal Server Error ao salvar qualquer credencial de IA.
--
-- Solução: funções SECURITY DEFINER no schema public (mesmo padrão da migration 085)
-- que a Edge Function chama via supabase.rpc() normalmente.

-- ── Criar secret de IA no Vault ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_ai_vault_secret(
  p_secret      TEXT,
  p_name        TEXT,
  p_description TEXT DEFAULT ''
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN vault.create_secret(p_secret, p_name, p_description);
END;
$$;

REVOKE ALL ON FUNCTION public.create_ai_vault_secret(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.create_ai_vault_secret(TEXT, TEXT, TEXT) TO service_role;

-- ── Deletar secret de IA do Vault (rollback em caso de falha no insert) ───────
CREATE OR REPLACE FUNCTION public.delete_ai_vault_secret(p_secret_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM vault.delete_secret(p_secret_id);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_ai_vault_secret(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.delete_ai_vault_secret(UUID) TO service_role;

-- ── Ler secret de IA do Vault (usado pelo flow-processor ao chamar o provider) ─
CREATE OR REPLACE FUNCTION public.get_ai_vault_secret(p_secret_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::TEXT
  FROM vault.decrypted_secrets
  WHERE id = p_secret_id;
$$;

REVOKE ALL ON FUNCTION public.get_ai_vault_secret(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_ai_vault_secret(UUID) TO service_role;
