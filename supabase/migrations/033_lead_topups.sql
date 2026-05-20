-- Migration 033 — Pacotes extras de leads (top-ups) + reset de preços
--
-- Mudancas:
-- 1. Inicial R$75 -> R$85 (mesma quantidade de leads, 2500)
-- 2. Pro R$237 -> R$267 (mesma quantidade, 6000)
-- 3. Business sob consulta — preco/limite definidos manualmente pelo admin
-- 4. Pacotes extras one-time:
--    - 1.000 leads por R$29 (R$0,029/lead)
--    - 5.000 leads por R$119 (R$0,024/lead)
--    - 10.000 leads por R$199 (R$0,020/lead)
--    Validos APENAS no ciclo atual (resetam junto com leads_cycle_start).
--
-- Implementacao: coluna extra_leads em organizations. A propriedade
-- "leads efetivos" = leads_limit + extra_leads.
-- Quando o ciclo reseta (4_leads_cycle.sql cuida disso), extra_leads
-- vai pra zero pra evitar acumular pacotes indefinidamente.

-- ============================================================
-- 1. Coluna extra_leads em organizations
-- ============================================================
alter table public.organizations
  add column if not exists extra_leads integer not null default 0
    check (extra_leads >= 0);

-- ============================================================
-- 2. Reset de extra_leads junto com o ciclo de leads_used
-- ============================================================
-- A funcao reset_org_leads_cycle ja existe (migration 004). Vamos
-- atualizar pra incluir o reset do extra_leads no mesmo ciclo.
-- Se a funcao for editada manualmente depois, manter este comportamento.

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
    select id, leads_cycle_start, extra_leads
    from public.organizations
    where leads_cycle_start is not null
      and leads_cycle_start + interval '30 days' <= now()
  loop
    update public.organizations
    set
      leads_used = 0,
      leads_cycle_start = now(),
      extra_leads = 0  -- top-ups expiram com o ciclo
    where id = v_org.id;
  end loop;
end;
$$;

grant execute on function public.reset_lead_cycle_if_due() to service_role;

-- ============================================================
-- 3. RPC pra creditar pacote extra (chamado pelo stripe-webhook)
-- ============================================================
-- Atomico — usa lock pra serializar contra outros adds simultaneos.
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
begin
  if p_amount <= 0 or p_amount > 100000 then
    raise exception 'Quantidade invalida: %', p_amount
      using errcode = 'check_violation';
  end if;

  -- Lock pessimista da org pra evitar race
  perform 1 from public.organizations where id = p_org_id for update;

  update public.organizations
  set extra_leads = extra_leads + p_amount
  where id = p_org_id
  returning extra_leads into v_new_total;

  if v_new_total is null then
    raise exception 'Org nao encontrada: %', p_org_id
      using errcode = 'foreign_key_violation';
  end if;

  -- Log no audit (se p_stripe_session_id veio, marca a origem)
  insert into public.admin_audit_log (admin_id, action, target_org_id, metadata)
  values (
    null,  -- system action, nao um admin humano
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
-- 4. Atualizar valores default em organizations (pra novos signups)
-- ============================================================
-- Mantem 2500 (Inicial) — quantidade nao muda, so o preco
-- Default ja eh 2500, nao precisa mudar.
