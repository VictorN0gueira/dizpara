-- ============================================================
-- DizPara — Migration inicial
-- ============================================================

-- Extensões necessárias
create extension if not exists "pgcrypto";
create extension if not exists "pg_net";

-- ============================================================
-- ORGANIZATIONS (root do tenant)
-- ============================================================
create table public.organizations (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  slug         text unique not null,
  plan         text not null default 'basico' check (plan in ('basico', 'profissional', 'elite')),
  leads_used   integer not null default 0,
  leads_limit  integer not null default 500,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ============================================================
-- PROFILES (1:1 auth.users, N:1 organizations)
-- ============================================================
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  name        text not null default '',
  role        text not null default 'owner' check (role in ('owner', 'admin', 'member')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ============================================================
-- SUBSCRIPTIONS (Stripe)
-- ============================================================
create table public.subscriptions (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null references public.organizations(id) on delete cascade,
  stripe_customer_id     text unique,
  stripe_subscription_id text unique,
  status                 text not null default 'trialing',
  plan                   text not null default 'basico',
  current_period_end     timestamptz,
  cancel_at_period_end   boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

-- ============================================================
-- EMAIL CONFIGS
-- ============================================================
create table public.email_configs (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.organizations(id) on delete cascade,
  name                 text not null,
  provider             text not null default 'smtp' check (provider in ('smtp', 'gmail')),
  smtp_host            text,
  smtp_port            integer,
  smtp_user            text,
  smtp_password        text,
  from_name            text not null default '',
  from_email           text not null default '',
  gmail_refresh_token  text,
  is_verified          boolean not null default false,
  created_at           timestamptz not null default now()
);

-- ============================================================
-- WHATSAPP INSTANCES (Evolution API)
-- ============================================================
create table public.whatsapp_instances (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  instance_name  text not null,
  phone_number   text,
  status         text not null default 'disconnected'
                 check (status in ('disconnected', 'qr_pending', 'connected', 'error')),
  evolution_url  text not null,
  evolution_key  text not null,
  qr_code        text,
  connected_at   timestamptz,
  created_at     timestamptz not null default now()
);

-- ============================================================
-- LEADS
-- ============================================================
create table public.leads (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations(id) on delete cascade,
  name       text not null,
  email      text,
  phone      text,
  category   text,
  address    text,
  city       text,
  state      text,
  website    text,
  rating     numeric(2, 1),
  source     text not null default 'google_maps',
  source_id  text,
  tags       text[] not null default '{}',
  status     text not null default 'novo'
             check (status in ('novo', 'em_contato', 'convertido', 'descartado')),
  created_at timestamptz not null default now()
);

create unique index leads_org_source_dedup
  on public.leads(org_id, source, source_id)
  where source_id is not null;

create index leads_org_created_idx on public.leads(org_id, created_at desc);
create index leads_org_status_idx on public.leads(org_id, status);

-- ============================================================
-- CAMPAIGNS
-- ============================================================
create table public.campaigns (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations(id) on delete cascade,
  name                  text not null,
  channel               text not null check (channel in ('email', 'whatsapp')),
  status                text not null default 'rascunho'
                        check (status in ('rascunho', 'agendada', 'enviando', 'concluida', 'pausada', 'erro')),
  subject               text,
  body_html             text,
  body_text             text,
  email_config_id       uuid references public.email_configs(id) on delete set null,
  whatsapp_instance_id  uuid references public.whatsapp_instances(id) on delete set null,
  scheduled_at          timestamptz,
  started_at            timestamptz,
  completed_at          timestamptz,
  total_recipients      integer not null default 0,
  sent_count            integer not null default 0,
  failed_count          integer not null default 0,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index campaigns_org_created_idx on public.campaigns(org_id, created_at desc);
create index campaigns_org_status_idx on public.campaigns(org_id, status);

-- ============================================================
-- CAMPAIGN RECIPIENTS
-- ============================================================
create table public.campaign_recipients (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  lead_id     uuid not null references public.leads(id) on delete cascade,
  status      text not null default 'pendente'
              check (status in ('pendente', 'enviado', 'falhou', 'abriu', 'clicou')),
  sent_at     timestamptz,
  error_msg   text,
  created_at  timestamptz not null default now()
);

create unique index campaign_recipients_dedup
  on public.campaign_recipients(campaign_id, lead_id);

create index campaign_recipients_campaign_status_idx
  on public.campaign_recipients(campaign_id, status);

-- ============================================================
-- CAMPAIGN LOGS
-- ============================================================
create table public.campaign_logs (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  level       text not null default 'info' check (level in ('info', 'warn', 'error')),
  message     text not null,
  metadata    jsonb,
  created_at  timestamptz not null default now()
);

create index campaign_logs_campaign_idx on public.campaign_logs(campaign_id, created_at desc);

-- ============================================================
-- RLS — Helper function
-- ============================================================
create or replace function public.my_org_id()
returns uuid
language sql stable security definer
as $$
  select org_id from public.profiles where id = auth.uid()
$$;

-- ============================================================
-- RLS — Enable + Policies
-- ============================================================

-- organizations
alter table public.organizations enable row level security;
create policy "org_isolation" on public.organizations
  for all using (id = public.my_org_id())
  with check (id = public.my_org_id());

-- profiles
alter table public.profiles enable row level security;
create policy "profile_isolation" on public.profiles
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- subscriptions
alter table public.subscriptions enable row level security;
create policy "subscription_isolation" on public.subscriptions
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- email_configs
alter table public.email_configs enable row level security;
create policy "email_config_isolation" on public.email_configs
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- whatsapp_instances
alter table public.whatsapp_instances enable row level security;
create policy "whatsapp_isolation" on public.whatsapp_instances
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- leads
alter table public.leads enable row level security;
create policy "leads_isolation" on public.leads
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- campaigns
alter table public.campaigns enable row level security;
create policy "campaigns_isolation" on public.campaigns
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- campaign_recipients
alter table public.campaign_recipients enable row level security;
create policy "recipients_isolation" on public.campaign_recipients
  for all using (
    exists (
      select 1 from public.campaigns c
      where c.id = campaign_id and c.org_id = public.my_org_id()
    )
  );

-- campaign_logs
alter table public.campaign_logs enable row level security;
create policy "logs_isolation" on public.campaign_logs
  for all using (org_id = public.my_org_id());

-- ============================================================
-- TRIGGERS — touch_updated_at
-- ============================================================
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger organizations_updated_at
  before update on public.organizations
  for each row execute function public.touch_updated_at();

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

create trigger subscriptions_updated_at
  before update on public.subscriptions
  for each row execute function public.touch_updated_at();

create trigger campaigns_updated_at
  before update on public.campaigns
  for each row execute function public.touch_updated_at();

-- ============================================================
-- TRIGGER — campaigns_update_counts
-- Mantém sent_count/failed_count sincronizados via trigger
-- ============================================================
create or replace function public.campaigns_update_counts()
returns trigger language plpgsql security definer as $$
begin
  if TG_OP = 'UPDATE' and old.status != new.status then
    update public.campaigns
    set
      sent_count = (
        select count(*) from public.campaign_recipients
        where campaign_id = new.campaign_id and status = 'enviado'
      ),
      failed_count = (
        select count(*) from public.campaign_recipients
        where campaign_id = new.campaign_id and status = 'falhou'
      )
    where id = new.campaign_id;
  end if;
  return new;
end;
$$;

create trigger campaign_recipients_counts
  after update on public.campaign_recipients
  for each row execute function public.campaigns_update_counts();

-- ============================================================
-- TRIGGER — handle_new_user
-- Cria org + profile automaticamente ao signup
-- ============================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
declare
  v_org_id uuid;
  v_company text;
  v_name text;
  v_slug text;
begin
  v_name    := coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1));
  v_company := coalesce(new.raw_user_meta_data->>'company', v_name || ' Empresa');
  v_slug    := lower(regexp_replace(v_company, '[^a-zA-Z0-9]', '-', 'g')) || '-' || substring(gen_random_uuid()::text, 1, 6);

  insert into public.organizations (name, slug, plan, leads_limit)
  values (v_company, v_slug, 'basico', 500)
  returning id into v_org_id;

  insert into public.profiles (id, org_id, name, role)
  values (new.id, v_org_id, v_name, 'owner');

  insert into public.subscriptions (org_id, status, plan)
  values (v_org_id, 'trialing', 'basico');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
