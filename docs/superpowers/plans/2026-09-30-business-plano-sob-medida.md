# Plano Business "sob medida" — Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar os 8 recursos hoje fixos em `plan_resource_limit()` configuráveis por organização (pra suportar o plano Business "sob medida"), com painel novo no superadmin, e limpar os últimos números fixos que ainda aparecem pra Business na Landing, Billing e e-mails.

**Architecture:** Réplica do padrão já existente em `organizations.leads_limit`/`leads_storage_cap`/`whatsapp_campaign_limit` — 8 colunas nullable novas (`NULL` = usa o padrão do plano), lidas via `COALESCE` inline nos 9 triggers de enforcement (a partir do mesmo `SELECT ... FOR UPDATE` que já travam a linha) e via uma função `get_org_resource_limit()` nova pras Edge Functions. Superadmin edita via ação nova em `admin-actions`. Ver spec completa em `docs/superpowers/specs/2026-09-30-business-plano-sob-medida-design.md`.

**Tech Stack:** Postgres (plpgsql), Deno Edge Functions, React/TypeScript (Vite).

---

## Contexto herdado (não redescobrir)

- Todos os 9 triggers de enforcement JÁ usam `FOR UPDATE` na linha de `organizations` (migrations 231/493/524) — não reintroduzir `FOR SHARE` nem lock nenhum ao reescrever.
- `enforce_campaign_schedules_limit` lê o plano de `subscriptions.plan`, não de `organizations.plan` (inconsistência pré-existente) — corrigido de carona na Task 1, já que o trigger precisa ser recolado de qualquer forma.
- `get_my_org_context()` (RPC usada por `OrgContext.tsx`) já serializa a linha INTEIRA de `organizations` via `to_jsonb(o)` — as 8 colunas novas chegam automaticamente no frontend assim que existirem no banco, **sem precisar tocar nessa RPC**.
- `Billing.tsx` já trata Business como "Fale conosco" corretamente (preço "Sob consulta", sem `priceId` de checkout, banner separado com link `wa.me`) — só sobram 4 bullets com número fixo. `Landing.tsx` idem, só sobram 2 números no banner.
- `create-checkout-session`/`SUBSCRIPTION_PRICES` (`_shared/stripe-prices.ts`) já não oferecem nenhum Price ID atual de Business (só 1 legado, retrocompat) — **nenhuma mudança necessária ali**.
- Todas as definições SQL abaixo foram coladas da versão VIVA do banco (via `pg_get_functiondef`, não de uma migration antiga) em 2026-09-30 — ver CLAUDE.md sobre o histórico de incidentes de "lógica perdida" nessa família de função.

---

### Task 1: Migration — colunas de override + `get_org_resource_limit` + 9 triggers + reset no troca-de-plano

**Files:**
- Create: `supabase/migrations/536_business_custom_resource_limits.sql`

- [ ] **Step 1: Escrever a migration completa**

```sql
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
```

- [ ] **Step 2: Dry-run via SSH (BEGIN/ROLLBACK)**

Conectar via SSH (host/senha em `Acessos/Servidor VPS.md`) e rodar dentro de uma transação de teste:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres <<'SQL'
BEGIN;
\i /root/536_business_custom_resource_limits.sql
\echo '=== colunas novas existem? ==='
select column_name from information_schema.columns where table_name='organizations' and column_name like '%_limit' order by column_name;
\echo '=== get_org_resource_limit funciona (sem override = usa plano) ==='
select get_org_resource_limit(id, 'whatsapp_instances') as deve_ser_5_pro from organizations where plan='pro' limit 1;
\echo '=== grants de get_org_resource_limit (nao deve ter nenhum true) ==='
select has_function_privilege('public', 'public.get_org_resource_limit(uuid,text)', 'EXECUTE') as pub,
       has_function_privilege('anon', 'public.get_org_resource_limit(uuid,text)', 'EXECUTE') as anon,
       has_function_privilege('authenticated', 'public.get_org_resource_limit(uuid,text)', 'EXECUTE') as auth;
