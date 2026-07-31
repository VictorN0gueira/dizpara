-- Buscas de leads agendadas para executar no futuro
-- O cron job (configurado separadamente, fora desta migration por causa do service role key)
-- chama a Edge Function run-scheduled-searches a cada minuto

create table if not exists public.scheduled_searches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,

  -- Parâmetros da busca
  query text not null,
  location text not null,
  max_results int not null check (max_results > 0 and max_results <= 500),

  -- Quando executar
  scheduled_at timestamptz not null,

  -- Estado da execução
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'failed', 'canceled')),
  started_at timestamptz,
  completed_at timestamptz,
  error_msg text,

  -- Resultados (preenchidos após execução)
  inserted_count int not null default 0,
  skipped_count int not null default 0,
  api_calls_used int not null default 0,
  inserted_lead_ids uuid[] not null default '{}',

  -- Quando o usuário viu o relatório (para o badge "novo")
  viewed_at timestamptz,

  created_at timestamptz not null default now()
);

create index if not exists idx_scheduled_searches_org on public.scheduled_searches(org_id, created_at desc);
create index if not exists idx_scheduled_searches_due
  on public.scheduled_searches(scheduled_at)
  where status = 'pending';

alter table public.scheduled_searches enable row level security;

create policy "isolamento_org_scheduled_searches" on public.scheduled_searches
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- Realtime — para o frontend receber atualizações de status em tempo real
-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174 para o
-- caso que motivou — falha se a migration set for reaplicado).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'scheduled_searches'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.scheduled_searches;
  END IF;
END $$;
