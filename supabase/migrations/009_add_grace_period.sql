-- Adiciona coluna grace_period_end para controlar período de carência em caso de inadimplência
alter table public.subscriptions
  add column if not exists grace_period_end timestamptz default null;

-- Adiciona 'unpaid' como status válido (Stripe usa após esgotadas as retentativas)
alter table public.subscriptions
  drop constraint if exists subscriptions_status_check;

alter table public.subscriptions
  add constraint subscriptions_status_check
  check (status in ('active', 'trialing', 'past_due', 'canceled', 'incomplete', 'unpaid'));
