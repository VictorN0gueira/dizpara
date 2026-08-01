-- Ultimate Code Review — Fase 26.6 (ALTO).
--
-- Segredos do nó HTTP (Bearer token, senha Basic Auth, valor de API key)
-- ficavam em TEXTO PURO dentro de flow_automations.nodes (jsonb) — tanto no
-- nó "Ferramenta HTTP" do agente de IA (HttpToolConfigPanel.tsx) quanto no
-- nó de ação HTTP simples (FlowConfigPanel.tsx). type="password" só escondia
-- na TELA — qualquer membro com leitura do fluxo, ou do histórico de
-- versões (flow_automation_versions), recebia a credencial em claro. O nó
-- de Modelo de IA ao lado já resolve isso: guarda só um credential_id, a
-- chave real fica no Vault (ai_agent_credentials, migration 232/233).
--
-- Fix: mesma arquitetura, nova tabela dedicada. Reusa os wrappers de Vault
-- JÁ EXISTENTES (create_ai_vault_secret/delete_ai_vault_secret, migration
-- 233) — são genéricos (qualquer texto), não específicos de IA.

CREATE TABLE IF NOT EXISTS public.http_tool_credentials (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Rótulo pra edição posterior — o secret nunca é lido de volta pra UI depois de salvo.
  label       text,
  vault_secret_id uuid    NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.http_tool_credentials ENABLE ROW LEVEL SECURITY;

CREATE POLICY "http_tool_credentials_isolation"
  ON public.http_tool_credentials
  FOR ALL
  USING  (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

-- Leitura do secret real — mesmo padrão de get_ai_agent_key (migration 232):
-- valida org_id ANTES de acessar vault.decrypted_secrets. Chamada só por
-- Edge Functions com service_role (ai-agent-handler/executeHttpTool e o nó
-- action/http em flow-processor/index.ts).
CREATE OR REPLACE FUNCTION public.get_http_tool_credential_secret(
  p_credential_id uuid,
  p_org_id        uuid
)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT vs.decrypted_secret
  FROM public.http_tool_credentials c
  JOIN vault.decrypted_secrets vs ON vs.id = c.vault_secret_id
  WHERE c.id = p_credential_id AND c.org_id = p_org_id;
$$;

REVOKE ALL ON FUNCTION public.get_http_tool_credential_secret(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_http_tool_credential_secret(uuid, uuid) TO service_role;
