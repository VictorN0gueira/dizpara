-- Migration 469 — Ledger de reservas de cota de leads + reconciliação de
-- reservas órfãs (achado ALTO da revisão de segurança de 2026-09-04).
--
-- reserve_leads() (migration 034) já debita leads_used/extra_leads
-- atomicamente ANTES da busca real no Google, e collect-leads/index.ts
-- devolve o saldo não usado no fim (ou no catch, em caso de exceção). Mas
-- se o processo Deno for morto sem chance de rodar nem o fim normal nem o
-- catch — OOM kill, timeout de infra, ou um `docker compose restart` do
-- container de functions durante um deploy, exatamente entre a reserva e
-- a resposta final — NENHUM release roda. A cota fica debitada pra sempre,
-- sem nenhum rastro de que aconteceu, e sem nenhum job auditando isso (os
-- ~12 jobs de reclaim-por-idade já existentes no projeto — migrations 056,
-- 199, 201, 202, 204, 206, 207, 216, 221, 222, 361, 378, 461 — cobrem fila
-- de flows, campanhas e WhatsApp, mas nenhum cobre cota de leads).
--
-- Fix: um ledger append-only de cada reserva (settled_at NULL = ainda
-- aberta). collect-leads passa a marcar a linha como resolvida nos MESMOS
-- pontos onde já finaliza o refund em memória (fim normal + catch de
-- emergência) — settle_lead_reservation() é idempotente. Um cron a cada
-- 5min devolve automaticamente qualquer reserva aberta há mais de 15min
-- (generoso: o pior caso real de uma captura — apiCap=30, 90s por combo —
-- fica bem abaixo disso na prática, e o circuit breaker do primeiro erro
-- já interrompe cedo).

create table public.lead_reservations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  from_plan    integer not null check (from_plan >= 0),
  from_extras  integer not null check (from_extras >= 0),
  reserved_at  timestamptz not null default now(),
  settled_at   timestamptz
);

create index lead_reservations_open_idx
  on public.lead_reservations (reserved_at)
  where settled_at is null;

alter table public.lead_reservations enable row level security;
revoke all on public.lead_reservations from anon, authenticated, public;
grant all on public.lead_reservations to service_role;

-- reserve_leads() ganha uma 6a chave no jsonb de retorno: reservation_id.
-- Todo o resto da função permanece idêntico (mesma lógica de plano/extras/
-- reset de ciclo) — só insere a linha do ledger antes de retornar sucesso.
create or replace function public.reserve_leads(
  p_org_id uuid,
  p_amount integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org           record;
  v_now           timestamptz := now();
  v_plan_avail    integer;
  v_from_plan     integer;
  v_from_extras   integer;
  v_total_avail   integer;
  v_reset_cycle   boolean := false;
  v_reservation_id uuid;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 500 then
    return jsonb_build_object('ok', false, 'error', 'amount fora do intervalo (1-500)');
  end if;

  select id, leads_used, leads_limit, extra_leads, leads_cycle_start
    into v_org
  from public.organizations
  where id = p_org_id
  for update;

  if v_org is null then
    return jsonb_build_object('ok', false, 'error', 'org nao encontrada');
  end if;

  if v_org.leads_cycle_start is null then
    update public.organizations
    set leads_cycle_start = v_now
    where id = p_org_id;
    v_org.leads_cycle_start := v_now;
  elsif v_org.leads_cycle_start + interval '30 days' <= v_now then
    update public.organizations
    set leads_used = 0, leads_cycle_start = v_now
    where id = p_org_id;
    v_org.leads_used := 0;
    v_org.leads_cycle_start := v_now;
    v_reset_cycle := true;
  end if;

  v_plan_avail := greatest(0, v_org.leads_limit - v_org.leads_used);
  v_total_avail := v_plan_avail + v_org.extra_leads;

  if p_amount > v_total_avail then
    return jsonb_build_object(
      'ok', false,
      'error', 'cota insuficiente',
      'requested', p_amount,
      'available', v_total_avail,
      'plan_remaining', v_plan_avail,
      'extras_remaining', v_org.extra_leads
    );
  end if;

  v_from_plan   := least(p_amount, v_plan_avail);
  v_from_extras := p_amount - v_from_plan;

  update public.organizations
  set
    leads_used  = leads_used + v_from_plan,
    extra_leads = extra_leads - v_from_extras
  where id = p_org_id;

  insert into public.lead_reservations (org_id, from_plan, from_extras)
  values (p_org_id, v_from_plan, v_from_extras)
  returning id into v_reservation_id;

  return jsonb_build_object(
    'ok', true,
    'from_plan', v_from_plan,
    'from_extras', v_from_extras,
    'leads_used', v_org.leads_used + v_from_plan,
    'extra_leads', v_org.extra_leads - v_from_extras,
    'reset_cycle', v_reset_cycle,
    'reservation_id', v_reservation_id
  );
end;
$$;

-- Marca uma reserva como resolvida (idempotente — chamar 2x não tem efeito
-- colateral, já que só o release_leads() de fato move cota). collect-leads
-- chama isso nos mesmos pontos onde hoje seta refundSettled=true.
create or replace function public.settle_lead_reservation(p_reservation_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.lead_reservations
  set settled_at = now()
  where id = p_reservation_id and settled_at is null;
$$;

grant execute on function public.settle_lead_reservation(uuid) to service_role;

-- Reclaim: devolve automaticamente qualquer reserva aberta há mais de
-- 15 minutos (o processo que a criou quase certamente morreu sem liberar
-- o saldo) e marca como resolvida. Mesmo padrão de reclaim-por-idade já
-- usado ~12x neste projeto.
create or replace function public.reclaim_stale_lead_reservations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row record;
  v_count integer := 0;
begin
  for v_row in
    select id, org_id, from_plan, from_extras
    from public.lead_reservations
    where settled_at is null
      and reserved_at < now() - interval '15 minutes'
    for update skip locked
  loop
    perform public.release_leads(v_row.org_id, v_row.from_plan, v_row.from_extras);
    update public.lead_reservations set settled_at = now() where id = v_row.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

grant execute on function public.reclaim_stale_lead_reservations() to service_role;

select cron.schedule(
  'dizpara-reclaim-lead-reservations',
  '*/5 * * * *',
  $$ select public.reclaim_stale_lead_reservations(); $$
);

-- Limpeza: reservas resolvidas há mais de 30 dias não precisam ficar
-- (mesmo padrão de retenção de outras filas/logs do projeto).
select cron.schedule(
  'dizpara-lead-reservations-cleanup',
  '0 5 * * *',
  $$ delete from public.lead_reservations where settled_at is not null and settled_at < now() - interval '30 days'; $$
);
