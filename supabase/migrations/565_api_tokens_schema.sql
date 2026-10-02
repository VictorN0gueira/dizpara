-- Migration 565: API pública — tabela de tokens + helpers de escopo/permissão.
--
-- CONTEXTO: o DizPara não tinha NENHUMA credencial para integração externa
-- (Postman, N8N, Make). Esta migration cria a fundação: tokens Bearer por
-- usuário, com escopos, expiração e soft-revoke. Plano completo em
-- docs/api/ e no plano de implementação da feature.
--
-- DECISÕES DE SEGURANÇA (cada uma resolve uma armadilha real do CLAUDE.md):
--
-- 1) A tabela NÃO é acessível por `authenticated` de forma alguma (RLS ligada,
--    zero policies, zero GRANT). Toda leitura/escrita passa por RPCs
--    SECURITY DEFINER (migration 567). Motivo: `REVOKE UPDATE (coluna)` é
--    no-op neste projeto quando a role tem GRANT de tabela inteira -- então a
--    única forma de garantir que `token_hash`/`scopes`/`revoked_at` nunca
--    sejam lidos ou reescritos direto via PostgREST é não dar acesso nenhum.
--
-- 2) O token em claro NUNCA é gravado. Guardamos só `token_prefix` (pra o
--    usuário reconhecer o token na lista) e `token_hash` (SHA-256 hex). SHA-256
--    sem salt é o certo aqui: o token tem 256 bits de entropia (não é senha de
--    baixa entropia), e o lookup por request precisa ser barato.
--
-- 3) Os escopos NÃO têm CHECK contra o universo de escopos válidos. Se o
--    universo encolhesse no futuro, um CHECK quebraria o UPDATE de revogação
--    de tokens antigos (o Postgres reavalia CHECK em todo UPDATE da linha).
--    A validação do universo é feita na RPC de criação.
--
-- 4) `api_profile_can_scope` é a FONTE ÚNICA de "qual permissão cada escopo
--    exige". É usada na criação (não conceder mais do que o dono pode) E na
--    validação a cada request (se o dono foi rebaixado depois, o token perde
--    o escopo na hora -- sem isso, rebaixar um membro deixaria o token antigo
--    com poder que o membro não tem mais).
--
-- 5) Todas as funções nascem com EXECUTE aberto pra anon/authenticated/public
--    (ALTER DEFAULT PRIVILEGES do schema public) -- o REVOKE nomeia as três
--    explicitamente e é confirmado com has_function_privilege no dry-run.

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Identidade herdada: toda ação feita com este token é auditada como este
  -- usuário. ON DELETE CASCADE: se o perfil some, o token some junto (não
  -- deve sobreviver ao usuário que o criou).
  created_by    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  token_prefix  text NOT NULL CHECK (char_length(token_prefix) BETWEEN 8 AND 32),
  token_hash    text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes        text[] NOT NULL CHECK (cardinality(scopes) >= 1),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Lookup do caminho quente (validate_api_token roda a cada request da API).
CREATE UNIQUE INDEX IF NOT EXISTS uq_api_tokens_token_hash
  ON public.api_tokens (token_hash);
-- Contagem de tokens ativos (trigger de limite de plano) e listagem da org.
CREATE INDEX IF NOT EXISTS idx_api_tokens_org_active
  ON public.api_tokens (org_id) WHERE revoked_at IS NULL;
-- FK + "meus tokens" (member vê só os seus).
CREATE INDEX IF NOT EXISTS idx_api_tokens_created_by
  ON public.api_tokens (created_by);

DROP TRIGGER IF EXISTS api_tokens_updated_at ON public.api_tokens;
CREATE TRIGGER api_tokens_updated_at
  BEFORE UPDATE ON public.api_tokens
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
-- Sem policy nenhuma = default-deny pra authenticated/anon. Só service_role
-- (bypassa RLS) e as RPCs SECURITY DEFINER acessam.

REVOKE ALL ON TABLE public.api_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_tokens TO service_role;

COMMENT ON TABLE public.api_tokens IS
  'Tokens Bearer da API pública. Acesso SOMENTE via RPCs SECURITY DEFINER (create_api_token/revoke_api_token/list_api_tokens/validate_api_token) -- sem GRANT pra authenticated de propósito (REVOKE por coluna é no-op neste projeto). token_hash = SHA-256 hex; o segredo em claro nunca é persistido.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Universo de escopos válidos. Fonte única no banco -- o teste de paridade do
-- frontend (src/features/api/lib/__tests__) lê ESTE array literal e compara
-- com apiScopes.ts, pra um escopo novo nunca existir só de um lado.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_token_allowed_scopes()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'leads:read', 'leads:write', 'leads:delete',
    'campaigns:read', 'campaigns:send',
    'forms:read', 'forms:write', 'forms:submit',
    'pipeline:read', 'pipeline:write',
    'groups:read', 'groups:write',
    'smartlists:read',
    'tags:read', 'tags:write',
    'whatsapp:read',
    'templates:read',
    'org:read',
    'webhooks:manage'
  ]::text[];
$$;

-- Réplica de public.has_permission(text) pra um perfil ARBITRÁRIO (a original
-- lê auth.uid(), então não serve pro validate_api_token, que roda como
-- service_role pra um dono de token que não é o chamador). MESMA lógica da
-- has_permission viva (migration 366): owner=true; flag explícita vence;
-- admin=true por padrão; member=6 chaves padrão. Se has_permission mudar, esta
-- tem que mudar junto.
CREATE OR REPLACE FUNCTION public.api_profile_has_permission(p_role text, p_permissions jsonb, p_key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role = 'owner' THEN true
    WHEN (p_permissions ->> p_key) IS NOT NULL THEN (p_permissions ->> p_key)::boolean
    WHEN p_role = 'admin' THEN true
    ELSE p_key IN (
      'can_manage_campaigns', 'can_manage_forms', 'can_access_radar',
      'can_access_pipeline', 'can_access_calendar', 'can_access_smart_lists'
    )
  END;
$$;

-- Qual permissão do app cada escopo da API exige. Espelha o que a UI já exige
-- (menu/rotas gateados por permissionKey) -- a API nunca concede mais do que a
-- tela equivalente concederia ao mesmo usuário.
CREATE OR REPLACE FUNCTION public.api_profile_can_scope(p_role text, p_permissions jsonb, p_scope text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_scope
    WHEN 'leads:read'        THEN true
    WHEN 'leads:write'       THEN true
    WHEN 'leads:delete'      THEN public.api_profile_has_permission(p_role, p_permissions, 'can_delete_leads')
    WHEN 'campaigns:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:send'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'forms:read'        THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:write'       THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:submit'      THEN true
    WHEN 'pipeline:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'pipeline:write'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'groups:read'       THEN true
    WHEN 'groups:write'      THEN true
    WHEN 'smartlists:read'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')
    WHEN 'tags:read'         THEN true
    WHEN 'tags:write'        THEN p_role IN ('owner', 'admin')
    WHEN 'whatsapp:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')
    WHEN 'templates:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'org:read'          THEN true
    WHEN 'webhooks:manage'   THEN p_role IN ('owner', 'admin')
    ELSE false
  END;
$$;

-- Funções puras/internas: só service_role (e as RPCs DEFINER, que rodam como
-- dono e não precisam de GRANT).
REVOKE ALL ON FUNCTION public.api_token_allowed_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_token_allowed_scopes() TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_has_permission(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_has_permission(text, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_can_scope(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_can_scope(text, jsonb, text) TO service_role;

NOTIFY pgrst, 'reload schema';
