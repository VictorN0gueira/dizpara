-- Multiplos metodos de autenticacao pra servidores MCP: nenhum, bearer,
-- basic, headers customizados, OAuth client credentials.

ALTER TABLE public.mcp_servers
  ADD COLUMN IF NOT EXISTS auth_type text NOT NULL DEFAULT 'bearer'
    CHECK (auth_type IN ('none', 'bearer', 'basic', 'custom_headers', 'oauth_client_credentials')),
  ADD COLUMN IF NOT EXISTS oauth_token_url text,
  ADD COLUMN IF NOT EXISTS oauth_client_id text,
  ADD COLUMN IF NOT EXISTS oauth_scope text;

-- Backfill: servidores ja cadastrados (so tinham bearer/nenhum ate agora)
-- recebem o auth_type correto conforme se ja tem um secret guardado.
UPDATE public.mcp_servers SET auth_type = 'none' WHERE vault_secret_id IS NULL;

-- O default 'bearer' acima e so pra o ALTER TABLE nao falhar em linhas
-- existentes sem valor; daqui pra frente, todo INSERT novo deve informar
-- auth_type explicitamente (o codigo da Task 3 sempre envia), entao o
-- default vira 'none' (o mais seguro caso alguem esqueca de enviar).
ALTER TABLE public.mcp_servers ALTER COLUMN auth_type SET DEFAULT 'none';
