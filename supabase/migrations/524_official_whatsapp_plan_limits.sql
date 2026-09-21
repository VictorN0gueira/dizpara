-- 524_official_whatsapp_plan_limits.sql
--
-- Fase 2 do WhatsApp Oficial, Bloco 1: limites por plano que não existiam --
-- templates, sub-limite de conexões oficiais, e automações/flows usando
-- conexão oficial. Também libera o canal oficial pro plano Starter
-- (inicial) e sobe o total de conexões WhatsApp dele de 1 para 2 (pra não
-- forçar escolher entre Evolution OU Meta com uma única vaga).
--
-- Decisão de produto confirmada em 2026-09-21 (ver
-- ~/.claude/plans/eventual-toasting-diffie.md, Fase 2 / Bloco 1):
--   templates:            inicial=10, pro=30, business=100
--   conexões oficiais:    inicial=1,  pro=2,  business=3   (sub-limite de whatsapp_instances)
--   automações oficiais:  inicial=2,  pro=5,  business=15  (aplicado igual a triggers e flow_automations,
--                                                            cada um com seu próprio contador)
--
-- CASE colado INTEIRO da versão viva confirmada em 2026-09-21 (452:9-66) --
-- CLAUDE.md documenta 2 incidentes reais de recurso apagado por reescrever
-- sem colar o CASE inteiro (migrations 230, 417). A ÚNICA mudança nos 6
-- recursos existentes é whatsapp_instances/inicial: 1 -> 2.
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
        WHEN 'inicial'  THEN 2  -- era 1; sobe pra caber 1 Evolution + 1 Meta
        WHEN 'pro'      THEN 3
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
    WHEN p_resource = 'whatsapp_official_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 2
        WHEN 'business' THEN 3
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    ELSE 0
  END;
$function$;

GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- ── Trigger 1: limite de templates do WhatsApp oficial ──────────────────────
-- Mesmo padrão de enforce_whatsapp_instance_limit (493:81-119): SECURITY
-- DEFINER, FOR UPDATE na linha da org (nunca FOR SHARE -- não serializa,
-- ver CLAUDE.md), HINT com o prefixo que o frontend/Edge Functions
-- reconhecem (plan_limit_exceeded:<recurso>).
CREATE OR REPLACE FUNCTION public.enforce_whatsapp_templates_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan  text;
  v_limit integer;
  v_count integer;
begin
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_templates');

  select count(*) into v_count
  from public.whatsapp_templates
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % template(s) de WhatsApp atingido para o plano %. Exclua um existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_templates';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_whatsapp_templates_limit ON public.whatsapp_templates;
CREATE TRIGGER trg_enforce_whatsapp_templates_limit
  BEFORE INSERT ON public.whatsapp_templates
  FOR EACH ROW EXECUTE FUNCTION public.enforce_whatsapp_templates_limit();

-- ── Trigger 2: sub-limite de conexões oficiais dentro do total ─────────────
-- Só age quando a instância nova é meta_official -- o trigger existente
-- (trg_enforce_whatsapp_instance_limit) continua checando o TOTAL
-- independente de provider; este aqui é um segundo teto, mais apertado,
-- só pra instâncias oficiais.
CREATE OR REPLACE FUNCTION public.enforce_official_instance_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan  text;
  v_limit integer;
  v_count integer;
begin
  if NEW.provider <> 'meta_official' then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_official_instances');

  select count(*) into v_count
  from public.whatsapp_instances
  where org_id = NEW.org_id
    and provider = 'meta_official';

  if v_count >= v_limit then
    raise exception 'Limite de % conexao(oes) do WhatsApp API Meta atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_official_instances';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_instance_limit ON public.whatsapp_instances;
CREATE TRIGGER trg_enforce_official_instance_limit
  BEFORE INSERT ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_instance_limit();

