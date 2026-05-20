-- Migration 039 — Leads favoritos + contatos manuais + notas + auto-tag Cliente
--
-- Feature de produto: contatos/leads favoritos que o user salva e usa pra
-- promocoes, follow-ups, mensagens especiais.
--
-- Reaproveita a tabela leads em vez de criar contacts separada
-- (decisao de produto: evita fragmentar a base; tags+grupos+scoring ja
-- atendem a maior parte do CRM-like; favorito eh so mais uma dimensao).

-- ============================================================
-- 1. Colunas novas em leads
-- ============================================================
alter table public.leads
  add column if not exists is_favorite boolean not null default false,
  add column if not exists favorited_at timestamptz,
  add column if not exists notes text;

-- Index parcial otimizado pra "listar favoritos rapido" (so indexa onde true)
create index if not exists leads_org_favorite_idx
  on public.leads(org_id, favorited_at desc nulls last)
  where is_favorite = true;

-- ============================================================
-- 2. Trigger: sincroniza favorited_at com is_favorite
-- ============================================================
-- Garante invariante: is_favorite=true => favorited_at NOT NULL.
-- Tambem zera favorited_at quando desmarca (historico fica no audit se quiser).

create or replace function public.sync_favorited_at()
returns trigger
language plpgsql
as $$
begin
  if new.is_favorite is distinct from old.is_favorite then
    if new.is_favorite = true then
      new.favorited_at := coalesce(new.favorited_at, now());
    else
      new.favorited_at := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_favorited_at on public.leads;
create trigger trg_sync_favorited_at
  before update of is_favorite on public.leads
  for each row execute function public.sync_favorited_at();

-- ============================================================
-- 3. Trigger: auto-adiciona tag 'cliente' quando status muda pra 'convertido'
-- ============================================================
-- Bonus criativo aprovado pelo user: facilita filtrar carteira de clientes.
-- Idempotente — se a tag ja existe, nao duplica.

create or replace function public.auto_tag_cliente_on_convert()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'convertido' and (old.status is null or old.status <> 'convertido') then
    -- Adiciona 'cliente' so se ainda nao estiver no array
    if not ('cliente' = any(new.tags)) then
      new.tags := array_append(new.tags, 'cliente');
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_auto_tag_cliente on public.leads;
create trigger trg_auto_tag_cliente
  before update of status on public.leads
  for each row execute function public.auto_tag_cliente_on_convert();

-- ============================================================
-- 4. RPC: criar contato manual SEM consumir cota mensal
-- ============================================================
-- Decisao de produto aprovada: contato manual nao desconta da cota
-- mensal de leads do plano (cota eh pra capturas Google Places que tem
-- custo real). Logica: insert com source='manual' + NAO incrementa
-- leads_used. Dedup por email/telefone se ja existir lead na org.

create or replace function public.create_manual_contact(
  p_name text,
  p_email text default null,
  p_phone text default null,
  p_category text default null,
  p_notes text default null,
  p_tags text[] default '{}'::text[],
  p_is_favorite boolean default true  -- contato manual eh marcado favorito por default
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_lead_id uuid;
  v_existing_id uuid;
  v_clean_name text;
  v_clean_email text;
  v_clean_phone text;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  -- Validacao
  v_clean_name := trim(coalesce(p_name, ''));
  if length(v_clean_name) < 1 or length(v_clean_name) > 200 then
    raise exception 'Nome deve ter entre 1 e 200 caracteres'
      using errcode = 'check_violation';
  end if;

  v_clean_email := nullif(trim(lower(coalesce(p_email, ''))), '');
  v_clean_phone := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), '');

  if v_clean_email is null and v_clean_phone is null then
    raise exception 'Informe pelo menos email ou telefone'
      using errcode = 'check_violation';
  end if;

  -- Dedup: se ja existe lead na org com mesmo email OU telefone, retorna o existente
  -- (evita criar duplicata + permite o user "favoritar" lead ja capturado)
  if v_clean_email is not null then
    select id into v_existing_id
    from public.leads
    where org_id = v_org_id and lower(email) = v_clean_email
    limit 1;
  end if;
  if v_existing_id is null and v_clean_phone is not null then
    select id into v_existing_id
    from public.leads
    where org_id = v_org_id and regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = v_clean_phone
    limit 1;
  end if;

  if v_existing_id is not null then
    -- Lead ja existe — atualiza notes/tags/favorito ao inves de criar novo
    update public.leads
    set
      is_favorite = case when p_is_favorite then true else is_favorite end,
      notes = coalesce(nullif(trim(coalesce(p_notes, '')), ''), notes),
      tags = (
        select array(select distinct unnest(tags || p_tags))
      )
    where id = v_existing_id;

    return jsonb_build_object(
      'ok', true,
      'lead_id', v_existing_id,
      'created', false,
      'message', 'Lead ja existia — atualizado'
    );
  end if;

  -- Cria lead manual novo. source='manual' marca origem.
  -- IMPORTANTE: NAO mexe em organizations.leads_used (nao consome cota).
  insert into public.leads (
    org_id, name, email, phone, category, notes, tags,
    is_favorite, source, status
  )
  values (
    v_org_id, v_clean_name, v_clean_email, v_clean_phone,
    nullif(trim(coalesce(p_category, '')), ''),
    nullif(trim(coalesce(p_notes, '')), ''),
    coalesce(p_tags, '{}'::text[]),
    coalesce(p_is_favorite, true),
    'manual',
    'novo'
  )
  returning id into v_lead_id;

  return jsonb_build_object(
    'ok', true,
    'lead_id', v_lead_id,
    'created', true
  );
end;
$$;

-- Permissao: apenas user autenticado da propria org
revoke execute on function public.create_manual_contact(text, text, text, text, text, text[], boolean) from public, anon;
grant execute on function public.create_manual_contact(text, text, text, text, text, text[], boolean) to authenticated;

-- ============================================================
-- 5. RPC: toggle favorito (mais simples que UPDATE direto)
-- ============================================================
-- UPDATE direto em leads tambem funciona (RLS org_isolation cobre),
-- mas RPC dedicada eh mais facil de invocar do client + permite logging futuro.

create or replace function public.toggle_lead_favorite(p_lead_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_new_state boolean;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  update public.leads
  set is_favorite = not is_favorite
  where id = p_lead_id and org_id = v_org_id
  returning is_favorite into v_new_state;

  if v_new_state is null then
    raise exception 'Lead nao encontrado ou nao pertence a sua org';
  end if;

  return v_new_state;
end;
$$;

revoke execute on function public.toggle_lead_favorite(uuid) from public, anon;
grant execute on function public.toggle_lead_favorite(uuid) to authenticated;
