-- Hardening do painel SuperAdmin:
-- 1. FKs admin_audit_log.admin_id e platform_admins.granted_by ON DELETE SET NULL
--    (sem isso, deletar user que ja tem audit/granted bloqueia FK).
-- 2. RPC revoke_platform_admin atomica com advisory lock (evita race
--    condition do "ultimo admin").

-- 1. Fix FKs
alter table public.admin_audit_log
  drop constraint if exists admin_audit_log_admin_id_fkey;
alter table public.admin_audit_log
  add constraint admin_audit_log_admin_id_fkey
  foreign key (admin_id) references auth.users(id) on delete set null;

alter table public.admin_audit_log
  alter column admin_id drop not null;

alter table public.platform_admins
  drop constraint if exists platform_admins_granted_by_fkey;
alter table public.platform_admins
  add constraint platform_admins_granted_by_fkey
  foreign key (granted_by) references auth.users(id) on delete set null;

-- 2. RPC revoke_platform_admin (atomica)
create or replace function public.revoke_platform_admin(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  -- Advisory lock por hash do nome — serializa todas as chamadas ao revoke
  perform pg_advisory_xact_lock(hashtext('platform_admins_revoke'));

  select count(*) into v_count from public.platform_admins;
  if v_count <= 1 then
    raise exception 'Não pode revogar o último platform admin'
      using errcode = 'check_violation';
  end if;

  delete from public.platform_admins where user_id = p_user_id;
  return found;
end;
$$;

revoke all on function public.revoke_platform_admin(uuid) from public, anon, authenticated;
-- Apenas service_role (Edge Function) executa essa RPC.
grant execute on function public.revoke_platform_admin(uuid) to service_role;
