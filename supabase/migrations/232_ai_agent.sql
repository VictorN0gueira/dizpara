-- ─────────────────────────────────────────────────────────────────────────────
-- 232: AI Agent — credenciais por org e histórico de conversas por lead/nó
--
-- Tabelas:
--   public.ai_agent_credentials  → metadados da API key por org (chave real no Vault)
--   public.ai_agent_messages     → histórico de mensagens por lead × nó de fluxo
--
-- RPC SECURITY DEFINER:
--   public.get_ai_agent_key(p_credential_id, p_org_id)
--     → valida ownership antes de buscar em vault.decrypted_secrets
--     → retorna NULL se não encontrado (nunca expõe segredo de outra org)
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. ai_agent_credentials ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_agent_credentials (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider    text        NOT NULL CHECK (provider IN (
                            'anthropic','openai','gemini','groq',
                            'openrouter','deepseek','grok'
                          )),
  name        text        NOT NULL,
  vault_key   text        NOT NULL,   -- nome do secret no Vault, nunca a chave em si
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_credentials ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ai_agent_credentials_isolation"
  ON public.ai_agent_credentials
  FOR ALL
  USING  (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_ai_agent_credentials_org
  ON public.ai_agent_credentials(org_id);

-- ── 2. ai_agent_messages ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_agent_messages (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL,
  flow_id     uuid        NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  node_id     text        NOT NULL,
  lead_id     uuid        REFERENCES public.leads(id) ON DELETE CASCADE,
  role        text        NOT NULL CHECK (role IN ('user','assistant')),
  content     text        NOT NULL,
  tokens_used integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_agent_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ai_agent_messages_isolation"
  ON public.ai_agent_messages
  FOR ALL
  USING  (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

-- Índice crítico: isola e ordena o histórico por conversa (org × flow × node × lead)
CREATE INDEX IF NOT EXISTS idx_ai_agent_messages_history
  ON public.ai_agent_messages(org_id, flow_id, node_id, lead_id, created_at DESC);

-- ── 3. RPC de leitura segura da chave via Vault ───────────────────────────────
-- Valida org_id ANTES de acessar vault.decrypted_secrets.
-- Chamada exclusiva de Edge Functions com service_role — nunca pelo frontend.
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
  WHERE name = (
    SELECT vault_key
    FROM public.ai_agent_credentials
    WHERE id     = p_credential_id
      AND org_id = p_org_id   -- impede acesso cross-org
  );
$$;

-- Apenas service_role pode executar (Edge Functions com service_role key)
REVOKE ALL   ON FUNCTION public.get_ai_agent_key(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ai_agent_key(uuid, uuid) TO service_role;
