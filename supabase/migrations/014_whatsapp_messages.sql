-- Migration 014: Mensagens WhatsApp (inbox/bate-papo)
create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  instance_id uuid references public.whatsapp_instances(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  phone text not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  body text not null default '',
  media_url text default null,
  media_type text default null,
  status text not null default 'delivered' check (status in ('pending', 'delivered', 'read', 'failed')),
  external_id text default null,
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.whatsapp_messages enable row level security;

create policy "isolamento_org_wa_messages" on public.whatsapp_messages
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

create index if not exists idx_wa_messages_org_phone on public.whatsapp_messages(org_id, phone, sent_at desc);
create index if not exists idx_wa_messages_lead on public.whatsapp_messages(lead_id, sent_at desc);
