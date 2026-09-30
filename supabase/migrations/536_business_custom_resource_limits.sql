-- 536_business_custom_resource_limits.sql
--
-- Pedido do usuário (2026-09-30): plano Business vira "sob medida" -- cada
-- cliente negocia um pacote diferente, então os 8 recursos hoje fixos em
-- plan_resource_limit() (email_configs, whatsapp_instances, flow_automations,
-- triggers, radar_monitors, campaign_schedules, whatsapp_templates,
-- official_automations) passam a ser configuráveis POR ORGANIZAÇÃO. Réplica
-- do padrão já usado em organizations.leads_limit/leads_storage_cap/
-- whatsapp_campaign_limit -- coluna nullable, NULL = usa o padrão do plano,
-- valor real = customizado pra essa org. Ver spec completa em
-- docs/superpowers/specs/2026-09-30-business-plano-sob-medida-design.md.
--
-- Todas as definições de trigger abaixo foram coladas da versão VIVA do
-- banco via pg_get_functiondef em 2026-09-30, não de nenhuma migration
-- antiga -- histórico de 3+ incidentes reais de "lógica perdida" nessa
-- família de função já documentado no CLAUDE.md.

-- 1. Colunas novas em organizations (nullable, sem default = NULL = "usa o
--    padrão do plano").
ALTER TABLE public.organizations
  ADD COLUMN email_configs_limit integer,
  ADD COLUMN whatsapp_instances_limit integer,
  ADD COLUMN flow_automations_limit integer,
  ADD COLUMN triggers_limit integer,
  ADD COLUMN radar_monitors_limit integer,
  ADD COLUMN campaign_schedules_limit integer,
  ADD COLUMN whatsapp_templates_limit integer,
  ADD COLUMN official_automations_limit integer;

COMMENT ON COLUMN public.organizations.email_configs_limit IS 'Override por org do limite de email_configs (NULL = usa plan_resource_limit do plano). Migration 536, plano Business sob medida.';
COMMENT ON COLUMN public.organizations.whatsapp_instances_limit IS 'Override por org do limite de whatsapp_instances (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.flow_automations_limit IS 'Override por org do limite de flow_automations (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.triggers_limit IS 'Override por org do limite de triggers (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.radar_monitors_limit IS 'Override por org do limite de radar_monitors (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.campaign_schedules_limit IS 'Override por org do limite de campaign_schedules (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.whatsapp_templates_limit IS 'Override por org do limite de whatsapp_templates (NULL = usa plan_resource_limit do plano). Migration 536.';
COMMENT ON COLUMN public.organizations.official_automations_limit IS 'Override por org do limite de official_automations, compartilhado entre triggers clássicos e Fluxos PLUS (NULL = usa plan_resource_limit do plano). Migration 536.';

-- 2. Função de resolução, usada pelas Edge Functions via RPC (os 9 triggers
--    abaixo fazem o COALESCE inline no próprio SELECT que já travam a
--    linha, sem chamar esta função, pra não pagar uma query extra).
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
    ELSE NULL
  END
  INTO v_plan, v_override
  FROM public.organizations WHERE id = p_org_id;

  RETURN COALESCE(v_override, public.plan_resource_limit(v_plan, p_resource));
END;
$function$;

COMMENT ON FUNCTION public.get_org_resource_limit(uuid, text) IS
  'Resolve o limite EFETIVO de um recurso pra uma org: override customizado (colunas *_limit de organizations, migration 536) se definido, senão o padrão do plano via plan_resource_limit(). Usada pelas Edge Functions via RPC -- os triggers de enforcement fazem o mesmo COALESCE inline, sem chamar esta função.';

-- Bloqueio explícito de grants (mesma disciplina documentada no CLAUDE.md:
-- REVOKE precisa nomear PUBLIC + anon + authenticated, nunca confiar em
-- default). Só service_role chama isso (dentro de Edge Functions).
REVOKE ALL ON FUNCTION public.get_org_resource_limit(uuid, text) FROM PUBLIC, anon, authenticated;

-- 3. Reescrita dos 9 triggers de enforcement -- cada um ganha 1 coluna a
--    mais no SELECT que já travava a linha (FOR UPDATE), e troca
--    `plan_resource_limit(v_plan, 'recurso')` por
--    `COALESCE(v_override, plan_resource_limit(v_plan, 'recurso'))`.

CREATE OR REPLACE FUNCTION public.enforce_campaign_schedules_limit()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_plan     text;
  v_override int;
  v_limit    int;
  v_count    int;
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;

  -- Migration 536: corrige a leitura de plano pra vir de organizations
  -- (mesma fonte que os outros 8 triggers de limite) -- antes lia de
  -- subscriptions, inconsistência pré-existente achada ao adicionar
  -- suporte a limite customizado por org. FOR UPDATE já travava a linha
  -- antes (só serialização); agora também lê plan + override na mesma
  -- linha, sem query extra.
  SELECT plan, campaign_schedules_limit INTO v_plan, v_override
    FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;

  v_limit := COALESCE(v_override, public.plan_resource_limit(COALESCE(v_plan,'basico'), 'campaign_schedules'));

  SELECT count(*) INTO v_count
    FROM public.campaign_schedules
   WHERE org_id = NEW.org_id AND enabled = true AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % recorrências atingido para o plano.', v_limit
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:campaign_schedules';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.enforce_email_config_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plan       text;
  v_override   integer;
  v_limit      integer;
  v_count      integer;
begin
  select plan, email_configs_limit into v_plan, v_override
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'email_configs'));

  select count(*) into v_count
  from public.email_configs
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % conta(s) de email atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:email_configs';
  end if;

  return NEW;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_flow_automations_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plan     text;
  v_override integer;
  v_count    integer;
  v_limit    integer;
BEGIN
  SELECT o.plan, o.flow_automations_limit INTO v_plan, v_override
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'Organização % sem plano definido', NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  v_limit := COALESCE(v_override, plan_resource_limit(v_plan, 'flow_automations'));

  SELECT COUNT(*) INTO v_count
  FROM public.flow_automations
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % Fluxo(s) PLUS atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:flow_automations';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_official_automations_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plan          text;
  v_override      integer;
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

  select plan, official_automations_limit into v_plan, v_override
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'official_automations'));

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

