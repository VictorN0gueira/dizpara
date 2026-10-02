-- Migration 566: limites de plano para a API pública (tokens e endpoints de
-- webhook) + override por org ("Business sob medida", padrão da migration 536).
--
-- Reescreve 3 funções MULTI-BRANCH. Armadilha real e recorrente do CLAUDE.md
-- (migrations 230, 417, 455): `CREATE OR REPLACE` colando só o trecho novo
-- apaga recursos de outros planos. Por isso cada corpo abaixo é a definição
-- VIVA inteira (lida com pg_get_functiondef em 2026-10-02, após a 561/564),
-- com APENAS os acréscimos marcados "NOVO 566":
--   * plan_resource_limit      -> 12 branches vivos + api_tokens + api_webhook_endpoints
--   * get_org_resource_limit   -> 8 overrides vivos + 2 novos
--   * _sync_leads_storage_cap  -> reset de 8 overrides vivos + 2 novos
--
-- Limites (a API existe em TODOS os planos -- decisão do dono; a diferença
-- entre planos vem dos limites que já existem + do nº de tokens):
--   api_tokens:            basico 1 / inicial 2 / pro 5 / business 20
--   api_webhook_endpoints: basico 1 / inicial 3 / pro 10 / business 25
--
-- Triggers de contagem usam SELECT ... FOR UPDATE na linha da org (NUNCA
-- FOR SHARE -- não serializa, bug real das migrations 231/493).

-- 1) Overrides por org (nullable = usa o padrão do plano).
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS api_tokens_limit integer,
  ADD COLUMN IF NOT EXISTS api_webhook_endpoints_limit integer;

COMMENT ON COLUMN public.organizations.api_tokens_limit IS
  'Override do nº de tokens de API ativos (NULL = padrão do plano via plan_resource_limit). Zerado na troca de plano (_sync_leads_storage_cap).';
COMMENT ON COLUMN public.organizations.api_webhook_endpoints_limit IS
  'Override do nº de endpoints de webhook de saída (NULL = padrão do plano). Zerado na troca de plano.';

-- 2) plan_resource_limit: definição viva inteira + 2 branches novos.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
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
    -- Recurso novo (migration 561): envios reais de Fluxos PLUS por mês, por
    -- org (WhatsApp + e-mail juntos, nós de ação de um fluxo). Mesmos
    -- números de automation_send_volume_monthly -- mesma categoria/
    -- filosofia (teto de segurança generoso, feature estabelecida).
    WHEN p_resource = 'flow_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- NOVO 566: API pública. Existe em TODOS os planos; o que muda é a
    -- quantidade de credenciais (as cotas de leads/campanhas/etc. que a API
    -- consome continuam sendo as do plano).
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
    ELSE 0
  END;
$function$;

-- CREATE OR REPLACE preserva grants; reafirma o estado vivo (authenticated +
-- service_role, igual à 561) pra não depender de memória.
REVOKE ALL ON FUNCTION public.plan_resource_limit(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- 3) get_org_resource_limit: definição viva inteira + 2 overrides novos.
CREATE OR REPLACE FUNCTION public.get_org_resource_limit(p_org_id uuid, p_resource text)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_plan text;
  v_override integer;
BEGIN
  SELECT plan, CASE p_resource
    WHEN 'email_configs' THEN email_configs_limit
    WHEN 'whatsapp_instances' THEN whatsapp_instances_limit
    WHEN 'flow_automations' THEN flow_automations_limit
    WHEN 'triggers' THEN triggers_limit
    WHEN 'radar_monitors' THEN radar_monitors_limit
    WHEN 'campaign_schedules' THEN campaign_schedules_limit
    WHEN 'whatsapp_templates' THEN whatsapp_templates_limit
    WHEN 'official_automations' THEN official_automations_limit
    WHEN 'api_tokens' THEN api_tokens_limit
    WHEN 'api_webhook_endpoints' THEN api_webhook_endpoints_limit
    ELSE NULL
  END
  INTO v_plan, v_override
  FROM public.organizations WHERE id = p_org_id;

  RETURN COALESCE(v_override, public.plan_resource_limit(v_plan, p_resource));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_org_resource_limit(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_org_resource_limit(uuid, text) TO service_role;

-- 4) _sync_leads_storage_cap: definição viva inteira + reset dos 2 overrides
--    novos (configuração órfã de um cliente antigo nunca vaza pro plano novo).
CREATE OR REPLACE FUNCTION public._sync_leads_storage_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.plan IS DISTINCT FROM NEW.plan THEN
    NEW.leads_storage_cap := public.leads_storage_cap_for_plan(NEW.plan);
    NEW.whatsapp_campaign_limit := public.whatsapp_campaign_limit_for_plan(NEW.plan);
    -- Migration 536: limites personalizados por org (Business "sob medida")
    -- só fazem sentido enquanto a org está no plano em que foram definidos
    -- -- ao trocar de plano (pra QUALQUER plano, não só saindo de business),
    -- os 8 overrides voltam a NULL (usa o padrão do plano novo). Evita
    -- configuração órfã de um cliente antigo vazando pro comportamento de
    -- outro plano (mesmo raciocínio já aplicado aos 2 campos acima).
    NEW.email_configs_limit := NULL;
    NEW.whatsapp_instances_limit := NULL;
    NEW.flow_automations_limit := NULL;
    NEW.triggers_limit := NULL;
    NEW.radar_monitors_limit := NULL;
    NEW.campaign_schedules_limit := NULL;
    NEW.whatsapp_templates_limit := NULL;
    NEW.official_automations_limit := NULL;
    -- NOVO 566
    NEW.api_tokens_limit := NULL;
    NEW.api_webhook_endpoints_limit := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

-- 5) Trigger de limite de tokens ATIVOS (revogados e expirados não ocupam
--    vaga). BEFORE INSERT: a criação passa por create_api_token, mas o
--    trigger é a garantia real -- vale pra qualquer caminho de escrita.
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
  FOR EACH ROW EXECUTE FUNCTION public.enforce_api_tokens_limit();

NOTIFY pgrst, 'reload schema';
