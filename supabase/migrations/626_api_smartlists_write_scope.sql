-- Migration 626: escopo `smartlists:write` (criar/editar/excluir Smart List via
-- API pública). Task 1 do plano de completude API/MCP (2026-10-23) -- hoje
-- `GET /smart-lists*` já existe, mas não há como criar/editar/excluir uma
-- Smart List pela API; esta migration só prepara o escopo (as rotas
-- POST/PATCH/DELETE vêm nas Tasks 2-4, por cima deste escopo).
--
-- Reescreve `api_token_allowed_scopes()` e `api_profile_can_scope()` COLANDO
-- o corpo VIVO (lido via `pg_get_functiondef` em produção em 2026-10-23,
-- idêntico ao que a migration 624 deixou -- a 625 não tocou nelas) inteiro
-- (armadilha do CLAUDE.md: CREATE OR REPLACE perde lógica quando a reescrita
-- parte de uma versão antiga/parcial, em vez da definição viva). Mesma
-- permissão de `smartlists:read` (`can_access_smart_lists`) -- é a mesma
-- tela/feature, só que com permissão de escrita.

CREATE OR REPLACE FUNCTION public.api_token_allowed_scopes()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'leads:read', 'leads:write', 'leads:delete', 'leads:capture',
    'campaigns:read', 'campaigns:write', 'campaigns:send',
    'forms:read', 'forms:write', 'forms:submit',
    'pipeline:read', 'pipeline:write',
    'groups:read', 'groups:write',
    'smartlists:read', 'smartlists:write',
    'tags:read', 'tags:write',
    'whatsapp:read',
    'templates:read',
    'org:read',
    'webhooks:manage'
  ]::text[];
$$;

CREATE OR REPLACE FUNCTION public.api_profile_can_scope(p_role text, p_permissions jsonb, p_scope text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_scope
    WHEN 'leads:read'        THEN true
    WHEN 'leads:write'       THEN true
    WHEN 'leads:delete'      THEN public.api_profile_has_permission(p_role, p_permissions, 'can_delete_leads')
    WHEN 'leads:capture'     THEN true
    WHEN 'campaigns:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:write'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'campaigns:send'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'forms:read'        THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:write'       THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_forms')
    WHEN 'forms:submit'      THEN true
    WHEN 'pipeline:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'pipeline:write'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_pipeline')
    WHEN 'groups:read'       THEN true
    WHEN 'groups:write'      THEN true
    WHEN 'smartlists:read'   THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')
    WHEN 'smartlists:write'  THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_smart_lists')
    WHEN 'tags:read'         THEN true
    WHEN 'tags:write'        THEN p_role IN ('owner', 'admin')
    WHEN 'whatsapp:read'     THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')
    WHEN 'templates:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'org:read'          THEN true
    WHEN 'webhooks:manage'   THEN p_role IN ('owner', 'admin')
    ELSE false
  END;
$$;

-- CREATE OR REPLACE preserva o ACL (mesma assinatura das duas funções, sem
-- parâmetro novo): continuam service_role-only, como na 571/565/624.
-- Reafirmado explicitamente pra não depender disso (CLAUDE.md).
REVOKE ALL ON FUNCTION public.api_token_allowed_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_token_allowed_scopes() TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_can_scope(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_can_scope(text, jsonb, text) TO service_role;

NOTIFY pgrst, 'reload schema';