CREATE OR REPLACE FUNCTION public.enforce_official_flow_automations_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plan          text;
  v_override      integer;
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

  if not v_uses_meta or v_old_uses_meta then
    return NEW;
  end if;

  select plan, official_automations_limit into v_plan, v_override
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'official_automations'));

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

CREATE OR REPLACE FUNCTION public.enforce_radar_monitor_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plan     text;
  v_override integer;
  v_limit    integer;
  v_count    integer;
BEGIN
  IF NEW.active IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT plan, radar_monitors_limit INTO v_plan, v_override
  FROM public.organizations
  WHERE id = NEW.org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'Organização não encontrada (org_id=%)', NEW.org_id
      USING errcode = 'foreign_key_violation';
  END IF;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'radar_monitors'));

  SELECT count(*) INTO v_count
  FROM public.radar_monitors
  WHERE org_id = NEW.org_id
    AND active = true
    AND id <> NEW.id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % monitor(es) ativo(s) do Radar atingido para o plano %. Pause um existente ou faça upgrade.',
      v_limit, v_plan
      USING errcode = 'check_violation',
            hint = 'plan_limit_exceeded:radar_monitors';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_triggers_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plan     text;
  v_override integer;
  v_count    integer;
  v_limit    integer;
BEGIN
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;

  IF NEW.is_seed_default THEN
    RETURN NEW;
  END IF;

  SELECT o.plan, o.triggers_limit INTO v_plan, v_override
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := COALESCE(v_override, plan_resource_limit(v_plan, 'triggers'));

  SELECT COUNT(*) INTO v_count
  FROM public.triggers
  WHERE org_id = NEW.org_id
    AND is_system = false
    AND is_seed_default = false;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % gatilho(s) atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:triggers';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_whatsapp_instance_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plan       text;
  v_override   integer;
  v_limit      integer;
  v_count      integer;
begin
  select plan, whatsapp_instances_limit into v_plan, v_override
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'whatsapp_instances'));

  select count(*) into v_count
  from public.whatsapp_instances
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % instancia(s) WhatsApp atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_instances';
  end if;

  return NEW;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_whatsapp_templates_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plan     text;
  v_override integer;
  v_limit    integer;
  v_count    integer;
begin
  select plan, whatsapp_templates_limit into v_plan, v_override
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'whatsapp_templates'));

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

-- 4. Extende o trigger que já reseta leads_storage_cap/whatsapp_campaign_limit
--    na troca de plano (_sync_leads_storage_cap, BEFORE INSERT OR UPDATE OF
--    plan em organizations) pra também zerar os 8 overrides novos -- override
--    só faz sentido enquanto a org está no plano em que foi definido.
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
  END IF;
  RETURN NEW;
END;
$function$;
