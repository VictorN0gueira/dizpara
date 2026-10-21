-- Migration 623: visao do superadmin sobre API/Webhooks/MCP (Fase 10 do plano mestre do
-- servidor MCP, docs/superpowers/plans/2026-10-18-mcp-server-plan.md).
--
-- O painel de superadmin nunca mostrou tokens de API nem webhooks (esquecido quando foram
-- construidos, migrations 565-581) -- esta fase cobre os tres de uma vez (tokens, webhooks,
-- conexoes MCP). So a leitura PLATAFORMA-INTEIRA (nao escopada a 1 org) vira RPC aqui, no
-- mesmo padrao das outras secoes de AdminSystem.tsx (admin_email_health, admin_waba_health,
-- etc. -- migrations 431/509/540): RPC direta, SECURITY DEFINER, is_platform_admin() checado
-- por dentro (GRANT aberto pra authenticated, igual mcp_set_config/get_mcp_status).
--
-- A leitura POR ORG (action 'get_org_api_integrations') e as 3 acoes de controle de abuso (revogar
-- conexao / desativar webhook / desligar MCP de uma org) NAO entram aqui -- vao como novas
-- "actions" dentro da Edge Function admin-actions (_shared/admin-auth.ts: auditLog grava em
-- admin_audit_log, nunca em org_activity_log -- toda mutacao/leitura sensivel cross-org deste
-- projeto passa por ali, nao por RPC direta; so leituras PLATAFORMA-INTEIRA sao RPC direta).

CREATE OR REPLACE FUNCTION public.admin_integrations_overview()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_api_active       integer;
  v_api_revoked       integer;
  v_mcp_active        integer;
  v_mcp_revoked       integer;
  v_wh_active         integer;
  v_wh_paused         integer;
  v_wh_disabled       integer;
  v_wh_backlog        integer;
  v_wh_failed_24h     integer;
  v_orgs_mcp_enabled  integer;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma podem ver esta visão'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*) FILTER (WHERE kind = 'api' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())),
         count(*) FILTER (WHERE kind = 'api' AND revoked_at IS NOT NULL),
         count(*) FILTER (WHERE kind = 'mcp' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())),
         count(*) FILTER (WHERE kind = 'mcp' AND revoked_at IS NOT NULL)
    INTO v_api_active, v_api_revoked, v_mcp_active, v_mcp_revoked
    FROM public.api_tokens;

  SELECT count(*) FILTER (WHERE status = 'active'),
         count(*) FILTER (WHERE status = 'paused'),
         count(*) FILTER (WHERE status = 'disabled')
    INTO v_wh_active, v_wh_paused, v_wh_disabled
    FROM public.api_webhook_endpoints;

  SELECT count(*) FILTER (WHERE status IN ('pending', 'delivering')),
         count(*) FILTER (WHERE status = 'exhausted' AND last_attempt_at > now() - interval '24 hours')
    INTO v_wh_backlog, v_wh_failed_24h
    FROM public.api_webhook_deliveries;

  -- Conta por org (nao por conexao): quantas organizações têm o MCP de fato disponível
  -- agora (global + plano + toggle da própria org combinados, mesma função que o gateway usa).
  SELECT count(*) INTO v_orgs_mcp_enabled
    FROM public.organizations o
   WHERE public.mcp_enabled_for(o.id);

  RETURN jsonb_build_object(
    'api_tokens_active', v_api_active,
    'api_tokens_revoked', v_api_revoked,
    'mcp_connections_active', v_mcp_active,
    'mcp_connections_revoked', v_mcp_revoked,
    'webhook_endpoints_active', v_wh_active,
    'webhook_endpoints_paused', v_wh_paused,
    'webhook_endpoints_disabled', v_wh_disabled,
    'webhook_backlog', v_wh_backlog,
    'webhook_failed_24h', v_wh_failed_24h,
    'orgs_with_mcp_enabled', v_orgs_mcp_enabled
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_integrations_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_integrations_overview() TO authenticated, service_role;
