-- Migration 628: escopo `analytics:read` (ler métricas agregadas do dashboard
-- via API pública). Task 1 do plano de housekeeping de métricas do dashboard
-- (2026-10-23) -- hoje não existe nenhuma rota de analytics na API; esta
-- migration só prepara o escopo (a rota GET /analytics/summary vem numa
-- task posterior, por cima deste escopo).
--
-- `/dashboard` (src/app/App.tsx) não tem `PermissionRoute`/`requiredPermission`
-- -- qualquer membro autenticado acessa a tela hoje. Por isso o escopo é
-- mapeado incondicionalmente pra `true` em api_profile_can_scope, igual a
-- `org:read`/`leads:read`/`groups:read` (nenhuma permissão `can_*` gate essa
-- tela), em vez de exigir uma permissão que não existe pra ela.
--
-- Reescreve `api_token_allowed_scopes()` e `api_profile_can_scope()` COLANDO
-- o corpo VIVO (lido via `pg_get_functiondef` em produção em 2026-10-23)
-- inteiro (armadilha do CLAUDE.md: CREATE OR REPLACE perde lógica quando a
-- reescrita parte de uma versão antiga/parcial, em vez da definição viva).
--
-- NOTA: um implementador anterior desta mesma task já tinha aplicado esta
-- EXATA mudança em produção antes de ser interrompido, sem deixar nenhum
-- arquivo de migration versionado (órfão, descartado sem evidência de
-- dry-run/commit). Confirmado ao vivo via `pg_get_functiondef` em 2026-10-23
-- que as duas funções já tinham `analytics:read` com o corpo abaixo
-- (idêntico ao que esta migration define) e o ACL (service_role-only, dono
-- supabase_admin) já intacto -- esta migration só faz essa mudança passar a
-- existir também no repositório/ledger de migrations, reaplicando o mesmo
-- `CREATE OR REPLACE` (idempotente) pra manter o par banco<->repo coerente.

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
    'email:read',
    'templates:read',
    'org:read',
    'analytics:read',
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
    WHEN 'email:read'        THEN public.api_profile_has_permission(p_role, p_permissions, 'can_access_connections')
    WHEN 'templates:read'    THEN public.api_profile_has_permission(p_role, p_permissions, 'can_manage_campaigns')
    WHEN 'org:read'          THEN true
    WHEN 'analytics:read'    THEN true
    WHEN 'webhooks:manage'   THEN p_role IN ('owner', 'admin')
    ELSE false
  END;
$$;

-- CREATE OR REPLACE preserva o ACL (mesma assinatura das duas funções, sem
-- parâmetro novo): continuam service_role-only, como na 571/565/624/626/627.
-- Reafirmado explicitamente pra não depender disso (CLAUDE.md).
REVOKE ALL ON FUNCTION public.api_token_allowed_scopes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_token_allowed_scopes() TO service_role;
REVOKE ALL ON FUNCTION public.api_profile_can_scope(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_profile_can_scope(text, jsonb, text) TO service_role;

NOTIFY pgrst, 'reload schema';
