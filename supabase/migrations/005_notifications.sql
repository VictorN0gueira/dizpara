-- Tabela de notificações por org
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations(id) on delete cascade,
  title       text not null,
  body        text not null,
  type        text not null default 'info', -- info | success | warning | error
  read        boolean not null default false,
  link        text,
  metadata    jsonb,
  created_at  timestamptz not null default now()
);

alter table public.notifications enable row level security;

create policy "isolamento_org" on public.notifications
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create index if not exists notifications_org_unread
  on public.notifications(org_id, created_at desc)
  where not read;

-- Habilitar REPLICA IDENTITY FULL para que o Realtime envie o payload completo
-- em eventos UPDATE das tabelas usadas no CampaignDetail
alter table public.campaign_recipients replica identity full;
alter table public.campaigns replica identity full;

-- Publicar tabelas no canal Realtime
alter publication supabase_realtime add table public.notifications;
alter publication supabase_realtime add table public.campaign_recipients;
alter publication supabase_realtime add table public.campaigns;
