-- Migration 470 — Endurecimento de segurança: fecha um padrão sistêmico de
-- RPCs sensíveis executáveis por `anon`/`authenticated` que nunca deveriam
-- estar acessíveis via REST (só service_role deveria chamá-las).
--
-- Causa raiz (achado da revisão de segurança de banco, 2026-09-04): este
-- projeto tem `ALTER DEFAULT PRIVILEGES` configurado no schema `public` de
-- um jeito em que toda função nova já nasce com EXECUTE concedido DIRETO
-- pra `anon`/`authenticated` (não via o pseudo-role PUBLIC). Isso significa
-- que `revoke execute ... from public;` (sem nomear anon/authenticated
-- explicitamente) é um NO-OP SILENCIOSO — várias migrations antigas
-- (112, 115, 460, 461, e a própria 468 que acabei de aplicar) escreveram
-- exatamente esse revoke incompleto, achando que tinham fechado o acesso.
--
-- Confirmado ao vivo via has_function_privilege() antes desta migration:
--   anon pode chamar claim_google_api_requests(int)      -- SEM LOGIN
--   authenticated pode chamar deduct_extra_leads(uuid,int) -- QUALQUER conta paga
--   anon pode chamar trigger_radar_scans()                -- SEM LOGIN
-- e mais 16 funções na mesma situação (lista abaixo).
--
-- Impacto real de cada uma, achado + confirmado nesta revisão:
--   - claim_google_api_requests: anon lê payload/org_id de buscas de
--     QUALQUER org (vaza nicho/cidade que um concorrente está prospectando)
--     e pode sequestrar a fila inteira (marca linhas como 'processing' sem
--     nunca completar, derrubando a busca de leads pra TODAS as orgs até o
--     reclaim de 2min da migration 461 — repetível em loop).
--   - deduct_extra_leads: qualquer conta autenticada (inclusive trial
--     recém-criado) pode zerar o saldo de leads extras COMPRADOS de
--     qualquer outra org, só sabendo/adivinhando o org_id — sabotagem
--     financeira direta, sem checagem de dono nenhuma na função.
--   - os trigger_*() (advance_sequence_steps, auto_resume_campaigns,
--     blog_post, create_campaign_occurrences, radar_scans,
--     resume_next_batch, cleanup_email_warnings): disparam ações que
--     deveriam rodar só no cron (custo real de Google Places/OpenAI,
--     throttle anti-ban de WhatsApp/e-mail) sob demanda, em qualquer
--     frequência, por qualquer visitante anônimo.
--   - increment_ai_quota / check_webhook_rate_limit: anon pode "gastar"
--     cota de IA ou manipular rate-limit de webhook de qualquer org.
--   - as demais (migration 115): authenticated pode ler/adulterar estado
--     interno de outras orgs (assinatura, score de lead, métricas de
--     campanha, locks de processamento, volume de envio diário).
--
-- Fix: revoga de PUBLIC, anon E authenticated nomeados explicitamente (não
-- confia no pseudo-role PUBLIC sozinho) em todas as 19 funções, e reafirma
-- GRANT EXECUTE só para service_role. Verificação ao vivo via
-- has_function_privilege() feita manualmente logo após aplicar.

-- ── RPCs internas de fila/cota que nunca deveriam ser chamadas via REST ──
revoke all on function public.claim_google_api_requests(integer) from public, anon, authenticated;
grant execute on function public.claim_google_api_requests(integer) to service_role;

revoke all on function public.deduct_extra_leads(uuid, integer) from public, anon, authenticated;
grant execute on function public.deduct_extra_leads(uuid, integer) to service_role;

revoke all on function public.increment_ai_quota(uuid, numeric) from public, anon, authenticated;
grant execute on function public.increment_ai_quota(uuid, numeric) to service_role;