-- ── Trigger 3a: automações clássicas (triggers) usando conexão oficial ─────
-- Formato real do JSON confirmado em trigger-processor/index.ts:399,697,747-786:
-- ação legada em NEW.action_type/NEW.action_payload, ações modernas (múltiplas)
-- em NEW.actions (array de {action_type, action_payload}). Os dois formatos
-- coexistem hoje -- checar os dois.
--
-- ARMADILHA: NUNCA fazer (payload->>'instance_id')::uuid -- esse campo pode
-- ser string vazia '' numa automação em rascunho (nodeValidation.ts:20 testa
-- exatamente isso), e o cast pra uuid lança "invalid input syntax for type
-- uuid", quebrando QUALQUER insert/update de automação com esse campo vazio,
-- inclusive as que não usam WhatsApp. Comparar como TEXTO
-- (wi.id::text = ...->>'instance_id') em vez de castar o lado do JSON.
--
-- ARMADILHA 2 (achado em revisão de qualidade antes de aplicar em produção):
-- recalcular v_uses_meta em QUALQUER UPDATE (mesmo um que só mude enabled/name)
-- e recontar do zero causa self-lockout -- uma org que já excedeu o limite
-- (por downgrade, por exemplo) não conseguiria nem desabilitar a automação
-- excedente, porque o próprio UPDATE de enabled=false disparava o mesmo
-- bloqueio. Fix: só validar quando a linha está ENTRANDO em uso de instância
-- oficial agora (OLD não usava Meta, NEW usa) -- calcular v_old_uses_meta com
-- a MESMA subquery usando OLD, e pular a validação quando OLD já usava Meta.
CREATE OR REPLACE FUNCTION public.enforce_official_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan          text;
  v_limit         integer;
  v_count         integer;
  v_uses_meta     boolean;
  v_old_uses_meta boolean := false;
