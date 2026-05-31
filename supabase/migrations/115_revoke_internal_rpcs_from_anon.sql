-- SECURITY (defesa em profundidade): RPCs internas SECURITY DEFINER que escaparam do
-- default do Postgres e estavam executáveis por anon (sem login). São chamadas apenas
-- por edge functions (service_role) ou triggers — nunca pelo frontend nem por anon.
-- Sem ownership real, anon poderia: vazar status de assinatura por org_id, inflar
-- métricas de campanha, interferir em locks de processamento de leads.
--
-- Revogamos de anon + public e re-garantimos a service_role explicitamente (que é
-- quem legitimamente chama via edge function). NÃO mexemos em my_org_id (usado no RLS,
-- precisa de PUBLIC) nem em trigger functions.

revoke execute on function public.check_subscription_active(uuid) from anon, public;
revoke execute on function public.deduct_extra_leads(uuid, integer) from anon, public;
revoke execute on function public.increment_ai_quota(uuid) from anon, public;
revoke execute on function public.acquire_lead_processing_lock(uuid, uuid, timestamptz) from anon, public;
revoke execute on function public.release_lead_processing_lock(uuid) from anon, public;
revoke execute on function public.claim_campaign_recipients(uuid, integer) from anon, public;
revoke execute on function public.check_webhook_rate_limit(uuid, integer, integer) from anon, public;
revoke execute on function public.increment_campaign_open(uuid) from anon, public;
revoke execute on function public.increment_campaign_click(uuid) from anon, public;
revoke execute on function public.increment_lead_score(uuid, integer, text) from anon, public;
revoke execute on function public.get_instance_sent_today(uuid, uuid, date) from anon, public;

grant execute on function public.check_subscription_active(uuid) to service_role;
grant execute on function public.deduct_extra_leads(uuid, integer) to service_role;
grant execute on function public.increment_ai_quota(uuid) to service_role;
grant execute on function public.acquire_lead_processing_lock(uuid, uuid, timestamptz) to service_role;
grant execute on function public.release_lead_processing_lock(uuid) to service_role;
grant execute on function public.claim_campaign_recipients(uuid, integer) to service_role;
grant execute on function public.check_webhook_rate_limit(uuid, integer, integer) to service_role;
grant execute on function public.increment_campaign_open(uuid) to service_role;
grant execute on function public.increment_campaign_click(uuid) to service_role;
grant execute on function public.increment_lead_score(uuid, integer, text) to service_role;
grant execute on function public.get_instance_sent_today(uuid, uuid, date) to service_role;
