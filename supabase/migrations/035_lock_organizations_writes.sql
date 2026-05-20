-- Migration 035 — Bloqueia UPDATE/INSERT/DELETE direto em organizations
--
-- VULNERABILIDADE corrigida (auditoria de seguranca):
--
-- A policy "org_isolation" em organizations era FOR ALL com qual/with_check
-- usando my_org_id(). Isso permitia que QUALQUER membro autenticado da org
-- conseguisse fazer via DevTools:
--
--   supabase.from('organizations').update({
--     extra_leads: 999999,
--     leads_limit: 999999,
--     plan: 'business',
--     suspended_at: null
--   }).eq('id', myOrgId)
--
-- Resultado: bypass total de cobrança, limites, suspensoes, etc.
--
-- Fix: dividir a policy em SELECT (mantida) + remover UPDATE/INSERT/DELETE.
-- Toda mutacao agora passa por:
--   - Edge Functions (service_role bypassa RLS)
--   - RPCs SECURITY DEFINER (rodam com privilegios do owner)
--
-- Operacoes legitimas que ainda precisam ser feitas pelo usuario:
--   - Renomear org -> RPC update_org_name() criada abaixo
--   - Tudo mais (plano, limites, suspensao) ja passava por admin-actions ou webhook

-- ============================================================
-- 1. Substituir policy ALL por policy SELECT
-- ============================================================
drop policy if exists "org_isolation" on public.organizations;

create policy "org_isolation_read" on public.organizations
  for select
  using (id = public.my_org_id());

-- A policy admin_read_all_orgs ja existe pro admin e continua valida.
-- INSERT eh feito apenas pelo trigger handle_new_user (security definer).
-- UPDATE/DELETE: bloqueado pra clientes; passa por Edge Function / RPC.

-- ============================================================
-- 2. RPC pro caso de uso legitimo de UPDATE pelo cliente: renomear org
-- ============================================================
-- Antes o frontend fazia UPDATE direto em organizations.name. Agora
-- forca passar por esta RPC que valida o caller + tamanho do nome.

create or replace function public.update_org_name(p_new_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_clean_name text;
  v_old_name text;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  -- Validacao
  v_clean_name := trim(coalesce(p_new_name, ''));
  if length(v_clean_name) < 2 or length(v_clean_name) > 80 then
    raise exception 'Nome deve ter entre 2 e 80 caracteres'
      using errcode = 'check_violation';
  end if;

  -- So o owner ou admin pode renomear (defesa em profundidade — admin-actions
  -- ja faz isso server-side via rename_org, isto e a versao self-service).
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and org_id = v_org_id and role in ('owner', 'admin')
  ) then
    raise exception 'Apenas owner/admin da org pode renomear';
  end if;

  select name into v_old_name from public.organizations where id = v_org_id;

  update public.organizations
  set name = v_clean_name
  where id = v_org_id;

  return jsonb_build_object(
    'ok', true,
    'org_id', v_org_id,
    'old_name', v_old_name,
    'new_name', v_clean_name
  );
end;
$$;

grant execute on function public.update_org_name(text) to authenticated;
