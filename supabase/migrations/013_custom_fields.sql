-- Migration 013: Campos personalizados de leads
create table if not exists public.lead_custom_field_definitions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  key text not null,
  field_type text not null check (field_type in ('text', 'number', 'date', 'boolean', 'select')),
  options jsonb default null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (org_id, key)
);

alter table public.lead_custom_field_definitions enable row level security;

create policy "isolamento_org_custom_fields" on public.lead_custom_field_definitions
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- Adicionar coluna de campos customizados na tabela de leads
alter table public.leads
  add column if not exists custom_fields jsonb not null default '{}';
