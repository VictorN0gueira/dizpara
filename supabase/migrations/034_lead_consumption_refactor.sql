-- Migration 034 — Refatoracao da logica de consumo/extras
--
-- MUDANCAS DE COMPORTAMENTO em relacao a 033:
--
-- 1) extra_leads NAO resetam mais no fim do ciclo. Ficam acumulados
--    enquanto o user nao gastar (saldo persistente).
--
-- 2) Ordem de consumo: PLANO PRIMEIRO, depois extras.
--    User comeca o mes com leads_used=0 (resetado) e usa o limite do
--    plano. So quando esgotar leads_used == leads_limit que extras
--    comecam a ser consumidos.
--
-- 3) Idempotencia no add_extra_leads: detecta se a mesma stripe_session_id
--    ja foi creditada e nao duplica (defesa contra retry de webhook).
--
-- 4) Novas RPCs atomicas reserve_leads + release_leads pra collect-leads
--    usar (substitui o UPDATE manual com .lte race-protection).

-- ============================================================
-- 1. Ajustar reset_lead_cycle_if_due — NAO toca em extra_leads
-- ============================================================
create or replace function public.reset_lead_cycle_if_due()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org record;
begin
  for v_org in
    select id, leads_cycle_start
    from public.organizations
    where leads_cycle_start is not null
      and leads_cycle_start + interval '30 days' <= now()
  loop
    update public.organizations
    set
      leads_used = 0,
      leads_cycle_start = now()
      -- NOTA: extra_leads NAO eh resetado — saldo acumula entre ciclos
    where id = v_org.id;
  end loop;
end;
$$;

grant execute on function public.reset_lead_cycle_if_due() to service_role;

-- ============================================================
-- 2. RPC: add_extra_leads com IDEMPOTENCIA por stripe_session_id
-- ============================================================
-- Stripe pode reentregar o webhook se nosso 200 demorar ou falhar.
-- Sem dedup, o user ganharia leads duplicados (bug de produto + perda
-- financeira pra nos). Solucao: tabela de eventos processados.

create table if not exists public.stripe_processed_events (
  event_key text primary key,  -- ex: 'topup:cs_XXXXX' (session_id) ou event.id
  processed_at timestamptz not null default now(),
  metadata jsonb
);

-- RLS: ninguem le esta tabela (so service_role via SECURITY DEFINER abaixo)
alter table public.stripe_processed_events enable row level security;
-- Sem policies = ninguem acessa via PostgREST. Service role bypassa RLS.

-- Sobrescreve add_extra_leads — agora retorna 0 se ja foi processado
create or replace function public.add_extra_leads(
  p_org_id uuid,
  p_amount integer,
  p_stripe_session_id text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_total integer;
  v_event_key text;
  v_already_processed boolean := false;
begin
  -- Validacao defensiva — defesa em profundidade (Stripe API ja limita)
  if p_amount <= 0 or p_amount > 100000 then
    raise exception 'Quantidade invalida: %', p_amount
      using errcode = 'check_violation';
  end if;

  -- Idempotencia: se session_id foi fornecido e ja processou, no-op
  if p_stripe_session_id is not null and length(p_stripe_session_id) > 0 then
    v_event_key := 'topup:' || p_stripe_session_id;

    -- Try-insert; se ja existe, marcamos como dup
    begin
      insert into public.stripe_processed_events (event_key, metadata)
      values (v_event_key, jsonb_build_object('org_id', p_org_id, 'amount', p_amount));
    exception when unique_violation then
      v_already_processed := true;
    end;

    if v_already_processed then
      -- Retorna o total atual sem creditar de novo
      select extra_leads into v_new_total from public.organizations where id = p_org_id;
      return coalesce(v_new_total, 0);
    end if;
  end if;

  -- Lock pessimista da org pra evitar race com outros credits/reservations
  perform 1 from public.organizations where id = p_org_id for update;

  update public.organizations
  set extra_leads = extra_leads + p_amount
  where id = p_org_id
  returning extra_leads into v_new_total;

  if v_new_total is null then
    raise exception 'Org nao encontrada: %', p_org_id
      using errcode = 'foreign_key_violation';
  end if;

  -- Audit (admin_id = null = sistema)
  insert into public.admin_audit_log (admin_id, action, target_org_id, metadata)
  values (
    null,
    'add_extra_leads',
    p_org_id,
    jsonb_build_object(
      'amount', p_amount,
      'stripe_session_id', p_stripe_session_id,
      'new_extra_total', v_new_total
    )
  );

  return v_new_total;
end;
$$;

grant execute on function public.add_extra_leads(uuid, integer, text) to service_role;

-- ============================================================
-- 3. RPC: reserve_leads — consome PLANO primeiro, depois extras
-- ============================================================
-- Atomica (FOR UPDATE) — previne race quando 2 capturas simultaneas
-- tentam consumir a mesma "ultima vaga".
--
-- Retorna jsonb com:
--   ok            : boolean
--   error         : string (se ok=false)
--   from_plan     : quanto foi consumido do plano
--   from_extras   : quanto foi consumido dos extras
--   leads_used    : leads_used apos a reserva (pra retrocompat com codigo atual)
--   extra_leads   : extras apos a reserva
--   reset_cycle   : se o ciclo foi resetado dentro da chamada (>= 30d)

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
begin
  if p_amount is null or p_amount <= 0 or p_amount > 500 then
    return jsonb_build_object('ok', false, 'error', 'amount fora do intervalo (1-500)');
  end if;

  -- Lock pessimista atomico
  select id, leads_used, leads_limit, extra_leads, leads_cycle_start
    into v_org
  from public.organizations
  where id = p_org_id
  for update;

  if v_org is null then
    return jsonb_build_object('ok', false, 'error', 'org nao encontrada');
  end if;

  -- Reset do ciclo se passou >= 30 dias (NAO toca em extra_leads)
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

  -- Consome PLANO primeiro, depois extras (ordem decidida pelo produto)
  v_from_plan   := least(p_amount, v_plan_avail);
  v_from_extras := p_amount - v_from_plan;

  update public.organizations
  set
    leads_used  = leads_used + v_from_plan,
    extra_leads = extra_leads - v_from_extras
  where id = p_org_id;

  return jsonb_build_object(
    'ok', true,
    'from_plan', v_from_plan,
    'from_extras', v_from_extras,
    'leads_used', v_org.leads_used + v_from_plan,
    'extra_leads', v_org.extra_leads - v_from_extras,
    'reset_cycle', v_reset_cycle
  );
end;
$$;

grant execute on function public.reserve_leads(uuid, integer) to service_role;

-- ============================================================
-- 4. RPC: release_leads — devolve em ORDEM INVERSA
-- ============================================================
-- Se reservamos consumindo plano + extras, devolver na inversa
-- (extras primeiro, pq foram consumidos por ultimo).
-- Recebemos os 2 valores separados pra precisao — collect-leads sabe
-- quanto reservou de cada e devolve o exato unused.

create or replace function public.release_leads(
  p_org_id uuid,
  p_from_plan integer,
  p_from_extras integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_from_plan < 0 or p_from_extras < 0 then
    raise exception 'release_leads: valores negativos invalidos';
  end if;

  if p_from_plan = 0 and p_from_extras = 0 then
    return;
  end if;

  -- Lock + update atomico
  update public.organizations
  set
    leads_used  = greatest(0, leads_used - p_from_plan),
    extra_leads = extra_leads + p_from_extras
  where id = p_org_id;
end;
$$;

grant execute on function public.release_leads(uuid, integer, integer) to service_role;
