-- Lead Scoring + Priorização com IA.
-- Cada lead recebe automaticamente um score 0-100 baseado em sinais que
-- já capturamos (rating Google, presença de email/telefone/site, idade
-- de domínio via RDAP, categoria, completude). Recalcula sozinho via
-- trigger quando dados relevantes mudam.

-- 1. Colunas em leads
alter table public.leads
  add column if not exists lead_score smallint check (lead_score >= 0 and lead_score <= 100),
  add column if not exists score_factors jsonb,
  add column if not exists score_updated_at timestamptz;

create index if not exists leads_score_idx on public.leads(org_id, lead_score desc nulls last);

-- 2. Config por org (keywords + sensibilidade)
create table if not exists public.lead_scoring_config (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  category_keywords text[] not null default '{}',
  priority_tags     text[] not null default '{vip}',
  sensitivity       text   not null default 'equilibrado'
    check (sensitivity in ('conservador', 'equilibrado', 'agressivo')),
  updated_at        timestamptz not null default now()
);
alter table public.lead_scoring_config enable row level security;
drop policy if exists "scoring_config_isolation" on public.lead_scoring_config;
create policy "scoring_config_isolation" on public.lead_scoring_config
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- 3. RPC: calcula score de UM lead (idempotente)
create or replace function public.calculate_lead_score(p_lead_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead record;
  v_org_id uuid;
  v_keywords text[];
  v_priority_tags text[];
  v_sensitivity text;
  v_score int := 50;
  v_factors jsonb := '[]'::jsonb;
  v_keyword text;
  v_keyword_hits int := 0;
  v_sensitivity_mult numeric;
begin
  select id, org_id, name, email, email_source, phone, website, rating,
         category, tags, photo_url, address, city, state
  into v_lead
  from public.leads
  where id = p_lead_id;
  if not found then
    raise exception 'Lead não encontrado: %', p_lead_id;
  end if;
  v_org_id := v_lead.org_id;

  -- Lê config da org (com defaults se não existir)
  select category_keywords, priority_tags, sensitivity
  into v_keywords, v_priority_tags, v_sensitivity
  from public.lead_scoring_config
  where org_id = v_org_id;
  if not found then
    v_keywords := '{}'::text[];
    v_priority_tags := '{vip}'::text[];
    v_sensitivity := 'equilibrado';
  end if;

  -- ── Rating Google ────────────────────────────────────────────────
  if v_lead.rating is not null then
    if v_lead.rating >= 4.5 then
      v_score := v_score + 15;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_excellent', 'delta', 15);
    elsif v_lead.rating >= 4.0 then
      v_score := v_score + 10;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_good', 'delta', 10);
    elsif v_lead.rating >= 3.0 then
      v_score := v_score + 3;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_average', 'delta', 3);
    elsif v_lead.rating < 3.0 then
      v_score := v_score - 5;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_low', 'delta', -5);
    end if;
  end if;

  -- ── Email ─────────────────────────────────────────────────────────
  if v_lead.email is not null and v_lead.email <> '' then
    v_score := v_score + 10;
    v_factors := v_factors || jsonb_build_object('factor', 'has_email', 'delta', 10);
    if v_lead.email_source = 'manual' then
      v_score := v_score + 5;
      v_factors := v_factors || jsonb_build_object('factor', 'email_manual', 'delta', 5);
    elsif v_lead.email_source = 'rdap' then
      v_score := v_score + 2;
      v_factors := v_factors || jsonb_build_object('factor', 'email_rdap', 'delta', 2);
    end if;
  end if;

  -- ── Telefone ──────────────────────────────────────────────────────
  if v_lead.phone is not null and v_lead.phone <> '' then
    v_score := v_score + 5;
    v_factors := v_factors || jsonb_build_object('factor', 'has_phone', 'delta', 5);
  end if;

  -- ── Website ───────────────────────────────────────────────────────
  if v_lead.website is not null and v_lead.website <> '' then
    if v_lead.website ~* '\.(com|org|net)\.br' then
      v_score := v_score + 10;
      v_factors := v_factors || jsonb_build_object('factor', 'website_br', 'delta', 10);
    else
      v_score := v_score + 5;
      v_factors := v_factors || jsonb_build_object('factor', 'website_other', 'delta', 5);
    end if;
  end if;

  -- ── Foto ──────────────────────────────────────────────────────────
  if v_lead.photo_url is not null and v_lead.photo_url <> '' then
    v_score := v_score + 3;
    v_factors := v_factors || jsonb_build_object('factor', 'has_photo', 'delta', 3);
  end if;

  -- ── Endereço completo ─────────────────────────────────────────────
  if v_lead.address is not null and v_lead.address <> '' and
     v_lead.city is not null and v_lead.city <> '' and
     v_lead.state is not null and v_lead.state <> '' then
    v_score := v_score + 5;
    v_factors := v_factors || jsonb_build_object('factor', 'address_complete', 'delta', 5);
  end if;

  -- ── Keywords da categoria ────────────────────────────────────────
  -- Match em category + name (case-insensitive). Cap em +20 (2 hits).
  if array_length(v_keywords, 1) > 0 then
    foreach v_keyword in array v_keywords loop
      if v_keyword <> '' and
         lower(coalesce(v_lead.category, '') || ' ' || coalesce(v_lead.name, ''))
         like '%' || lower(v_keyword) || '%' then
        v_keyword_hits := v_keyword_hits + 1;
      end if;
    end loop;
    if v_keyword_hits > 0 then
      declare v_kw_delta int := least(v_keyword_hits * 10, 20);
      begin
        v_score := v_score + v_kw_delta;
        v_factors := v_factors || jsonb_build_object(
          'factor', 'category_match', 'delta', v_kw_delta, 'count', v_keyword_hits
        );
      end;
    end if;
  end if;

  -- ── Tag de prioridade ─────────────────────────────────────────────
  if v_priority_tags && v_lead.tags then
    v_score := v_score + 20;
    v_factors := v_factors || jsonb_build_object('factor', 'priority_tag', 'delta', 20);
  end if;

  -- ── Penalidades ───────────────────────────────────────────────────
  if v_lead.name is not null and
     v_lead.name ~* '^(estabelecimento|comércio|comercio|loja|empresa|servi[çc]os?)$' then
    v_score := v_score - 10;
    v_factors := v_factors || jsonb_build_object('factor', 'name_generic', 'delta', -10);
  end if;
  if (v_lead.email is null or v_lead.email = '') and
     (v_lead.phone is null or v_lead.phone = '') then
    v_score := v_score - 15;
    v_factors := v_factors || jsonb_build_object('factor', 'no_contact', 'delta', -15);
  end if;

  -- ── Sensibilidade: estica/comprime a distância do neutro (50) ────
  v_sensitivity_mult := case v_sensitivity
    when 'conservador' then 0.7
    when 'agressivo'   then 1.3
    else 1.0
  end;
  v_score := 50 + round((v_score - 50) * v_sensitivity_mult);

  -- ── Cap 0-100 ─────────────────────────────────────────────────────
  v_score := greatest(0, least(100, v_score));

  update public.leads
  set lead_score        = v_score,
      score_factors     = v_factors,
      score_updated_at  = now()
  where id = p_lead_id;

  return v_score;
end;
$$;
-- Primitiva interna: só service_role (Edge Functions) e o trigger (SECURITY
-- DEFINER) chamam. NÃO exposta a 'authenticated' — senão um user poderia
-- recalcular score de lead de outra org via rpc(). O frontend usa apenas
-- recalculate_all_lead_scores(), que valida my_org_id().
revoke all on function public.calculate_lead_score(uuid) from public, anon, authenticated;
grant execute on function public.calculate_lead_score(uuid) to service_role;

-- 4. RPC bulk: recalcula todos os leads da org do caller
create or replace function public.recalculate_all_lead_scores()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid := public.my_org_id();
  v_count int := 0;
  v_lead_id uuid;
begin
  if v_org_id is null then
    raise exception 'Sem organização ativa';
  end if;
  for v_lead_id in
    select id from public.leads where org_id = v_org_id
  loop
    perform public.calculate_lead_score(v_lead_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.recalculate_all_lead_scores() from public, anon;
grant execute on function public.recalculate_all_lead_scores() to authenticated;

-- 4b. RPC de agregação: estatísticas de score da org.
--     Evita trazer todas as rows pro frontend (Supabase corta em 1000 →
--     média/distribuição erradas em orgs grandes). Agrega no banco.
create or replace function public.lead_score_stats()
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'total', count(lead_score),
    'avg',   coalesce(round(avg(lead_score)), 0),
    'hot',   count(*) filter (where lead_score >= 71),
    'warm',  count(*) filter (where lead_score >= 41 and lead_score <= 70),
    'cold',  count(*) filter (where lead_score is not null and lead_score < 41)
  )
  from public.leads
  where org_id = public.my_org_id();
$$;
revoke all on function public.lead_score_stats() from public, anon;
grant execute on function public.lead_score_stats() to authenticated;

-- 5. Trigger: recalcula automaticamente quando campos relevantes mudam.
--    Anti-loop: o UPDATE final dentro de calculate_lead_score MEXE em
--    lead_score/score_factors/score_updated_at — esses NÃO estão na
--    lista de OF do trigger, então não dispara recursão.
create or replace function public.trg_recalc_lead_score()
returns trigger
language plpgsql
security definer
as $$
begin
  perform public.calculate_lead_score(NEW.id);
  return null; -- AFTER trigger, return value é ignorado
end;
$$;

drop trigger if exists leads_score_on_change on public.leads;
create trigger leads_score_on_change
  after insert or update of
    email, email_source, phone, website, rating,
    category, tags, photo_url, address, city, state, name
  on public.leads
  for each row
  execute function public.trg_recalc_lead_score();

-- 6. Backfill: calcula score de todos os leads existentes UMA vez
do $$
declare
  v_lead_id uuid;
begin
  for v_lead_id in select id from public.leads where lead_score is null loop
    perform public.calculate_lead_score(v_lead_id);
  end loop;
end $$;
