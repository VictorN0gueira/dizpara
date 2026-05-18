-- ── Grupos de Leads ───────────────────────────────────────────────────────────
create table if not exists public.lead_groups (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations(id) on delete cascade,
  name        text not null,
  description text,
  color       text not null default '#09C0E0',
  icon        text not null default 'UsersThree',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.lead_groups enable row level security;

create policy "isolamento_org" on public.lead_groups
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create trigger touch_lead_groups_updated_at
  before update on public.lead_groups
  for each row execute function public.touch_updated_at();

-- ── Membros do grupo ──────────────────────────────────────────────────────────
create table if not exists public.lead_group_members (
  id        uuid primary key default gen_random_uuid(),
  group_id  uuid not null references public.lead_groups(id) on delete cascade,
  lead_id   uuid not null references public.leads(id) on delete cascade,
  org_id    uuid not null references public.organizations(id) on delete cascade,
  added_at  timestamptz not null default now(),
  unique(group_id, lead_id)
);

alter table public.lead_group_members enable row level security;

create policy "isolamento_org" on public.lead_group_members
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create index if not exists idx_lgm_group_id on public.lead_group_members(group_id);
create index if not exists idx_lgm_lead_id  on public.lead_group_members(lead_id);
