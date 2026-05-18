-- Migration 010: Configurações anti-ban e horário de funcionamento para campanhas
-- Aplicar manualmente no Supabase Dashboard → SQL Editor

-- Velocidade de envio: lento (~2 min/msg), medio (~30s/msg), rapido (~10s/msg)
alter table public.campaigns
  add column if not exists send_speed text default 'medio'
    check (send_speed in ('lento', 'medio', 'rapido'));

-- Limite diário de mensagens (null = sem limite)
alter table public.campaigns
  add column if not exists daily_limit integer default null
    check (daily_limit is null or daily_limit > 0);

-- Intervalo aleatório adicional entre envios (anti-spam)
alter table public.campaigns
  add column if not exists random_interval boolean default false;

-- Horário de início do funcionamento (ex: '08:00')
alter table public.campaigns
  add column if not exists work_hours_start text default null;

-- Horário de encerramento do funcionamento (ex: '20:00')
alter table public.campaigns
  add column if not exists work_hours_end text default null;

-- Data/hora de encerramento automático da campanha
alter table public.campaigns
  add column if not exists end_at timestamptz default null;

-- Contador de quantas mensagens foram enviadas hoje (resetado diariamente pelo scheduler)
alter table public.campaigns
  add column if not exists sent_today integer default 0;
