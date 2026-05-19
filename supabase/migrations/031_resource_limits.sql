-- Migration 031 — Enforcement server-side dos limites por plano
--
-- Problema fechado: ate aqui o limite de email_configs e whatsapp_instances
-- por plano era checado SO no frontend (botoes disabled={atLimit}). Um user
-- com DevTools/curl conseguia chamar db.from('email_configs').insert direto
-- e criar contas alem do limite do plano.
--
-- Solucao: trigger BEFORE INSERT que consulta o plano da org + count atual
-- e levanta exception se passar do limite. Atomico, funciona pra qualquer
-- caminho de insert (cliente JS, Edge Function, psql direto).
--
-- IMPORTANTE: os limites aqui DEVEM coincidir com src/contexts/OrgContext.tsx
-- (EMAIL_LIMITS, WHATSAPP_LIMITS). Quando mudar um, mudar o outro.

-- ============================================================
-- Funcao centralizada que retorna o limite por plano + recurso
-- ============================================================
create or replace function public.plan_resource_limit(
  p_plan text,
  p_resource text
) returns integer
language sql
immutable
parallel safe
as $$
  -- Mantido em sync com src/contexts/OrgContext.tsx
  select case
    when p_resource = 'email_configs' then
      case p_plan
        when 'inicial'  then 1
        when 'pro'      then 3
        when 'business' then 5
        else 1
      end
    when p_resource = 'whatsapp_instances' then
      case p_plan
        when 'inicial'  then 0
        when 'pro'      then 1
        when 'business' then 3
        else 0
      end
    else 0
  end;
$$;

grant execute on function public.plan_resource_limit(text, text) to authenticated, service_role;

-- ============================================================
-- Trigger pra email_configs
-- ============================================================
create or replace function public.enforce_email_config_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan       text;
  v_limit      integer;
  v_count      integer;
begin
  -- Lookup do plano com lock (FOR SHARE) — evita race condition se 2 inserts
  -- concorrentes tentarem criar a mesma "ultima vaga" disponivel.
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for share;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'email_configs');

  -- Count atual da org. Roda dentro da mesma transacao do INSERT, entao
  -- enxerga registros pendentes em outras transacoes apenas apos commit
  -- delas — o lock acima garante serializacao das checagens.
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
$$;

drop trigger if exists trg_enforce_email_config_limit on public.email_configs;
create trigger trg_enforce_email_config_limit
  before insert on public.email_configs
  for each row execute function public.enforce_email_config_limit();

-- ============================================================
-- Trigger pra whatsapp_instances
-- ============================================================
create or replace function public.enforce_whatsapp_instance_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan       text;
  v_limit      integer;
  v_count      integer;
begin
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for share;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_instances');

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
$$;

drop trigger if exists trg_enforce_whatsapp_instance_limit on public.whatsapp_instances;
create trigger trg_enforce_whatsapp_instance_limit
  before insert on public.whatsapp_instances
  for each row execute function public.enforce_whatsapp_instance_limit();
