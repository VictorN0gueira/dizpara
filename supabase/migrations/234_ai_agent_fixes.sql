-- ─────────────────────────────────────────────────────────────────────────────
-- 232_b: AI Agent — correções na estrutura criada em 232_ai_agent.sql
--
-- Fixes (MEDIUM):
--   1. Renomear vault_key (text, lookup por name) → vault_secret_id (uuid, lookup por id)
--      Alinha com o padrão de 085_vault_credentials.sql (smtp_vault_id, evolution_vault_id)
--   2. ai_agent_messages.org_id: adiciona FK → organizations(id) ON DELETE CASCADE
--   3. ai_agent_messages.tokens_used: adiciona CHECK (tokens_used >= 0)
--
-- Fixes (LOW):
--   4. ai_agent_credentials: adiciona updated_at + trigger touch_updated_at
--
-- NOTA: a coluna vault_secret_id armazena o UUID retornado por vault.create_secret(),
--       não o nome do secret. A Edge Function save-ai-credential deve persistir esse UUID.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. vault_key → vault_secret_id (text → uuid) ─────────────────────────────
-- Renomeia e converte a coluna para uuid, alinhando com smtp_vault_id / evolution_vault_id.
-- Limpa linhas existentes com vault_key em formato de nome (não-UUID) antes do cast.
-- Os secrets no vault permanecem mas ficam órfãos; usuários precisam re-cadastrar credenciais.
DELETE FROM public.ai_agent_credentials
  WHERE vault_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

ALTER TABLE public.ai_agent_credentials
  RENAME COLUMN vault_key TO vault_secret_id;

ALTER TABLE public.ai_agent_credentials
  ALTER COLUMN vault_secret_id TYPE uuid USING vault_secret_id::uuid;

ALTER TABLE public.ai_agent_credentials
  ADD CONSTRAINT ai_agent_credentials_vault_secret_id_unique UNIQUE (vault_secret_id);

-- ── 2. org_id FK em ai_agent_messages ────────────────────────────────────────
ALTER TABLE public.ai_agent_messages
  ADD CONSTRAINT ai_agent_messages_org_id_fkey
    FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

-- ── 3. CHECK tokens_used >= 0 ────────────────────────────────────────────────
ALTER TABLE public.ai_agent_messages
  ADD CONSTRAINT ai_agent_messages_tokens_used_non_negative
    CHECK (tokens_used >= 0);

-- ── 4. updated_at em ai_agent_credentials ────────────────────────────────────
ALTER TABLE public.ai_agent_credentials
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS touch_ai_agent_credentials_updated_at ON public.ai_agent_credentials;
CREATE TRIGGER touch_ai_agent_credentials_updated_at
  BEFORE UPDATE ON public.ai_agent_credentials
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ── 5. Recriar RPC get_ai_agent_key com lookup por id (não por name) ─────────
-- A versão anterior buscava WHERE name = vault_key (texto).
-- A nova versão busca WHERE id = vault_secret_id (uuid), igual a get_smtp_password.
CREATE OR REPLACE FUNCTION public.get_ai_agent_key(
  p_credential_id uuid,
  p_org_id        uuid
)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::text
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT vault_secret_id
    FROM public.ai_agent_credentials
    WHERE id     = p_credential_id
      AND org_id = p_org_id   -- impede acesso cross-org
  );
$$;

-- Garante que somente service_role executa (Edge Functions com service_role key)
REVOKE ALL    ON FUNCTION public.get_ai_agent_key(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ai_agent_key(uuid, uuid) TO service_role;
