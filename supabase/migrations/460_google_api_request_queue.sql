-- Migration 460 — Fila/trabalhador para chamadas à API do Google (Places New
-- Text Search + Geocoding), Fase 1 do design de resiliência multi-tenant.
--
-- Achado real em produção (2026-09-02): a Places API (New) devolve, de forma
-- intermitente (~5% das chamadas em rajada, medido ao vivo repetindo a mesma
-- chamada 20x sem pausa), um 403 PERMISSION_DENIED genérico que não é
-- bloqueio real — a mesma chamada, minutos depois, funciona normalmente (não
-- é API antiga, não é billing, não é chave inválida, não é cota diária/por-
-- minuto esgotada — uso real medido em 1-2% dos tetos visíveis no Console).
-- Cada busca de usuário dispara até ~15-30 chamadas em sequência rápida
-- (expansão automática de região + paginação), e sendo um SaaS multi-tenant,
-- múltiplas orgs podem disparar isso ao mesmo tempo sem nenhuma coordenação
-- entre elas hoje.
--
-- Fix: centraliza toda chamada real ao Google (search_text + geocode) numa
-- fila, processada por um único trabalhador que espaça as chamadas reais —
-- nunca mais rajadas descoordenadas de múltiplas orgs ao mesmo tempo. Reusa
-- padrões já provados em produção: captura atômica FOR UPDATE SKIP LOCKED
-- (claim_pending_flow_runs, migration 391), cron heartbeat via Vault
-- (resume-delayed-flows, migration 226), rate limiter atômico já existente
-- (check_rate_limit, migration 116 — sem precisar de migration nova pra ele).
--
-- Ver docs/superpowers/specs/2026-09-02-google-api-queue-design.md.

create table public.google_api_request_queue (
  id uuid primary key default gen_random_uuid(),
  request_type text not null check (request_type in ('search_text', 'geocode')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  priority smallint not null default 0,
  attempts int not null default 0,
  max_attempts int not null default 3,
  next_attempt_at timestamptz,
  result jsonb,
  error text,
  org_id uuid,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz
);

create index google_api_request_queue_claim_idx
  on public.google_api_request_queue (status, priority desc, created_at)
  where status = 'pending';

alter table public.google_api_request_queue enable row level security;
revoke all on public.google_api_request_queue from anon, authenticated, public;
grant all on public.google_api_request_queue to service_role;

-- Captura atômica — mesmo padrão de claim_pending_flow_runs (migration 391).
-- Filtra também next_attempt_at pra respeitar o backoff de retries que
-- voltaram pra 'pending' em vez de irem direto pra 'failed'.
create or replace function public.claim_google_api_requests(p_batch_size int default 10)
returns setof public.google_api_request_queue
language sql
security definer
set search_path = public
as $$
  update public.google_api_request_queue
  set status = 'processing', claimed_at = now()
  where id in (
    select id from public.google_api_request_queue
    where status = 'pending'
      and (next_attempt_at is null or next_attempt_at <= now())
    order by priority desc, created_at asc
    limit p_batch_size
    for update skip locked
  )
  returning *;
$$;

revoke all on function public.claim_google_api_requests(int) from public;
grant execute on function public.claim_google_api_requests(int) to service_role;

-- Limpeza: linhas concluídas/falhadas há mais de 7 dias não precisam ficar
-- (mesmo padrão de retenção de dizpara-rate-limit-cleanup, migration 118).
select cron.schedule(
  'dizpara-google-api-queue-cleanup',
  '0 4 * * *',
  $$ delete from public.google_api_request_queue where status in ('done', 'failed') and completed_at < now() - interval '7 days'; $$
);

-- Heartbeat: rede de segurança a cada 1 minuto, caso a cadeia de
-- auto-reagendamento do trabalhador pare por qualquer motivo e sobrem linhas
-- pendentes sem ninguém processando (mesmo padrão de resume-delayed-flows,
-- migration 226).
select cron.schedule(
  'dizpara-google-api-queue-heartbeat',
  '* * * * *',
  $cron$
  with cfg as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'storage_supabase_url' limit 1) as url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'internal_function_token' limit 1) as token
  )
  select net.http_post(
    url := cfg.url || '/functions/v1/process-google-api-queue',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', cfg.token)
  )
  from cfg
  where cfg.url is not null
    and cfg.token is not null
    and exists (
      select 1 from public.google_api_request_queue where status = 'pending'
    )
  $cron$
);
