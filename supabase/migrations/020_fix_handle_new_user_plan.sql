-- Corrige o trigger handle_new_user que ainda inseria plan='basico' e leads_limit=500.
-- A migration 008_update_plans.sql mudou a constraint organizations_plan_check para
-- aceitar apenas ('inicial','pro','business'), mas NÃO atualizou esta função — então
-- todo signup falhava com "Database error saving new user" (violação da CHECK).

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $function$
declare
  v_org_id uuid;
  v_company text;
  v_name text;
  v_slug text;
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
$function$;
