-- Servidores MCP (Model Context Protocol) cadastrados por organizacao.
-- Token de autenticacao opcional, guardado no Vault via vault_secret_id (uuid),
-- MESMO PADRAO ja corrigido em ai_agent_credentials nesta sessao (NAO usar
-- vault_key/text — essa coluna foi renomeada e nao existe mais no projeto).

CREATE TABLE IF NOT EXISTS public.mcp_servers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by      uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name            text NOT NULL,
  url             text NOT NULL,
  vault_secret_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mcp_servers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "mcp_servers_isolation"
  ON public.mcp_servers
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_mcp_servers_org
  ON public.mcp_servers(org_id, created_at DESC);

-- Busca o token decifrado do Vault, validando que o servidor pertence a org
-- antes de decifrar. Retorna NULL se o servidor nao tiver vault_secret_id
-- (servidor sem autenticacao). Mesmo padrao exato de get_ai_agent_key.
CREATE OR REPLACE FUNCTION public.get_mcp_server_key(
  p_server_id uuid,
  p_org_id    uuid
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
    FROM public.mcp_servers
    WHERE id     = p_server_id
      AND org_id = p_org_id
  );
$$;

REVOKE ALL ON FUNCTION public.get_mcp_server_key(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_mcp_server_key(uuid, uuid) TO service_role;
