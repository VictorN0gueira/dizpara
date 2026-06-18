-- Migration 200: tabela para solicitações de eliminação de dados (LGPD Art. 18, IV)
-- Usada pela Edge Function data-subject-request (endpoint público com confirmação por e-mail).

create table if not exists public.data_subject_requests (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  token         text not null unique,
  expires_at    timestamptz not null,
  processed     boolean not null default false,
  processed_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- Índice para lookup por token (GET de confirmação)
create index if not exists data_subject_requests_token_idx
  on public.data_subject_requests (token);

-- Índice para auditoria por e-mail
create index if not exists data_subject_requests_email_idx
  on public.data_subject_requests (email);

-- RLS: tabela só acessível via service_role (a Edge Function usa SERVICE_KEY).
-- Nenhum cliente autenticado ou anon deve ter acesso direto.
alter table public.data_subject_requests enable row level security;

-- Sem políticas para authenticated/anon: apenas service_role (bypassa RLS) acessa.

-- Limpeza automática de tokens expirados há mais de 30 dias (via pg_cron).
-- Mantém histórico recente para auditoria LGPD; remove stale entries.
select cron.schedule(
  'cleanup-data-subject-requests',
  '0 3 * * *',  -- todo dia às 03h00 UTC
  $$
    delete from public.data_subject_requests
    where expires_at < now() - interval '30 days';
  $$
);