begin
  select exists (
    select 1
    from public.whatsapp_instances wi
    where wi.org_id = NEW.org_id
      and wi.provider = 'meta_official'
      and (
        (NEW.action_type = 'send_whatsapp' and NEW.action_payload->>'instance_id' = wi.id::text)
        or exists (
          select 1
          from jsonb_array_elements(coalesce(NEW.actions, '[]'::jsonb)) elem
          where elem->>'action_type' = 'send_whatsapp'
            and elem->'action_payload'->>'instance_id' = wi.id::text
        )
      )
  ) into v_uses_meta;

  if TG_OP = 'UPDATE' then
    select exists (
      select 1
      from public.whatsapp_instances wi
      where wi.org_id = OLD.org_id
        and wi.provider = 'meta_official'
        and (
          (OLD.action_type = 'send_whatsapp' and OLD.action_payload->>'instance_id' = wi.id::text)
          or exists (
            select 1
            from jsonb_array_elements(coalesce(OLD.actions, '[]'::jsonb)) elem
            where elem->>'action_type' = 'send_whatsapp'
              and elem->'action_payload'->>'instance_id' = wi.id::text
          )
        )
    ) into v_old_uses_meta;
  end if;

  -- Só valida quando a linha está ENTRANDO em uso de instância oficial agora
  -- (INSERT novo já usando Meta, ou UPDATE que trocou de outra coisa pra
  -- Meta). Editar/desabilitar uma automação que já usava Meta, ou uma que
  -- nunca usou, nunca bloqueia.
  if not v_uses_meta or v_old_uses_meta then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'official_automations');

  select count(*) into v_count
  from public.triggers t
  where t.org_id = NEW.org_id
    and t.id <> coalesce(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    and exists (
      select 1
      from public.whatsapp_instances wi
      where wi.org_id = t.org_id
        and wi.provider = 'meta_official'
        and (
          (t.action_type = 'send_whatsapp' and t.action_payload->>'instance_id' = wi.id::text)
          or exists (
            select 1
            from jsonb_array_elements(coalesce(t.actions, '[]'::jsonb)) elem
            where elem->>'action_type' = 'send_whatsapp'
              and elem->'action_payload'->>'instance_id' = wi.id::text
          )
        )
    );

  if v_count >= v_limit then
    raise exception 'Limite de % automacao(oes) usando o WhatsApp API Meta atingido para o plano %. Desative uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:official_automations';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_automations_limit ON public.triggers;
CREATE TRIGGER trg_enforce_official_automations_limit
  BEFORE INSERT OR UPDATE ON public.triggers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_automations_limit();

-- ── Trigger 3b: Fluxos PLUS (flow_automations) usando conexão oficial ──────
-- Formato real confirmado em flow-editor/FlowConfigPanel.tsx:1328-1329 e
-- nodeValidation.ts:20: cada elemento de `nodes` guarda a instância em
-- data.payload.instance_id. Mesma armadilha do cast pra uuid evitada aqui.
--
-- ARMADILHA 2 (mesma do Trigger 3a, achada em revisão de qualidade antes de
-- aplicar em produção): recalcular v_uses_meta em QUALQUER UPDATE causa
-- self-lockout -- ver comentário completo acima de
-- enforce_official_automations_limit. Mesmo fix aqui: v_old_uses_meta com a
-- MESMA subquery usando OLD.nodes, só valida quando a linha está ENTRANDO em
-- uso de instância oficial agora.
CREATE OR REPLACE FUNCTION public.enforce_official_flow_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan          text;
  v_limit         integer;
  v_count         integer;
  v_uses_meta     boolean;
  v_old_uses_meta boolean := false;
begin
  select exists (
    select 1
    from jsonb_array_elements(coalesce(NEW.nodes, '[]'::jsonb)) elem
    join public.whatsapp_instances wi
      on wi.org_id = NEW.org_id
     and wi.provider = 'meta_official'
     and wi.id::text = elem->'data'->'payload'->>'instance_id'
  ) into v_uses_meta;

  if TG_OP = 'UPDATE' then
    select exists (
      select 1
      from jsonb_array_elements(coalesce(OLD.nodes, '[]'::jsonb)) elem
      join public.whatsapp_instances wi
        on wi.org_id = OLD.org_id
       and wi.provider = 'meta_official'
       and wi.id::text = elem->'data'->'payload'->>'instance_id'
    ) into v_old_uses_meta;
  end if;

  -- Só valida quando a linha está ENTRANDO em uso de instância oficial agora
  -- (INSERT novo já usando Meta, ou UPDATE que trocou de outra coisa pra
  -- Meta). Editar/desabilitar um fluxo que já usava Meta, ou um que nunca
  -- usou, nunca bloqueia.
  if not v_uses_meta or v_old_uses_meta then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'official_automations');

  select count(*) into v_count
  from public.flow_automations f
  where f.org_id = NEW.org_id
    and f.id <> coalesce(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    and exists (
      select 1
      from jsonb_array_elements(coalesce(f.nodes, '[]'::jsonb)) elem
      join public.whatsapp_instances wi
        on wi.org_id = f.org_id
       and wi.provider = 'meta_official'
       and wi.id::text = elem->'data'->'payload'->>'instance_id'
    );

  if v_count >= v_limit then
    raise exception 'Limite de % fluxo(s) PLUS usando o WhatsApp API Meta atingido para o plano %. Desative um existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:official_automations';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_flow_automations_limit ON public.flow_automations;
CREATE TRIGGER trg_enforce_official_flow_automations_limit
  BEFORE INSERT OR UPDATE ON public.flow_automations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_flow_automations_limit();

COMMENT ON FUNCTION public.plan_resource_limit(text, text) IS
  'Limite numerico de recursos por plano. Recursos: email_configs, whatsapp_instances, '
  'flow_automations, triggers, radar_monitors, campaign_schedules, whatsapp_templates, '
  'whatsapp_official_instances (sub-limite de whatsapp_instances p/ provider=meta_official), '
  'official_automations (aplicado igual a triggers e flow_automations, cada um com seu proprio contador). '
  'SEMPRE ler pg_get_functiondef ao vivo e colar o CASE inteiro antes de reescrever -- ja perdeu recursos 2x '
  '(migrations 230, 417).';
