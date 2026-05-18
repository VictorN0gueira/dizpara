-- Renomeia planos: basico→inicial, profissional→pro, elite→business
-- Atualiza constraint, defaults, trigger de signup e limites de leads

-- 1. Remover constraint antiga da coluna plan em organizations
alter table public.organizations drop constraint if exists organizations_plan_check;

-- 2. Renomear valores existentes em organizations
update public.organizations set plan = 'inicial'  where plan = 'basico';
update public.organizations set plan = 'pro'      where plan = 'profissional';
update public.organizations set plan = 'business' where plan = 'elite';

-- 3. Atualizar leads_limit para quem está no plano inicial com o antigo limite de 500
update public.organizations set leads_limit = 2500 where plan = 'inicial' and leads_limit = 500;

-- 4. Aplicar nova constraint e defaults em organizations
alter table public.organizations
  add constraint organizations_plan_check check (plan in ('inicial', 'pro', 'business'));
alter table public.organizations alter column plan set default 'inicial';
alter table public.organizations alter column leads_limit set default 2500;

-- 5. Renomear valores em subscriptions
update public.subscriptions set plan = 'inicial'  where plan = 'basico';
update public.subscriptions set plan = 'pro'      where plan = 'profissional';
update public.subscriptions set plan = 'business' where plan = 'elite';
alter table public.subscriptions alter column plan set default 'inicial';

-- 6. Recriar trigger handle_new_user com novos valores
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
declare
  v_org_id uuid;
  v_name   text;
  v_company text;
  v_slug   text;
begin
  v_name    := coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1));
  v_company := coalesce(new.raw_user_meta_data->>'company', v_name || ' Empresa');
  v_slug    := lower(regexp_replace(v_company, '[^a-zA-Z0-9]', '-', 'g')) || '-' || substring(gen_random_uuid()::text, 1, 6);

  insert into public.organizations (name, slug, plan, leads_limit)
  values (v_company, v_slug, 'inicial', 2500)
  returning id into v_org_id;

  insert into public.profiles (id, org_id, name, role)
  values (new.id, v_org_id, v_name, 'owner');

  insert into public.subscriptions (org_id, status, plan)
  values (v_org_id, 'trialing', 'inicial');

  return new;
end;
$$;
