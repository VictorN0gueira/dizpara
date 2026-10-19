-- Migration 613: conexões MCP da DizPara — coluna discriminadora em api_tokens, limite por plano,
-- liga/desliga global e por org, RPCs de gestão. Ver docs/superpowers/specs/2026-10-18-mcp-server-design.md.

SET lock_timeout = '3s';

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

-- ── 5) validate_api_token aceita kind='mcp' + limite por downgrade isolado por kind ─────────────────────────────────────────────
-- Corpo VIVO de 579_api_leads_export_permission.sql:28-114 (CLAUDE.md: CREATE OR REPLACE perde
-- lógica sem colar o corpo inteiro) + 4 edições pontuais: (1) formato aceita o prefixo dzp_mcp_
-- (8 chars) além de dzp_live_ (9 chars); (2) SELECT inclui t.kind; (3) limite por downgrade usa
-- 'mcp_connections'+kind='mcp' quando a linha é kind='mcp' (senão 'api_tokens'+kind='api', como
-- já era); (4) o retorno de sucesso inclui 'kind'. Resto idêntico, inclusive comentários.
-- Mesma assinatura (text -> jsonb): CREATE OR REPLACE substitui a função existente, não cria
-- sobrecarga nova (armadilha do CLAUDE.md sobre GRANT aberto em sobrecarga só vale quando a
-- ASSINATURA muda -- aqui não muda).
CREATE OR REPLACE FUNCTION public.validate_api_token(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_hash   text;
  v_row    record;
  v_scopes text[];
  v_limit  integer;
  v_older  integer;
BEGIN
  -- Formato barato primeiro: evita hashear lixo gigante.
  IF p_token IS NULL OR length(p_token) < 20 OR length(p_token) > 200
     OR (left(p_token, 9) <> 'dzp_live_' AND left(p_token, 8) <> 'dzp_mcp_') THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  SELECT t.id, t.org_id, t.created_by, t.kind, t.scopes, t.last_used_at, t.created_at,
         o.plan, pr.role, pr.permissions, pr.org_id AS profile_org_id
    INTO v_row
    FROM public.api_tokens t
    JOIN public.organizations o ON o.id = t.org_id
    JOIN public.profiles pr ON pr.id = t.created_by
   WHERE t.token_hash = v_hash
     AND t.revoked_at IS NULL
     AND (t.expires_at IS NULL OR t.expires_at > now());

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- O dono mudou de organização (transferência de membro): o token não vale
  -- mais pra org antiga.
  IF v_row.profile_org_id IS DISTINCT FROM v_row.org_id THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- O dono perdeu a permissão de gerenciar tokens: o token para junto.
  IF NOT public.api_profile_has_permission(v_row.role, v_row.permissions, 'can_manage_api_tokens') THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- Downgrade de plano: os triggers só barram INSERT, então uma org que voltou a
  -- um plano menor ficaria com todos os tokens antigos valendo. Só os N tokens
  -- ativos MAIS ANTIGOS valem (N = limite do plano); o resto volta sozinho num
  -- upgrade. A mesma contagem do trigger enforce_api_tokens_limit (566).
  -- NOVO (613): conexões MCP (kind='mcp') têm o próprio limite/contagem
  -- ('mcp_connections'), isolado do limite de tokens de API ('api_tokens') --
  -- mesmo raciocínio do trigger de INSERT (enforce_mcp_connections_limit acima).
  v_limit := coalesce(public.get_org_resource_limit(v_row.org_id,
    CASE v_row.kind WHEN 'mcp' THEN 'mcp_connections' ELSE 'api_tokens' END), 2147483647);
  SELECT count(*) INTO v_older
    FROM public.api_tokens t2
   WHERE t2.org_id = v_row.org_id
     AND t2.kind = v_row.kind
     AND t2.revoked_at IS NULL
     AND (t2.expires_at IS NULL OR t2.expires_at > now())
     AND (t2.created_at, t2.id) < (v_row.created_at, v_row.id);
  IF v_older >= v_limit THEN
    -- NOVO (613): inclui 'kind' aqui também -- o gateway REST (auth.ts/authenticateToken) só
    -- revela o 402 plan_limit_reached distinto quando kind='api'; sem isso, a condição
    -- result.kind === 'api' do lado TS é SEMPRE falsa pra este branch (pra 'api' e 'mcp'),
    -- regredindo o 402 legítimo de um token de API de verdade pra um 401 genérico.
    RETURN jsonb_build_object('valid', false, 'reason', 'plan_token_limit', 'limit', v_limit, 'kind', v_row.kind);
  END IF;

  -- Escopo efetivo = escopos do token ∩ o que o dono pode HOJE.
  SELECT coalesce(array_agg(s ORDER BY s), ARRAY[]::text[]) INTO v_scopes
    FROM unnest(v_row.scopes) AS s
   WHERE public.api_profile_can_scope(v_row.role, v_row.permissions, s);

  IF cardinality(v_scopes) = 0 THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  -- last_used_at com throttle de 5 min: evita hot-row/bloat sob alto volume.
  IF v_row.last_used_at IS NULL OR v_row.last_used_at < now() - interval '5 minutes' THEN
    UPDATE public.api_tokens SET last_used_at = now() WHERE id = v_row.id;
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'token_id', v_row.id,
    'org_id', v_row.org_id,
    'user_id', v_row.created_by,
    -- NOVO (613): tipo da credencial ('api' ou 'mcp'). O gateway REST
    -- (auth.ts/authenticateToken) rejeita qualquer coisa que não seja 'api',
    -- com a MESMA mensagem/caminho de token inválido -- nunca revela que o
    -- token existe mas é do tipo errado.
    'kind', v_row.kind,
    'scopes', to_jsonb(v_scopes),
    'plan', v_row.plan,
    -- NOVO (579): permissão de exportar leads do dono, HOJE (mesma regra da tela).
    'can_export_leads', public.api_profile_has_permission(v_row.role, v_row.permissions, 'can_export_leads')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_token(text) TO service_role;

-- ── 3) interruptor global (mcp_config) + liga/desliga por organização ─────────────────────────────────────────────────────────
-- Mesmo padrão de site_enrich_config/site_enrich_enabled_for (607:23-63), trocando site_enrich por mcp.
CREATE TABLE IF NOT EXISTS public.mcp_config (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled       boolean NOT NULL DEFAULT false,
  effective_at  timestamptz,
  early_org_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.mcp_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.mcp_config_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enabled         boolean NOT NULL,
  effective_at    timestamptz,
  early_org_count integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- NOVO (achado "Minor" da revisão final, item 9): quem fez a mudança. Nullable, sem FK -- é só
-- um rastro de auditoria (mesmo espírito de org_activity_log: estado, não dado pessoal sensível),
-- nunca bloqueia a escrita se por algum motivo vier NULL (ex.: chamada futura via service_role
-- sem auth.uid()).
ALTER TABLE public.mcp_config_events
  ADD COLUMN IF NOT EXISTS actor_id uuid;
COMMENT ON COLUMN public.mcp_config_events.actor_id IS
  'auth.uid() de quem chamou mcp_set_config no momento da mudança. Sem FK -- só rastro de auditoria.';

ALTER TABLE public.mcp_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_config_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_config FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.mcp_config_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.mcp_config TO service_role;
GRANT SELECT ON public.mcp_config_events TO service_role;

COMMENT ON TABLE public.mcp_config IS
  'Interruptor único do servidor MCP: enabled + vigência (effective_at) + organizações antecipadas. Só muda por mcp_set_config.';
COMMENT ON TABLE public.mcp_config_events IS 'Trilha append-only das mudanças do interruptor (estado, sem dado pessoal).';

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS mcp_disabled_at timestamptz;
COMMENT ON COLUMN public.organizations.mcp_disabled_at IS
  'Desligado explicitamente pelo owner/admin da org via set_mcp_enabled(false). NULL = habilitado (se o global e o plano permitirem).';

CREATE OR REPLACE FUNCTION public.mcp_enabled_for(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_global_ok boolean;
  v_plan      text;
  v_disabled  timestamptz;
BEGIN
  SELECT c.enabled AND p_org_id IS NOT NULL
         AND (p_org_id = ANY (c.early_org_ids) OR (c.effective_at IS NOT NULL AND now() >= c.effective_at))
    INTO v_global_ok
    FROM public.mcp_config c WHERE c.id;

  IF NOT COALESCE(v_global_ok, false) THEN
    RETURN false;
  END IF;

  SELECT plan, mcp_disabled_at INTO v_plan, v_disabled
    FROM public.organizations WHERE id = p_org_id;

  RETURN v_plan IS NOT NULL
     AND v_disabled IS NULL
     AND public.get_org_resource_limit(p_org_id, 'mcp_connections') > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_enabled_for(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_enabled_for(uuid) TO service_role;

-- ACHADO (revisão final, item 2): o COALESCE(p_effective_at, effective_at) original deixava uma
-- vigência antiga "grudada" depois de um desligar + religar com p_effective_at omitido/NULL --
-- religar com NULL devia LIMPAR a vigência, não preservar a antiga. Reescrito pra espelhar
-- site_enrich_set_config (607:73-104) exatamente: ligar SEMPRE sobrescreve effective_at com o
-- que foi passado (mesmo NULL); desligar só desliga (nunca toca effective_at/early_org_ids).
CREATE OR REPLACE FUNCTION public.mcp_set_config(
  p_enabled boolean,
  p_effective_at timestamptz DEFAULT NULL,
  p_early_org_ids uuid[] DEFAULT NULL,
  p_open_now boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma podem alterar o interruptor do MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'p_enabled não pode ser nulo';
  END IF;

  IF p_enabled THEN
    IF p_effective_at IS NOT NULL AND p_effective_at < now() AND NOT COALESCE(p_open_now, false) THEN
      RAISE EXCEPTION 'effective_at no passado exige p_open_now => true (confirma abrir imediatamente)';
    END IF;

    -- Ligar: effective_at é SEMPRE sobrescrito (inclusive com NULL) -- sem isso, religar sem
    -- informar vigência deixaria a vigência ANTIGA valendo, possivelmente já no passado, abrindo
    -- pra organizações que não deveriam estar habilitadas ainda (ver G7-G9 do teste SQL).
    UPDATE public.mcp_config SET
      enabled = true,
      effective_at = p_effective_at,
      early_org_ids = COALESCE(p_early_org_ids, early_org_ids),
      updated_at = now()
    WHERE id = true;
  ELSE
    -- Desligar SÓ desliga: vigência e organizações antecipadas continuam gravadas (religar sem
    -- informá-las de novo não as perde).
    UPDATE public.mcp_config SET
      enabled = false,
      updated_at = now()
    WHERE id = true;
  END IF;

  INSERT INTO public.mcp_config_events (enabled, effective_at, early_org_count, actor_id)
  SELECT enabled, effective_at, cardinality(early_org_ids), auth.uid() FROM public.mcp_config WHERE id = true;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_set_config(boolean, timestamptz, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_set_config(boolean, timestamptz, uuid[], boolean) TO authenticated, service_role;

-- ── 4) RPCs de usuário: status, liga/desliga, criar e listar conexões MCP ────────────────────────────────────────────────────
-- Espelha create_api_token/list_api_tokens (567_api_token_rpcs.sql:52-269) na mesma ordem de validação. 3 diferenças em
-- create_mcp_connection: checa mcp_enabled_for(v_org) logo após a permissão; chama assert_org_payment_ok() como 2ª
-- instrução do corpo (assert_org_payment_ok só enforce quando current_setting('role',true)='authenticated' --
-- 593:38-55 -- chamada de servidor/service_role não é afetada); usa prefixo 'dzp_mcp_', kind='mcp',
-- token_prefix := left(v_token, 16) e action='mcp_connection_created'. revoke_api_token e
-- list_grantable_api_scopes são reaproveitadas sem alteração (não filtram/dependem de kind).
-- ACHADO (revisão final, item 8): 'enabled' é o resultado COMBINADO (global + plano + toggle da
-- org, via mcp_enabled_for) -- a tela não conseguia distinguir "a própria org desligou" de "o
-- global/plano está bloqueando". 'org_enabled' isola só o toggle da org (mcp_disabled_at).
CREATE OR REPLACE FUNCTION public.get_mcp_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_org      uuid;
  v_plan     text;
  v_used     integer;
  v_disabled timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, o.plan, o.mcp_disabled_at INTO v_org, v_plan, v_disabled
    FROM public.profiles pr JOIN public.organizations o ON o.id = pr.org_id
   WHERE pr.id = v_uid;

  SELECT count(*) INTO v_used
    FROM public.api_tokens
   WHERE org_id = v_org AND kind = 'mcp' AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());

  RETURN jsonb_build_object(
    'enabled', public.mcp_enabled_for(v_org),
    'org_enabled', (v_disabled IS NULL),
    'limit', public.get_org_resource_limit(v_org, 'mcp_connections'),
    'used', v_used,
    'plan', v_plan
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_mcp_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mcp_status() TO authenticated, service_role;

-- ACHADO (revisão final, item 6): falta portão de pagamento no LIGAR (create_mcp_connection já
-- tem, set_mcp_enabled(true) não tinha), falta checagem explícita de p_enabled NULL, e faltava
-- trilha em org_activity_log (log_org_event, mesmo padrão de create_mcp_connection acima).
-- Desligar NUNCA é bloqueado pelo pagamento -- reduz superfície, mesmo padrão de toda ação de
-- "desligar/pausar/revogar" já estabelecido no projeto (CLAUDE.md: nunca bloquear o que reduz
-- exposição).
CREATE OR REPLACE FUNCTION public.set_mcp_enabled(p_enabled boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'p_enabled não pode ser nulo';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar a conexão MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_enabled THEN
    PERFORM public.assert_org_payment_ok();
  END IF;

  UPDATE public.organizations
     SET mcp_disabled_at = CASE WHEN p_enabled THEN NULL ELSE now() END
   WHERE id = v_org;

  PERFORM public.log_org_event(
    v_org, v_uid, 'mcp_enabled_changed', NULL, jsonb_build_object('enabled', p_enabled)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_mcp_enabled(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_mcp_enabled(boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_mcp_connection(
  p_name text,
  p_scopes text[],
  p_expires_in_days integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_org      uuid;
  v_role     text;
  v_perms    jsonb;
  v_name     text;
  v_scopes   text[];
  v_scope    text;
  v_expires  timestamptz;
  v_token    text;
  v_prefix   text;
  v_hash     text;
  v_id       uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.assert_org_payment_ok();

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar conexões MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT public.mcp_enabled_for(v_org) THEN
    RAISE EXCEPTION 'Conexões MCP não estão disponíveis para esta organização no momento.';
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Nome da conexão deve ter entre 1 e 100 caracteres';
  END IF;

  SELECT array_agg(DISTINCT s ORDER BY s) INTO v_scopes
    FROM unnest(coalesce(p_scopes, ARRAY[]::text[])) AS s;
  IF v_scopes IS NULL OR cardinality(v_scopes) = 0 THEN
    RAISE EXCEPTION 'Selecione ao menos um escopo';
  END IF;

  FOREACH v_scope IN ARRAY v_scopes LOOP
    IF NOT (v_scope = ANY (public.api_token_allowed_scopes())) THEN
      RAISE EXCEPTION 'Escopo inválido: %', v_scope;
    END IF;
    IF NOT public.api_profile_can_scope(v_role, v_perms, v_scope) THEN
      RAISE EXCEPTION 'Você não tem permissão para conceder o escopo %', v_scope
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  IF p_expires_in_days IS NOT NULL THEN
    IF p_expires_in_days < 1 OR p_expires_in_days > 3650 THEN
      RAISE EXCEPTION 'Expiração deve ser entre 1 e 3650 dias (ou sem expiração)';
    END IF;
    v_expires := now() + make_interval(days => p_expires_in_days);
  END IF;

  v_token  := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_prefix := left(v_token, 16);
  v_hash   := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, expires_at, kind)
  VALUES (v_org, v_uid, v_name, v_prefix, v_hash, v_scopes, v_expires, 'mcp')
  RETURNING id INTO v_id;

  PERFORM public.log_org_event(
    v_org, v_uid, 'mcp_connection_created', v_name,
    jsonb_build_object('connection_id', v_id, 'token_prefix', v_prefix, 'scopes', v_scopes, 'expires_at', v_expires)
  );

  RETURN jsonb_build_object(
    'id', v_id,
    'token', v_token,
    'token_prefix', v_prefix,
    'name', v_name,
    'scopes', to_jsonb(v_scopes),
    'expires_at', v_expires,
    'organization_id', v_org
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_mcp_connection(text, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_mcp_connection(text, text[], integer) TO authenticated, service_role;

-- ACHADO (revisão final, item 5): mirror de list_api_tokens (581:361-417) -- (1) precondição
-- can_manage_api_tokens no CHAMADOR antes de listar (list_api_tokens já exige isso; aqui só
-- filtrava linha por linha, sem barrar quem não gerencia nada); (2) status 'suspended' pelos
-- MESMOS motivos (dono saiu da org / perdeu can_manage_api_tokens / ficou sem escopo efetivo /
-- downgrade de plano -- t2.kind = t.kind isola a contagem de 'mcp_connections' igual ao
-- raciocínio já aplicado em validate_api_token/enforce_mcp_connections_limit acima).
CREATE OR REPLACE FUNCTION public.list_mcp_connections(p_include_revoked boolean DEFAULT false)
RETURNS TABLE(
  id uuid, name text, token_prefix text, scopes text[], status text,
  created_at timestamptz, expires_at timestamptz, last_used_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
  v_limit integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar conexões MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_limit := coalesce(public.get_org_resource_limit(v_org, 'mcp_connections'), 2147483647);

  RETURN QUERY
  SELECT t.id, t.name, t.token_prefix, t.scopes,
         CASE
           WHEN t.revoked_at IS NOT NULL THEN 'revoked'
           WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired'
           WHEN p.id IS NULL OR p.org_id IS DISTINCT FROM t.org_id
                OR NOT public.api_profile_has_permission(p.role, p.permissions, 'can_manage_api_tokens')
                OR NOT EXISTS (SELECT 1 FROM unnest(t.scopes) AS s WHERE public.api_profile_can_scope(p.role, p.permissions, s))
                OR (SELECT count(*) FROM public.api_tokens t2
                     WHERE t2.org_id = t.org_id AND t2.kind = t.kind AND t2.revoked_at IS NULL
                       AND (t2.expires_at IS NULL OR t2.expires_at > now())
                       AND (t2.created_at, t2.id) < (t.created_at, t.id)) >= v_limit THEN 'suspended'
           ELSE 'active'
         END,
         t.created_at, t.expires_at, t.last_used_at
    FROM public.api_tokens t
    LEFT JOIN public.profiles p ON p.id = t.created_by
   WHERE t.org_id = v_org AND t.kind = 'mcp'
     AND (p_include_revoked OR t.revoked_at IS NULL)
     AND (v_role IN ('owner','admin') OR t.created_by = v_uid)
   ORDER BY t.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_mcp_connections(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_mcp_connections(boolean) TO authenticated, service_role;

-- ── 6) list_api_tokens: filtra por kind='api' -- conexões MCP não aparecem entre os tokens REST ─────────────────────────────────
-- ACHADO (revisão final, item 1): corpo VIVO de 581_realtime_delete_score_ledger_status_reasons.sql:361-417 (CLAUDE.md:
-- CREATE OR REPLACE perde lógica sem colar o corpo inteiro) + 2 edições pontuais: (1) AND t.kind = 'api' no WHERE da query
-- principal (sem isso, depois desta migration uma conexão MCP apareceria na tela "Tokens de API"); (2) AND t2.kind = t.kind
-- na subquery que conta "tokens mais antigos" pro status suspended (sem isso, uma conexão MCP mais antiga contaria contra o
-- limite de api_tokens de um token de API mais novo, e vice-versa -- mesmo raciocínio de isolamento por kind já aplicado em
-- validate_api_token/enforce_*_limit acima). Mesma assinatura (boolean -> TABLE): CREATE OR REPLACE substitui a função
-- existente, não cria sobrecarga nova.
CREATE OR REPLACE FUNCTION public.list_api_tokens(p_include_revoked boolean DEFAULT false)
 RETURNS TABLE(id uuid, name text, token_prefix text, scopes text[], expires_at timestamp with time zone, last_used_at timestamp with time zone, created_at timestamp with time zone, created_by uuid, created_by_name text, revoked_at timestamp with time zone, revoked_by uuid, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
  v_limit integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar tokens de API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_limit := coalesce(public.get_org_resource_limit(v_org, 'api_tokens'), 2147483647);

  RETURN QUERY
  SELECT t.id, t.name, t.token_prefix, t.scopes, t.expires_at, t.last_used_at,
         t.created_at, t.created_by, p.name, t.revoked_at, t.revoked_by,
         CASE
           WHEN t.revoked_at IS NOT NULL THEN 'revoked'
           WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired'
           -- Os mesmos motivos pelos quais validate_api_token recusa um token que ainda
           -- não foi revogado nem expirou (a tela dizia "Ativo" e a API devolvia 401/402):
           -- dono saiu da org, perdeu a permissão de gerenciar tokens, ficou sem nenhum
           -- escopo efetivo, ou o plano atual permite menos tokens (só os mais antigos valem).
           WHEN p.id IS NULL OR p.org_id IS DISTINCT FROM t.org_id
                OR NOT public.api_profile_has_permission(p.role, p.permissions, 'can_manage_api_tokens')
                OR NOT EXISTS (SELECT 1 FROM unnest(t.scopes) AS s WHERE public.api_profile_can_scope(p.role, p.permissions, s))
                OR (SELECT count(*) FROM public.api_tokens t2
                     WHERE t2.org_id = t.org_id AND t2.kind = t.kind AND t2.revoked_at IS NULL
                       AND (t2.expires_at IS NULL OR t2.expires_at > now())
                       AND (t2.created_at, t2.id) < (t.created_at, t.id)) >= v_limit THEN 'suspended'
           ELSE 'active'
         END
    FROM public.api_tokens t
    LEFT JOIN public.profiles p ON p.id = t.created_by
   WHERE t.org_id = v_org
     AND t.kind = 'api'
     AND (v_role IN ('owner', 'admin') OR t.created_by = v_uid)
     AND (p_include_revoked OR t.revoked_at IS NULL)
   ORDER BY t.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_api_tokens(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_api_tokens(boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
