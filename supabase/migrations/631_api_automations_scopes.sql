-- Migration 910: escopos `automations:read`/`automations:write` (gatilhos
-- clássicos, tabela `triggers`, motor `trigger-processor`) via API pública.
-- Task 1 do plano de completude API/MCP "automações clássicas"
-- (2026-10-23) -- só prepara os escopos; as rotas GET/POST/PATCH/DELETE
-- vêm nas Tasks 3-6, por cima destes escopos.
--
-- Reescreve `api_token_allowed_scopes()` e `api_profile_can_scope()`
-- COLANDO o corpo VIVO (lido via `pg_get_functiondef` em produção em
-- 2026-10-23, confirmado idêntico ao snapshot do Task 0 -- já inclui
-- 'analytics:read', adicionado por um plano paralelo irmão que ainda não
-- foi mesclado nesta branch; carregado pra frente sem alteração, não é
-- responsabilidade desta migration) inteiro (armadilha do CLAUDE.md:
-- CREATE OR REPLACE perde lógica quando a reescrita parte de uma versão
-- antiga/parcial em vez da definição viva).
--
-- Permissão e papel exigidos (ver task-0-findings.md §7): `triggers` tem
-- SOMENTE UMA policy PERMISSIVE (`triggers_admin_all`, migration 151,
-- owner/admin), então `can_access_automations` concedido a um member hoje
-- não tem efeito nenhum na tela real (RLS nega tudo pra ele de qualquer
-- forma). Pra não abrir pela API um acesso que o member não tem na tela,
-- os dois escopos exigem o MESMO piso de papel que `tags:write`/
-- `webhooks:manage` já usam (`p_role IN ('owner', 'admin')`), em conjunto
-- (AND) com a permissão `can_access_automations` -- mesma permissão
-- compartilhada entre read/write, igual ao par `smartlists:read`/
-- `smartlists:write`.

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
    'automations:read', 'automations:write',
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
    WHEN 'automations:read'  THEN p_role IN ('owner', 'admin') AND public.api_profile_has_permission(p_role, p_permissions, 'can_access_automations')
    WHEN 'automations:write' THEN p_role IN ('owner', 'admin') AND public.api_profile_has_permission(p_role, p_permissions, 'can_access_automations')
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
