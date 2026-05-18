-- Painel SuperAdmin: tabela de platform admins (escopo global, fora do tenant),
-- função SECURITY DEFINER pra check single-source-of-truth, audit log imutável,
-- colunas de suspensão em organizations e policies cross-org de SELECT.

-- 1. Tabela de platform admins
create table if not exists public.platform_admins (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  granted_by  uuid references auth.users(id),
  granted_at  timestamptz not null default now(),
  notes       text
);
alter table public.platform_admins enable row level security;
-- ZERO policies — só acessível via service_role ou função SECURITY DEFINER abaixo

-- 2. Função pública de check (single source of truth)
create or replace function public.is_platform_admin(uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists(
    select 1 from public.platform_admins
    where user_id = coalesce(uid, auth.uid())
  )
$$;
revoke all on function public.is_platform_admin(uuid) from public, anon;
grant execute on function public.is_platform_admin(uuid) to authenticated;

-- 3. Audit log (imutável — sem policy de UPDATE/DELETE)
create table if not exists public.admin_audit_log (
  id              uuid primary key default gen_random_uuid(),
  admin_id        uuid not null references auth.users(id),
  action          text not null,
  target_org_id   uuid references public.organizations(id) on delete set null,
  target_user_id  uuid references auth.users(id)           on delete set null,
  before          jsonb,
  after           jsonb,
  metadata        jsonb,
  ip_address      inet,
  created_at      timestamptz not null default now()
);
create index if not exists admin_audit_admin_id_idx   on public.admin_audit_log(admin_id, created_at desc);
create index if not exists admin_audit_target_org_idx on public.admin_audit_log(target_org_id, created_at desc);
create index if not exists admin_audit_action_idx     on public.admin_audit_log(action, created_at desc);
alter table public.admin_audit_log enable row level security;

-- Só platform admins leem; INSERT/UPDATE/DELETE só via service_role (Edge Function)
drop policy if exists "admin_read_audit" on public.admin_audit_log;
create policy "admin_read_audit" on public.admin_audit_log
  for select using (public.is_platform_admin());

-- 4. Suspensão de org
alter table public.organizations
  add column if not exists suspended_at      timestamptz,
  add column if not exists suspended_reason  text,
  add column if not exists suspended_by      uuid references auth.users(id);

-- 5. Policies cross-org ADITIVAS pra platform admins (apenas READ)
drop policy if exists "admin_read_all_orgs"     on public.organizations;
drop policy if exists "admin_read_all_subs"     on public.subscriptions;
drop policy if exists "admin_read_all_profiles" on public.profiles;

create policy "admin_read_all_orgs" on public.organizations
  for select using (public.is_platform_admin());
create policy "admin_read_all_subs" on public.subscriptions
  for select using (public.is_platform_admin());
create policy "admin_read_all_profiles" on public.profiles
  for select using (public.is_platform_admin());

-- 6. Bootstrap: seed do Victor como primeiro platform admin
-- Email do auth.users do founder (não confundir com email comercial)
insert into public.platform_admins (user_id, notes)
select id, 'Bootstrap superadmin (founder)'
from auth.users
where email = 'santoosvictor447@gmail.com'
on conflict (user_id) do nothing;
