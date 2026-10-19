-- Migration 613: conexões MCP da DizPara — coluna discriminadora em api_tokens, limite por plano,
-- liga/desliga global e por org, RPCs de gestão. Ver docs/superpowers/specs/2026-10-18-mcp-server-design.md.

-- ── 1) api_tokens.kind: mesma tabela para tokens REST ('api') e conexões MCP ('mcp') ────────────────────────────────────────────
ALTER TABLE public.api_tokens
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'api' CHECK (kind IN ('api','mcp'));

COMMENT ON COLUMN public.api_tokens.kind IS
  'Tipo de credencial: ''api'' (token REST, prefixo dzp_live_) ou ''mcp'' (conexão MCP, prefixo dzp_mcp_). Mesma tabela, quota/limite/escopo avaliados por kind.';

-- ── 2) plan_resource_limit: corpo VIVO de 605_lead_site_enrichment.sql + ramo mcp_connections ───────────────────────────────────
-- ATENÇÃO (CLAUDE.md): CREATE OR REPLACE sem colar o CASE inteiro já apagou recursos de outros planos duas vezes (230, 417).
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
RETURNS integer
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5  -- era 3; sem sub-limite de tipo, qualquer combinação até 5+
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    -- Recursos novos (Fase 2, Bloco 1, 2026-09-21) --------------------------
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 10
        WHEN 'pro'      THEN 30
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_rules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 30
        WHEN 'inicial'  THEN 100
        WHEN 'pro'      THEN 500
        WHEN 'business' THEN 2000
        ELSE 0
      END
    WHEN p_resource = 'automation_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- Recurso novo (migration 561): envios reais de Fluxos PLUS por mês, por org (WhatsApp + e-mail juntos, nós de ação de um
    -- fluxo). Mesmos números de automation_send_volume_monthly -- mesma categoria/filosofia (teto de segurança generoso,
    -- feature estabelecida).
    WHEN p_resource = 'flow_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- NOVO 566: API pública. Existe em TODOS os planos; o que muda é a quantidade de credenciais (as cotas de
    -- leads/campanhas/etc. que a API consome continuam sendo as do plano).
    WHEN p_resource = 'api_tokens' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 20
        ELSE 0
      END
    WHEN p_resource = 'api_webhook_endpoints' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 0
      END
    -- NOVO 605: leituras de site de lead por mês, por org (cota do enriquecimento pelo site).
    WHEN p_resource = 'lead_enrichment_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 400
        WHEN 'inicial'  THEN 900
        WHEN 'pro'      THEN 2600
        WHEN 'business' THEN 30000
        ELSE 0
      END
    -- NOVO 613: conexões MCP ativas por org (servidor MCP da DizPara).
    WHEN p_resource = 'mcp_connections' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    ELSE 0
  END;
$$;

REVOKE ALL ON FUNCTION public.plan_resource_limit(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- ── 3) Limite de tokens de API passa a contar SÓ kind='api' (conexões MCP têm limite próprio) ──────────────────────────────────
-- Corpo VIVO de 566_api_tokens_plan_limit.sql:232-268 + um único ajuste: AND kind = 'api' na contagem.
CREATE OR REPLACE FUNCTION public.enforce_api_tokens_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan     text;
  v_override integer;
  v_limit    integer;
  v_count    integer;
BEGIN
  -- FOR UPDATE na linha da org serializa INSERTs concorrentes da mesma org
  -- (2 abas, requisição retentada). Lê plano+override NA MESMA instrução que
  -- trava, pra não haver janela entre ler e travar.
  SELECT plan, api_tokens_limit INTO v_plan, v_override
    FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW; -- a FK de org_id falha logo em seguida com erro claro
  END IF;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'api_tokens'));

  SELECT count(*) INTO v_count
    FROM public.api_tokens
   WHERE org_id = NEW.org_id
     AND kind = 'api'
     AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % token(s) de API ativo(s) atingido para o plano %. Revogue um token ou faça upgrade.', v_limit, v_plan
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:api_tokens';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_api_tokens_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_api_tokens_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_api_tokens_limit ON public.api_tokens;
CREATE TRIGGER trg_enforce_api_tokens_limit
  BEFORE INSERT ON public.api_tokens
  FOR EACH ROW WHEN (NEW.kind = 'api') EXECUTE FUNCTION public.enforce_api_tokens_limit();

-- ── 4) Limite de conexões MCP ATIVAS por org (kind='mcp'), isolado do limite de tokens de API ─────────────────────────────────
-- get_org_resource_limit não lista 'mcp_connections' no CASE de override, então cai no
-- plan_resource_limit acima (sem editar aquela função).
CREATE OR REPLACE FUNCTION public.enforce_mcp_connections_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_limit integer;
  v_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_limit := public.get_org_resource_limit(NEW.org_id, 'mcp_connections');

  SELECT count(*) INTO v_count
    FROM public.api_tokens
   WHERE org_id = NEW.org_id
     AND kind = 'mcp'
     AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % conexão(ões) MCP ativa(s) atingido para o plano %. Revogue uma conexão ou faça upgrade.', v_limit, v_plan
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:mcp_connections';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_mcp_connections_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_mcp_connections_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_mcp_connections_limit ON public.api_tokens;
CREATE TRIGGER trg_enforce_mcp_connections_limit
  BEFORE INSERT ON public.api_tokens
  FOR EACH ROW WHEN (NEW.kind = 'mcp') EXECUTE FUNCTION public.enforce_mcp_connections_limit();