\echo '=== simula override: 1 org business ganha limite customizado ==='
select id into temp table _test_org from organizations where plan='business' limit 1;
update organizations set whatsapp_instances_limit = 999 where id in (select id from _test_org);
select get_org_resource_limit(id, 'whatsapp_instances') as deve_ser_999 from _test_org;
\echo '=== simula troca de plano: override deve sumir ==='
update organizations set plan = 'pro' where id in (select id from _test_org);
select whatsapp_instances_limit from organizations where id in (select id from _test_org);
ROLLBACK;
SQL
```

Enviar o arquivo `.sql` pro servidor via SFTP antes (mesmo padrão já usado nesta sessão — `sftp.put(local, '/root/536_...')` + `docker cp` pro container).

**Verificar**: 8 colunas aparecem; `get_org_resource_limit` sem override devolve o valor de `plan_resource_limit`; as 3 roles (`public`/`anon`/`authenticated`) têm `EXECUTE=false`; com override devolve `999`; depois da troca de plano o override volta a `NULL` (query final deve mostrar uma linha só, coluna `whatsapp_instances_limit` vazia).

- [ ] **Step 3: Aplicar de verdade (requer confirmação explícita do usuário antes de rodar)**

Mesmo script sem o `ROLLBACK` (troca por `COMMIT`), sem a simulação de teste (Steps de `_test_org` só existem no dry-run). Depois de aplicar, confirmar ao vivo:

```sql
select proname from pg_proc where proname = 'get_org_resource_limit';
select tgname from pg_trigger where tgrelid = 'public.whatsapp_instances'::regclass and not tgisinternal;
```

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/536_business_custom_resource_limits.sql
git commit -m "feat(billing): limites de recurso configuraveis por org (plano Business sob medida)"
```

---

### Task 2: `DbOrganization` + `AdminAction` — tipos novos

**Files:**
- Modify: `src/shared/types/database.ts:34-74` (interface `DbOrganization`)
- Modify: `src/shared/types/database.ts:83+` (type `AdminAction`)

- [ ] **Step 1: Adicionar os 8 campos em `DbOrganization`**

Em `src/shared/types/database.ts`, logo depois do campo `official_whatsapp_blocked_reason` (linha 73), antes do `}` de fechamento (linha 74):

```typescript
  official_whatsapp_blocked: boolean
  official_whatsapp_blocked_reason: string | null
  // Limites customizados por org (migration 536) -- plano Business "sob
  // medida": NULL = usa o padrão do plan_resource_limit() do plano; um
  // número = override definido pelo superadmin pra essa org específica.
  // get_my_org_context() já devolve a linha inteira via to_jsonb(o), então
  // não precisou de RPC nova (mesmo padrão de official_whatsapp_blocked
  // acima).
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
}
```

- [ ] **Step 2: Adicionar a ação nova em `AdminAction`**

Logo depois de `| 'update_org_storage_cap'` (linha 106):

```typescript
  | 'update_org_storage_cap'
  | 'update_org_resource_limits'
  | 'recount_leads_stored'
```

- [ ] **Step 3: Verificar**

```bash
pnpm build
```
Esperado: build limpo (nenhum erro de tipo — os 2 campos são só adições, nada consome ainda).

- [ ] **Step 4: Commit**

```bash
git add src/shared/types/database.ts
git commit -m "feat(billing): tipos novos pra limites customizados por org"
```

---

### Task 3: `admin-actions` — ação `update_org_resource_limits`

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts:90` (dispatcher)
- Modify: `supabase/functions/admin-actions/index.ts:378` (perto de `updateOrgStorageCap`, adicionar a função nova depois dela)

- [ ] **Step 1: Registrar a ação no dispatcher**

Em `supabase/functions/admin-actions/index.ts`, linha 90, logo depois de `case 'update_org_storage_cap'`:

```typescript
      case 'update_org_storage_cap':  return withCors(await updateOrgStorageCap(ctx, payload))
      case 'update_org_resource_limits': return withCors(await updateOrgResourceLimits(ctx, payload))
      case 'recount_leads_stored':    return withCors(await recountLeadsStored(ctx, payload))
```

- [ ] **Step 2: Implementar a função, logo depois de `updateOrgStorageCap` (depois da linha 412 `}`)**

```typescript
// Migration 536: os 8 recursos hoje fixos em plan_resource_limit() viram
// configuráveis por org (plano Business "sob medida", pedido do usuário
// 2026-09-30). Mesmo esqueleto de updateOrgStorageCap acima -- só aplica
// se a org estiver em 'business' no momento da chamada, pra não deixar
// override "adormecido" numa org em outro plano (o trigger de troca de
// plano, _sync_leads_storage_cap, já zera os overrides ao SAIR do plano
// em que foram definidos -- ver migration 536).
const RESOURCE_COLUMNS: Record<string, string> = {
  email_configs: 'email_configs_limit',
  whatsapp_instances: 'whatsapp_instances_limit',
  flow_automations: 'flow_automations_limit',
  triggers: 'triggers_limit',
  radar_monitors: 'radar_monitors_limit',
  campaign_schedules: 'campaign_schedules_limit',
  whatsapp_templates: 'whatsapp_templates_limit',
  official_automations: 'official_automations_limit',
}

