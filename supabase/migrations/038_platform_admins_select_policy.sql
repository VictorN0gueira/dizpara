-- Migration 038 — Policy SELECT em platform_admins + restaurar dados do pen-test
--
-- Bug visivel: badge "Platform Admin" sumiu da lista em /admin/users porque
-- a tabela platform_admins esta com RLS habilitado SEM nenhuma policy de
-- SELECT. Resultado: query do client autenticado retorna vazio mesmo o
-- user sendo admin de verdade.
--
-- Originalmente isso era resolvido pelo Edge Function admin-actions, mas
-- a lista de admins eh necessaria no frontend pra montar o adminSet e
-- decidir entre "Tornar admin" e "Revogar admin" no botao.
--
-- Fix: policy SELECT que so deixa platform admins lerem a lista de
-- platform admins. Defesa em camadas — RPC is_platform_admin() ja
-- protege o admin panel, este policy garante que ate quem tentar
-- ler direto via PostgREST so ve a lista se for admin.

-- ============================================================
-- 1. Policy SELECT em platform_admins (so admins leem a lista)
-- ============================================================
drop policy if exists "platform_admins_read_for_admins" on public.platform_admins;
create policy "platform_admins_read_for_admins" on public.platform_admins
  for select
  using (public.is_platform_admin());

-- ============================================================
-- 2. Restaurar nome da org do Victor (pen-test deixou "hackeado por A")
-- ============================================================
-- Nome original recuperado do audit log (action='reset_org_leads_cycle'
-- em 2026-05-19 22:37 — antes do pen-test).
update public.organizations
set name = 'VN One'
where id = '54008aa4-c482-4c31-ad9b-283c1b5c96c8'
  and name = 'hackeado por A';
