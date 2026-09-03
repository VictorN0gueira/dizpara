-- Migration 463 — RPC de saúde do pipeline de campanhas pro painel
-- /admin/sistema, mesmo padrão de admin_system_stats/admin_places_api_usage
-- (migration 431/433): SECURITY DEFINER + checagem interna de
-- is_platform_admin(), chamada direto do frontend com o JWT do usuário
-- (GRANT a "authenticated", não "service_role").
--
-- Não duplica a lógica de "run_at devido" de processScheduledTriggers (isso
-- vive só em TypeScript, avaliando o JSONB conditions) — reporta a contagem
-- de gatilhos agendados ELEGÍVEIS (mesmo filtro de claim_scheduled_triggers)
-- como proxy de volume, não o subconjunto exato "devido agora". Ver
-- docs/superpowers/specs/2026-09-03-campaign-pipeline-resilience-design.md.
create or replace function public.admin_campaign_pipeline_health()
returns table (
  scheduled_triggers_eligible bigint,
  scheduled_triggers_claimed bigint,
  flow_runs_pending_due bigint,
  flow_runs_running bigint,
  campaigns_due_next_batch bigint
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_platform_admin() then
    raise exception 'Acesso negado' using errcode = 'insufficient_privilege';
  end if;

  return query
  select
    (select count(*) from public.triggers where event_type = 'scheduled' and enabled = true and paused_by_admin = false),
    (select count(*) from public.triggers where scheduled_claimed_at is not null and scheduled_claimed_at > now() - interval '5 minutes'),
    (select count(*) from public.flow_automation_runs where status = 'pending' and resume_at <= now()),
    (select count(*) from public.flow_automation_runs where status = 'running'),
    (select count(*) from public.campaigns where status = 'enviando' and next_batch_at is not null and next_batch_at <= now());
end;
$$;

revoke all on function public.admin_campaign_pipeline_health() from public;
grant execute on function public.admin_campaign_pipeline_health() to authenticated;