async function updateOrgResourceLimits(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const overrides = p.overrides as Record<string, unknown> | undefined
  if (!overrides || typeof overrides !== 'object') {
    return jsonResponse({ error: 'overrides é obrigatório (objeto {recurso: numero|null})' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations')
    .select('id, name, plan, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
    .eq('id', orgId)
    .maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)
  if (before.plan !== 'business') {
    return jsonResponse({ error: `Limites customizados só se aplicam a orgs no plano Business (esta org está em "${before.plan}").` }, 409)
  }

  const update: Record<string, number | null> = {}
  for (const [resource, column] of Object.entries(RESOURCE_COLUMNS)) {
    if (!(resource in overrides)) continue
    const raw = overrides[resource]
    if (raw === null) {
      update[column] = null
      continue
    }
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
      return jsonResponse({ error: `${resource}: valor inválido (0 a 1.000.000, ou null pra voltar ao padrão do plano)` }, 400)
    }
    update[column] = Math.floor(n)
  }
  if (Object.keys(update).length === 0) {
    return jsonResponse({ error: 'Nenhum recurso reconhecido em overrides' }, 400)
  }

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update(update)
    .eq('id', orgId)
    .select('id, name, plan, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, {
    action: 'update_org_resource_limits',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}
```

- [ ] **Step 3: `deno check` comparado ao baseline**

```bash
git stash push -- supabase/functions/admin-actions/index.ts
deno check --config supabase/functions/deno.json supabase/functions/admin-actions/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/admin-actions/index.ts 2>&1 | tail -5
```
Esperado: mesma contagem de erros antes/depois (baseline do projeto tem erros pré-existentes de tipagem de cliente Supabase — não devem mudar).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/admin-actions/index.ts
git commit -m "feat(billing): admin-actions ganha update_org_resource_limits"
```

---

### Task 4: `manage-whatsapp-templates` — corrige `getOrgTemplateLimit`

**Files:**
- Modify: `supabase/functions/manage-whatsapp-templates/index.ts:390-404`

- [ ] **Step 1: Substituir o comentário desatualizado e a implementação**

```typescript
// Fase 3 (Bloco 4a): fonte do limite de templates por plano. Achado ao vivo
// em 2026-09-30 (Task 4 do plano de Business sob medida): o comentário
// original aqui dizia "não existe trigger de banco pra isso" -- incorreto,
// existe sim (enforce_whatsapp_templates_limit, migration 524, confirmado
// vivo via pg_get_functiondef) -- esta função é só uma checagem AUXILIAR,
// em memória, dentro de handleSync(), pra não gastar chamadas à Graph API
// da Meta importando além do limite (o trigger de banco é quem bloqueia
// de verdade a criação/import de fato). Migration 536: passa a resolver
// via get_org_resource_limit() (RPC), que já cobre limite customizado por
// org (plano Business), em vez da constante fixa TEMPLATE_LIMITS[plano].
// deno-lint-ignore no-explicit-any
async function getOrgTemplateLimit(supabase: any, orgId: string): Promise<number> {
  const { data, error } = await supabase.rpc('get_org_resource_limit', { p_org_id: orgId, p_resource: 'whatsapp_templates' })
  if (error || data == null) return 0
  return data as number
}
```

- [ ] **Step 2: Confirmar que `TEMPLATE_LIMITS` não fica órfão**

```bash
grep -n "TEMPLATE_LIMITS" supabase/functions/manage-whatsapp-templates/index.ts
```
Se o único uso restante for o `import`, remover o import também. Se `TEMPLATE_LIMITS` ainda for usado em outro lugar do arquivo, manter o import.

- [ ] **Step 3: `deno check`/`deno test`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-templates/index.ts
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions 2>&1 | tail -10
```
Esperado: mesma contagem de erros do baseline; suíte de testes sem regressão (baseline conhecido: 1 falha pré-existente em `stripe-prices.test.ts`, sem relação).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/manage-whatsapp-templates/index.ts
git commit -m "fix(whatsapp): getOrgTemplateLimit usa get_org_resource_limit (limite customizado por org)"
```

---

### Task 5: `transactional-templates.ts` — remove números fixos de Business

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts:40-84`

- [ ] **Step 1: Trocar o tipo dos 5 mapas pra aceitar string, com valor genérico pra business**

```typescript
const PLAN_FLOW_LIMITS: Record<string, string> = {
  basico: '1',
  inicial: '5',
  pro: '10',
  business: 'personalizado',
}

// Total de conexões WhatsApp por plano (qualquer combinação de provider
// desde a migration 535 — sem sub-limite por tipo). Mesmos valores de
// src/app/providers/OrgContext.tsx WHATSAPP_LIMITS e
// supabase/functions/connect-whatsapp/index.ts — manter em sincronia.
// Migration 536: business vira 'personalizado' (limite configurável por
// org, um número fixo aqui poderia não bater com o que foi negociado).
const PLAN_WHATSAPP_LIMITS: Record<string, string> = {
  basico: '0',
  inicial: '2',
  pro: '5',
  business: 'personalizado',
}

// Campanhas de WhatsApp DISPARADAS por ciclo (não é volume de mensagens).
// Mesmos valores de migration 279_whatsapp_campaign_quota.sql e
// src/app/providers/OrgContext.tsx WHATSAPP_CAMPAIGN_LIMITS — manter em sincronia.
const PLAN_WHATSAPP_CAMPAIGNS: Record<string, string> = {
  basico: '—',
  inicial: '50',
  pro: '150',
  business: 'personalizado',
}

// Capacidade da BASE de leads (estoque — nunca reseta, eixo distinto de
// PLAN_LEADS que é captura por ciclo). Mesmos valores de
// src/app/providers/OrgContext.tsx STORAGE_CAP_LIMITS e migration 298 — manter em sincronia.
const PLAN_STORAGE_CAP: Record<string, string> = {
  basico: '1.500',
  inicial: '3.500',
  pro: '10.000',
  business: 'personalizado',
}

// Fase 2, Bloco 8: mesmo limite de templates do canal oficial (migration 524
// / OrgContext.tsx TEMPLATE_LIMITS) -- mantido em sync manualmente, mesma
// convencao dos mapas PLAN_WHATSAPP_LIMITS/PLAN_FLOW_LIMITS acima. Migration
// 535 removeu o sub-limite de CONEXÕES oficiais (era PLAN_OFFICIAL_INSTANCE_LIMITS
// aqui) -- acesso ao canal oficial agora é só o gate booleano
// canUseOfficialWhatsApp (importado abaixo), sem contagem de conexão própria.
// Migration 536: business vira string 'personalizado' (limite configurável
// por org) em vez de número fixo.
const PLAN_TEMPLATE_LIMITS: Record<string, string> = { basico: '0', inicial: '10', pro: '30', business: 'personalizado' }
```

- [ ] **Step 2: Ajustar os call sites que faziam comparação numérica**

`PLAN_WHATSAPP_LIMITS` era `Record<string, number>` e tinha 2 usos como número: `(PLAN_WHATSAPP_LIMITS[opts.plan] ?? 0) > 0` (linhas 193, 231). Trocar essas 2 ocorrências por uma checagem que não dependa do valor numérico:

```typescript
// Antes: (PLAN_WHATSAPP_LIMITS[opts.plan] ?? 0) > 0
// Depois: qualquer plano com WhatsApp habilitado (todos exceto 'basico')
opts.plan !== 'basico'
```

Aplicar essa mesma substituição nas 2 ocorrências (linha ~193 dentro do template de e-mail, linha ~231 em `hasWhatsappCampaigns`).

`PLAN_TEMPLATE_LIMITS[opts.toPlan] ?? 0` (linha ~549, usado em `planChangeTemplate`) — como virou string, ajustar o uso: se o texto for só interpolado na mensagem (`"até ${toTemplates} templates"`), o `toTemplates` agora pode ser `'30'` ou `'personalizado'` — funciona igual, sem mudança de lógica, só o tipo já resolve (string em vez de number).

- [ ] **Step 3: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/transactional-templates.ts
```
Esperado: 0 erros novos (arquivo pode já ter baseline zerado — conferir).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "fix(billing): e-mails de plano param de citar numero fixo pra Business"
```

---

### Task 6: Deploy backend (requer confirmação do usuário)

**Files:** nenhum arquivo novo — só deploy dos 3 já commitados nas Tasks 3-5.

- [ ] **Step 1: Rodar suíte completa antes de deployar**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions 2>&1 | tail -15
```

- [ ] **Step 2: Perguntar ao usuário e, se confirmado, subir via SSH**

Arquivos a subir: `admin-actions/index.ts`, `manage-whatsapp-templates/index.ts`, `_shared/transactional-templates.ts` — mesmo padrão de deploy já usado nesta sessão (backup `.bak_<timestamp>` + verificação md5 + `docker restart dizpara_supabase-functions-1`).

- [ ] **Step 3: Boot-health-check**

Confirmar via `curl -X POST https://api.dizpara.com/functions/v1/<fn>` em `admin-actions`, `manage-whatsapp-templates`, e qualquer função que importe `transactional-templates.ts` (`invite-member`, `send-radar-digest`, `send-transactional-email`, `weekly-report`) — esperar 401/400/403, nunca 500.

---

### Task 7: `OrgContext.tsx` — limites derivados usam override da org

**Files:**
- Modify: `src/app/providers/OrgContext.tsx:398-401`
- Modify: `src/app/providers/OrgContext.tsx:536-540`

- [ ] **Step 1: Atualizar as 8 linhas de derivação**

Linhas 398-401:
```typescript
  // Migration 536: limite EFETIVO é o override da org (Business sob medida)
  // quando definido, senão o padrão do plano -- mesma lógica de COALESCE já
  // usada no banco (get_org_resource_limit).
  const canUseWhatsApp = (org?.whatsapp_instances_limit ?? WHATSAPP_LIMITS[plan]) > 0
  const whatsappLimit = org?.whatsapp_instances_limit ?? WHATSAPP_LIMITS[plan]
  const emailLimit = org?.email_configs_limit ?? EMAIL_LIMITS[plan]
  const monitorLimit = org?.radar_monitors_limit ?? MONITOR_LIMITS[plan]
```

Linhas 536-540:
```typescript
  const flowAutomationsLimit = org?.flow_automations_limit ?? FLOW_AUTOMATIONS_LIMITS[plan]
  const triggersLimit = org?.triggers_limit ?? TRIGGERS_LIMITS[plan]
  const campaignSchedulesLimit = org?.campaign_schedules_limit ?? CAMPAIGN_SCHEDULES_LIMITS[plan]
  const templateLimit = org?.whatsapp_templates_limit ?? TEMPLATE_LIMITS[plan]
  const officialAutomationLimit = org?.official_automations_limit ?? OFFICIAL_AUTOMATION_LIMITS[plan]
```

- [ ] **Step 2: Verificar que `org` já está tipado com os 8 campos (Task 2 cobriu `DbOrganization`)**

```bash
pnpm build
```
Esperado: limpo — `org` é `DbOrganization | null`, os campos já existem no tipo.

- [ ] **Step 3: Rodar testes**

```bash
pnpm vitest run
```
Esperado: sem regressão (nenhum teste existente checa esses valores derivados diretamente com plano fixo de um jeito que quebraria com o `??` novo — `org` é sempre `null` ou não tem os campos setados nos mocks de teste, então o fallback pro `[plan]` sempre dispara, igual ao comportamento anterior).

- [ ] **Step 4: Commit**

```bash
git add src/app/providers/OrgContext.tsx
git commit -m "feat(billing): limites do frontend respeitam override customizado da org"
```

---

### Task 8: Componente novo `OrgResourceLimitsCard.tsx`

**Files:**
- Create: `src/features/admin/components/OrgResourceLimitsCard.tsx`

- [ ] **Step 1: Escrever o componente**

Card único com um input por recurso (placeholder = padrão do plano quando vazio) e um botão "Salvar" que manda só os campos alterados. Segue o mesmo padrão visual do card "Plano e limites" de `AdminOrgDetail.tsx` (`bg-card border rounded-2xl`, `divide-y`, `Input`/`Button` de `@/shared/ui`).

```tsx
// src/features/admin/components/OrgResourceLimitsCard.tsx
//
// Migration 536 (plano Business "sob medida", 2026-09-30): painel pro
// superadmin definir, org a org, um valor customizado pra cada um dos 8
// recursos hoje fixos em plan_resource_limit(). Só faz sentido pra orgs no
// plano Business -- o backend (updateOrgResourceLimits, admin-actions)
// recusa a chamada pra qualquer outro plano.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PencilSimple, CircleNotch, Sliders } from '@phosphor-icons/react'
import { adminCall } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

interface ResourceLimits {
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
}

const RESOURCE_FIELDS: { key: keyof ResourceLimits; resource: string; label: string }[] = [
  { key: 'email_configs_limit', resource: 'email_configs', label: 'Contas de e-mail SMTP' },
  { key: 'whatsapp_instances_limit', resource: 'whatsapp_instances', label: 'Conexões WhatsApp' },
  { key: 'flow_automations_limit', resource: 'flow_automations', label: 'Fluxos PLUS' },
  { key: 'triggers_limit', resource: 'triggers', label: 'Automações clássicas (Triggers)' },
  { key: 'radar_monitors_limit', resource: 'radar_monitors', label: 'Monitores do Radar' },
  { key: 'campaign_schedules_limit', resource: 'campaign_schedules', label: 'Agendamentos de campanha' },
  { key: 'whatsapp_templates_limit', resource: 'whatsapp_templates', label: 'Templates de WhatsApp' },
  { key: 'official_automations_limit', resource: 'official_automations', label: 'Automações usando WhatsApp Oficial' },
]

export function OrgResourceLimitsCard({ orgId, org, onSaved }: {
  orgId: string
  org: ResourceLimits
  onSaved: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const qc = useQueryClient()

  function startEditing() {
    const initial: Record<string, string> = {}
    for (const f of RESOURCE_FIELDS) {
      initial[f.resource] = org[f.key] != null ? String(org[f.key]) : ''
    }
    setValues(initial)
    setEditing(true)
  }

  const mutation = useMutation({
    mutationFn: () => {
      const overrides: Record<string, number | null> = {}
      for (const f of RESOURCE_FIELDS) {
        const raw = values[f.resource]?.trim()
        overrides[f.resource] = raw ? Number(raw) : null
      }
      return adminCall('update_org_resource_limits', { org_id: orgId, overrides })
    },
    onSuccess: () => {
      toast.success('Limites personalizados atualizados')
      qc.invalidateQueries({ queryKey: ['admin-org', orgId] })
      setEditing(false)
      onSaved()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sliders size={16} className="text-muted-foreground" />
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Limites personalizados (Business)</p>
        </div>
        {!editing && (
          <Button size="sm" variant="outline" onClick={startEditing}>
            <PencilSimple size={12} /> Configurar
          </Button>
        )}
      </div>
      <div className="divide-y">
        {RESOURCE_FIELDS.map(f => (
          <div key={f.resource} className="px-6 py-3 flex items-center gap-4">
            <p className="text-sm flex-1">{f.label}</p>
            {editing ? (
              <Input
                type="number"
                min={0}
                placeholder="padrão do plano"
                value={values[f.resource] ?? ''}
                onChange={e => setValues(v => ({ ...v, [f.resource]: e.target.value }))}
                className="h-9 w-36"
              />
            ) : (
              <span className="text-sm font-semibold text-muted-foreground">
                {org[f.key] != null ? org[f.key] : 'padrão do plano'}
              </span>
            )}
          </div>
        ))}
      </div>
      {editing && (
        <div className="px-6 py-4 border-t flex items-center gap-2 justify-end">
          <Button size="sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending && <CircleNotch size={12} className="animate-spin" />}
            Salvar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 2: Verificar**

```bash
pnpm build
```
Esperado: limpo (componente ainda não está importado em lugar nenhum, mas deve compilar isolado).

- [ ] **Step 3: Commit**

```bash
git add src/features/admin/components/OrgResourceLimitsCard.tsx
git commit -m "feat(admin): componente OrgResourceLimitsCard"
```

---

### Task 9: Wire `OrgResourceLimitsCard` em `AdminOrgDetail.tsx`

**Files:**
- Modify: `src/features/admin/AdminOrgDetail.tsx:1` (import)
- Modify: `src/features/admin/AdminOrgDetail.tsx:39-60` (`OrgDetail` interface)
- Modify: `src/features/admin/AdminOrgDetail.tsx:166` (select da query)
- Modify: `src/features/admin/AdminOrgDetail.tsx:1006` (depois do card "Plano e limites")

- [ ] **Step 1: Import**

Linha 19, depois de `TransferMemberDialog`:
```typescript
import { TransferMemberDialog } from '@/features/admin/components/TransferMemberDialog'
import { OrgResourceLimitsCard } from '@/features/admin/components/OrgResourceLimitsCard'
```

- [ ] **Step 2: Adicionar os 8 campos em `OrgDetail`**

Linha 59-60, antes do `}`:
```typescript
  official_whatsapp_blocked_at: string | null
  created_at: string
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
}
```

- [ ] **Step 3: Incluir as 8 colunas no `.select()` da query**

Linha 166, adicionar ao final da string (antes do fechamento de aspas):
```typescript
        .select('id, name, slug, plan, leads_used, leads_limit, extra_leads, extra_ai_qualifications, leads_cycle_start, leads_storage_cap, leads_stored, whatsapp_campaigns_used, whatsapp_campaign_limit, whatsapp_campaign_cycle_start, suspended_at, suspended_reason, official_whatsapp_blocked, official_whatsapp_blocked_reason, official_whatsapp_blocked_at, created_at, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
```

- [ ] **Step 4: Renderizar o card, condicionado a `org.plan === 'business'`**

Logo depois do `</div>` que fecha o card "Plano e limites" (linha 1006), antes do comentário `{/* Histórico de reembolsos */}`:

```tsx
      {org.plan === 'business' && (
        <OrgResourceLimitsCard
          orgId={orgId}
          org={org}
          onSaved={invalidate}
        />
      )}

      {/* Histórico de reembolsos */}
```

- [ ] **Step 5: Verificar**

```bash
pnpm build
pnpm vitest run
```

- [ ] **Step 6: Commit**

```bash
git add src/features/admin/AdminOrgDetail.tsx
git commit -m "feat(admin): mostra card de limites personalizados pra orgs Business"
```

---

### Task 10: `PLAN_FEATURE_MATRIX` — Business vira "Sob consulta"

**Files:**
- Modify: `src/shared/lib/planFeatures.ts:32-59`

- [ ] **Step 1: Trocar o valor `business` nas linhas numéricas**

```typescript
export const PLAN_FEATURE_MATRIX: PlanFeatureRow[] = [
  { label: 'Leads capturados/mês via Google Maps', basico: '200', inicial: '450', pro: '1.300', business: 'Sob consulta' },
  { label: 'Base de leads (capacidade total)', basico: '1.500', inicial: '3.500', pro: '10.000', business: 'Sob consulta' },
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Sob consulta' },
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: 'Sob consulta' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '2', pro: '5', business: 'Sob consulta' },
  { label: 'Aquecimento automático do número', basico: false, inicial: true, pro: true, business: true },
  { label: 'Campanhas de WhatsApp/mês', basico: '—', inicial: '50', pro: '150', business: 'Sob consulta' },
  { label: 'Campanhas para grupos de WhatsApp', basico: false, inicial: true, pro: true, business: true },
  { label: 'Mensagens com botões no WhatsApp (após aquecimento)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Contas de e-mail SMTP', basico: '1', inicial: '2', pro: '5', business: 'Sob consulta' },
  { label: 'Créditos de IA por semana (cota compartilhada)', basico: '—', inicial: '100', pro: '500', business: 'Sob consulta' },
  { label: 'Qualificação automática por IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Transcrição de áudio (WhatsApp)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Campanhas de e-mail', basico: 'Ilimitadas', inicial: 'Ilimitadas', pro: 'Ilimitadas', business: 'Ilimitadas' },
  { label: 'Formulários de captura', basico: '1', inicial: '5', pro: '25', business: 'Ilimitados' },
  { label: 'Smart Lists (segmentos)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Pipeline Kanban', basico: true, inicial: true, pro: true, business: true },
  { label: 'Export CSV de leads', basico: true, inicial: true, pro: true, business: true },
  { label: 'Agendamento de campanhas', basico: true, inicial: true, pro: true, business: true },
  { label: 'Gerar mensagens com IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Dedup inteligente', basico: true, inicial: true, pro: true, business: true },
  { label: 'Analytics', basico: true, inicial: true, pro: true, business: true },
  { label: 'Membros da equipe', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Onboarding dedicado', basico: false, inicial: false, pro: false, business: true },
  { label: 'Suporte (e-mail e WhatsApp, resposta em até 24h úteis)', basico: true, inicial: true, pro: true, business: true },
  { label: 'WhatsApp API Oficial (Meta Cloud API)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Templates de mensagem (WhatsApp Oficial)', basico: '—', inicial: '10', pro: '30', business: 'Sob consulta' },
  { label: 'Automações usando WhatsApp Oficial', basico: '—', inicial: '2', pro: '5', business: 'Sob consulta' },
]
```

Nota: das 28 linhas, só 9 mudam de fato (as que tinham um número real pra business antes: Leads capturados, Base de leads, Radar, Fluxos PLUS, Conexões WhatsApp, Campanhas/mês, Contas de e-mail, Créditos de IA, Templates, Automações oficiais). "Formulários de captura" e "Membros da equipe" já eram `'Ilimitados'` — ficam como estão.

- [ ] **Step 2: Rodar os testes de `planFeatures` — provavelmente vai falhar 1 teste de contagem**

```bash
pnpm vitest run src/shared/lib/__tests__/planFeatures.test.ts
```

Se `'detecta TODAS as diferenças ao pular vários tiers (business -> basico = 21 linhas mudam)'` falhar com uma contagem diferente de 21, ler o diff e ajustar o número esperado (mesma mecânica já usada nesta sessão pra essa mesma suíte — cada linha que muda de valor mas continua DIFERENTE de basico não muda a contagem; só mudaria se alguma linha passasse a ser IGUAL a basico, o que não é o caso aqui, já que basico usa `'—'`/`false`/`'1'` em todas essas linhas, nunca `'Sob consulta'`).

- [ ] **Step 3: Commit**

```bash
git add src/shared/lib/planFeatures.ts
git commit -m "fix(billing): Business vira 'Sob consulta' na tabela de comparacao"
```

(Se o Step 2 exigiu ajustar o teste, incluir `src/shared/lib/__tests__/planFeatures.test.ts` no mesmo commit.)

---

### Task 11: `Billing.tsx` — 4 bullets sem número

**Files:**
- Modify: `src/features/billing/Billing.tsx:233-249`

- [ ] **Step 1: Trocar os 4 itens com número fixo**

```typescript
      { icon: MapPin, text: 'Leads via Google Maps sob medida' },
      { icon: Database, text: 'Base de leads sob medida' },
      { icon: Broadcast, text: 'Radar de Oportunidades ilimitado' },
      { icon: EnvelopeSimple, text: 'Contas de e-mail conforme demanda' },
      { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
      { icon: MegaphoneSimple, text: 'Campanhas de WhatsApp sob medida' },
      { icon: ChatsCircle, text: 'Campanhas para grupos de WhatsApp' },
      { icon: CursorClick, text: 'Mensagens com botões no WhatsApp (após aquecimento)' },
      { icon: MegaphoneSimple, text: 'Campanhas de e-mail ilimitadas' },
      { icon: FileText, text: 'Formulários de captura ilimitados' },
      { icon: FunnelSimple, text: 'Smart Lists (segmentos dinâmicos)' },
      { icon: UsersThree, text: 'Membros de equipe ilimitados' },
      { icon: Kanban, text: 'Pipeline Kanban' },
      { icon: CalendarBlank, text: 'Agendamento de campanhas' },
      { icon: Sparkle, text: 'Gerar mensagens com IA' },
      { icon: Sparkle, text: 'Qualificação automática de leads por IA' },
      { icon: Lightning, text: 'Fluxos PLUS (automações visuais) sob medida' },
      { icon: UsersThree, text: 'Onboarding dedicado' },
      { icon: Headset, text: 'Canal direto com a equipe' },
      { icon: ShieldCheck, text: 'Contrato comercial sob medida' },
```

(Só as linhas com ícone `MapPin`, `Database`, o `MegaphoneSimple` de campanhas de WhatsApp, e `Lightning` mudam de texto — as outras linhas do array ficam exatamente como estão, reescritas aqui só pra dar o bloco completo de contexto pro replace.)

- [ ] **Step 2: Verificar**

```bash
pnpm build
```

- [ ] **Step 3: Commit**

```bash
git add src/features/billing/Billing.tsx
git commit -m "fix(billing): remove numeros fixos restantes do card Business"
```

---

### Task 12: `Landing.tsx` — banner Business sem número + cleanup opcional

**Files:**
- Modify: `src/features/landing/Landing.tsx:1314`
- Modify (opcional): `src/features/landing/Landing.tsx:1176-1297` (remove código morto)

- [ ] **Step 1: Trocar o texto do banner**

```tsx
                  <p className="text-xs text-muted-foreground">Leads, conexões WhatsApp e templates sob medida · onboarding e contrato comercial sob medida</p>
```

- [ ] **Step 2 (opcional, cleanup de código morto): remover o branch `isBusiness` dentro de `plans.map()`**

Confirmar antes que `plans` (linha 260-367) realmente nunca contém `name: 'Business'` (só Básico/Starter/Pro) — se confirmado, `isBusiness` dentro do `.map()` (linha 1177) é sempre `false`, e os ramos condicionados a ele (linhas 1178-1180, 1211, 1214-1219, 1248, 1257-1259, 1279-1280, 1285-1286, 1290, 1292) nunca executam. Simplificar removendo os ramos `isBusiness`/`ctaHref` condicional, mantendo só o caminho não-business. **Este step é opcional e de baixo risco/baixa prioridade — pode ser pulado se o tempo for curto, já que é código morto inofensivo, não um bug.**

- [ ] **Step 3: Verificar**

```bash
pnpm build
```

- [ ] **Step 4: Commit**

```bash
git add src/features/landing/Landing.tsx
git commit -m "fix(landing): remove numeros fixos restantes do banner Business"
```

---

### Task 13: Regressão completa + deploy frontend

**Files:** nenhum novo.

- [ ] **Step 1: Suíte completa**

```bash
pnpm build
pnpm vitest run
```
Esperado: build limpo, todos os testes verdes (incluindo o ajuste da Task 10 se necessário).

- [ ] **Step 2: `git push` + perguntar ao usuário antes de deployar**

```bash
git push origin main
```

- [ ] **Step 3: Disparar o build no Easypanel e confirmar por `docker images`/`docker ps`**

Usar o `deploymentUrl` documentado em `Acessos/Easypanel.md` — **atenção à armadilha já documentada no CLAUDE.md**: uma resposta 200 "Deploying..." não garante que o build foi enfileirado; confirmar com `docker images` (nova imagem) e `docker ps` (novo container) dentro de alguns minutos, disparando de novo se nada mudar.

- [ ] **Step 4: Verificar por conteúdo real do bundle**

Grep nos chunks publicados (`AdminOrgDetail-*.js`, `Billing-*.js`, `Landing-*.js`) por uma string literal nova, ex. `"Limites personalizados"`, `"sob medida"`.

---

### Task 14: Verificação funcional ao vivo (org de teste)

**Files:** nenhum.

- [ ] **Step 1: Definir um override numa org de teste em Business**

Usar a org "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`) — trocar temporariamente pra plano `business` via superadmin (`update_org_plan`), depois abrir `AdminOrgDetail.tsx` no browser e confirmar que a seção "Limites personalizados" aparece.

- [ ] **Step 2: Configurar um valor customizado (ex. `whatsapp_instances: 1`) e salvar**

Confirmar no banco: `select whatsapp_instances_limit from organizations where id = '1ebf2337-...'` deve mostrar `1`.

- [ ] **Step 3: Confirmar que o trigger respeita o override**

Tentar conectar uma 2ª instância WhatsApp na org de teste (que hoje tem mais de 1 conectada) — deve bloquear com a mensagem de limite, citando `1` (não o valor do plano Business real).

- [ ] **Step 4: Trocar a org de volta pro plano original e confirmar que o override sumiu**

```sql
select whatsapp_instances_limit from organizations where id = '1ebf2337-...';
```
Esperado: `NULL`.

- [ ] **Step 5: Atualizar a memória do projeto e o CLAUDE.md se algum comportamento novo precisar ficar registrado**

Seguir a prática já estabelecida nesta sessão (feedback_update_docs_after_findings).
