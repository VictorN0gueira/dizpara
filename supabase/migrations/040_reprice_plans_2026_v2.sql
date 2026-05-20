-- migration 040 — Repricing 2026 v2
-- Starter: 1.500 leads/mês (era 2.500)
-- Pro:     5.000 leads/mês (era 6.000)
-- Business: 15.000 (sem alteração)
--
-- Regra de negócio:
--  - Clientes EXISTENTES: NÃO reduzimos a cota (seria um downgrade forçado).
--    Eles continuam com o limite antigo até renovarem ou fazerem upgrade.
--    O webhook Stripe já aplica PLAN_LIMITS na próxima renovação.
--  - Novos clientes: default 1.500 (Starter).

-- 1. Atualiza o default de leads_limit para novos cadastros (Starter)
alter table public.organizations
  alter column leads_limit set default 1500;

-- 2. Atualiza a função handle_new_user para usar 1500 no plano inicial
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_company text;
  v_slug    text;
  v_org_id  uuid;
begin
  v_company := coalesce(
    new.raw_user_meta_data->>'company_name',
    split_part(new.email, '@', 1)
  );
  v_slug := lower(regexp_replace(v_company, '[^a-zA-Z0-9]+', '-', 'g'));

  insert into public.organizations (name, slug, plan, leads_limit)
  values (v_company, v_slug, 'inicial', 1500)
  returning id into v_org_id;

  insert into public.profiles (id, org_id, name, role)
  values (new.id, v_org_id, coalesce(new.raw_user_meta_data->>'full_name', v_company), 'admin');

  insert into public.subscriptions (org_id, status, plan)
  values (v_org_id, 'trialing', 'inicial');

  return new;
end;
$$;
