-- Migration 012: Gatilhos de automação
create table if not exists public.triggers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  event_type text not null check (event_type in ('lead_created', 'lead_status_changed', 'scheduled')),
  conditions jsonb not null default '{}',
  action_type text not null check (action_type in ('send_whatsapp', 'send_email', 'add_tag', 'change_status')),
  action_payload jsonb not null default '{}',
  enabled boolean not null default true,
  last_run_at timestamptz default null,
  run_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.triggers enable row level security;

create policy "isolamento_org_triggers" on public.triggers
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create index if not exists idx_triggers_org_enabled on public.triggers(org_id, enabled);

create trigger touch_triggers_updated_at
  before update on public.triggers
  for each row execute function public.touch_updated_at();