revoke all on function public.check_webhook_rate_limit(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_webhook_rate_limit(uuid, text, integer, integer) to service_role;

revoke all on function public.check_subscription_active(uuid) from public, anon, authenticated;
grant execute on function public.check_subscription_active(uuid) to service_role;

revoke all on function public.acquire_lead_processing_lock(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.acquire_lead_processing_lock(uuid, uuid, timestamptz) to service_role;

revoke all on function public.release_lead_processing_lock(uuid) from public, anon, authenticated;
grant execute on function public.release_lead_processing_lock(uuid) to service_role;

revoke all on function public.increment_campaign_open(uuid) from public, anon, authenticated;
grant execute on function public.increment_campaign_open(uuid) to service_role;

revoke all on function public.increment_campaign_click(uuid) from public, anon, authenticated;
grant execute on function public.increment_campaign_click(uuid) to service_role;

revoke all on function public.increment_lead_score(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.increment_lead_score(uuid, integer, text) to service_role;

revoke all on function public.get_instance_sent_today(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.get_instance_sent_today(uuid, uuid, date) to service_role;

-- ── Funções trigger_*() acionadas por cron — nunca deveriam ser chamáveis
--    via REST por ninguém além do service_role/pg_cron (que não passa por
--    REST, roda direto no Postgres) ──
revoke all on function public.trigger_advance_sequence_steps() from public, anon, authenticated;
grant execute on function public.trigger_advance_sequence_steps() to service_role;

revoke all on function public.trigger_auto_resume_campaigns() from public, anon, authenticated;
grant execute on function public.trigger_auto_resume_campaigns() to service_role;

revoke all on function public.trigger_blog_post() from public, anon, authenticated;
grant execute on function public.trigger_blog_post() to service_role;

revoke all on function public.trigger_create_campaign_occurrences() from public, anon, authenticated;
grant execute on function public.trigger_create_campaign_occurrences() to service_role;

revoke all on function public.trigger_radar_scans() from public, anon, authenticated;
grant execute on function public.trigger_radar_scans() to service_role;

revoke all on function public.trigger_resume_next_batch() from public, anon, authenticated;
grant execute on function public.trigger_resume_next_batch() to service_role;

revoke all on function public.trigger_cleanup_email_warnings() from public, anon, authenticated;
grant execute on function public.trigger_cleanup_email_warnings() to service_role;

-- trigger_generate_blog_post() é uma função ÓRFÃ: existe em produção mas
-- nunca foi commitada em nenhuma migration (drift confirmado via git log),
-- não está em nenhum cron.job ativo, e ainda lia o Vault secret
-- 'radar_cron_secret' que a migration 468 acabou de apagar. Remove de vez
-- em vez de só revogar o acesso — não serve pra nada hoje.
drop function if exists public.trigger_generate_blog_post();

-- ── Tabelas com RLS habilitado + zero políticas (deny-by-default já
--    ativo hoje, já que anon/authenticated não têm BYPASSRLS) mas com
--    GRANTs residuais que viram exposição real se uma política permissiva
--    for adicionada por engano no futuro, ou se o RLS for desabilitado por
--    engano numa migration futura. Mesmo padrão de blindagem já aplicado
--    corretamente em geocode_cache/place_details_cache (migration 399) e
--    google_api_request_queue (migration 460). ──
revoke all on table public._system_config from public, anon, authenticated;
revoke all on table public.ai_daily_quota from public, anon, authenticated;
revoke all on table public.asn_connectivity_checks from public, anon, authenticated;
revoke all on table public.auth_failed_attempts from public, anon, authenticated;
revoke all on table public.blog_subscribers from public, anon, authenticated;
revoke all on table public.data_subject_requests from public, anon, authenticated;
revoke all on table public.landing_leads from public, anon, authenticated;
revoke all on table public.lead_search_cache from public, anon, authenticated;
revoke all on table public.pending_storage_deletes from public, anon, authenticated;
revoke all on table public.rate_limit_counters from public, anon, authenticated;
revoke all on table public.stripe_processed_events from public, anon, authenticated;
revoke all on table public.subscription_refunds from public, anon, authenticated;

-- ── radar_monitors: as 4 policies "org" (migration 191) foram criadas sem
--    `TO authenticated` — hoje inofensivo só porque my_org_id() é NULL pra
--    anon e org_id é NOT NULL, mas é um efeito colateral, não uma
--    restrição de papel explícita. Alinha com o padrão de `leads`
--    (migration 139, TO authenticated em todas as policies). ──
alter policy radar_monitors_select on public.radar_monitors to authenticated;
alter policy radar_monitors_insert on public.radar_monitors to authenticated;
alter policy radar_monitors_update on public.radar_monitors to authenticated;
alter policy radar_monitors_delete on public.radar_monitors to authenticated;
alter policy radar_monitors_permission_insert on public.radar_monitors to authenticated;
alter policy radar_monitors_permission_update on public.radar_monitors to authenticated;
alter policy radar_monitors_permission_delete on public.radar_monitors to authenticated;
