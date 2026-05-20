-- Migration 036 — Revoga EXECUTE de PUBLIC nas RPCs sensiveis
--
-- VULNERABILIDADE corrigida (pen-test):
--
-- Por default no Postgres, CREATE FUNCTION concede EXECUTE pra PUBLIC.
-- O GRANT que eu fiz pra service_role nas migrations 033/034 NAO revogou
-- de PUBLIC — apenas adicionou. Resultado: qualquer user autenticado
-- podia chamar:
--
--   supabase.rpc('add_extra_leads', { p_org_id, p_amount: 999999 })
--
-- E creditar leads gratis. Mesmo problema com reserve_leads/release_leads.
--
-- Fix: REVOKE EXECUTE ... FROM PUBLIC nas 4 RPCs sensiveis, deixa
-- apenas service_role acessar (Edge Functions e cron).

revoke execute on function public.add_extra_leads(uuid, integer, text) from public;
revoke execute on function public.add_extra_leads(uuid, integer, text) from authenticated;
revoke execute on function public.add_extra_leads(uuid, integer, text) from anon;

revoke execute on function public.reserve_leads(uuid, integer) from public;
revoke execute on function public.reserve_leads(uuid, integer) from authenticated;
revoke execute on function public.reserve_leads(uuid, integer) from anon;

revoke execute on function public.release_leads(uuid, integer, integer) from public;
revoke execute on function public.release_leads(uuid, integer, integer) from authenticated;
revoke execute on function public.release_leads(uuid, integer, integer) from anon;

revoke execute on function public.reset_lead_cycle_if_due() from public;
revoke execute on function public.reset_lead_cycle_if_due() from authenticated;
revoke execute on function public.reset_lead_cycle_if_due() from anon;

-- update_org_name FICA acessivel pra authenticated — eh a interface legitima
-- pro user renomear sua org (validacao interna garante limite e ownership).
-- NAO revogamos dela.

-- Triggers das migrations 031 e 032 (enforce_email_config_limit,
-- enforce_whatsapp_instance_limit, etc) rodam internamente pelo trigger
-- system — usuario nao chama diretamente. Mas por defesa em profundidade:
revoke execute on function public.enforce_email_config_limit() from public;
revoke execute on function public.enforce_whatsapp_instance_limit() from public;
revoke execute on function public.trigger_grace_warnings() from public;
revoke execute on function public.trigger_grace_warnings() from authenticated;
revoke execute on function public.trigger_grace_warnings() from anon;
