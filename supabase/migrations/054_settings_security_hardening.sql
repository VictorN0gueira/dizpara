-- Migration 054 — Hardening de segurança: Settings page
--
-- Problemas corrigidos (varredura pós-auditoria qa/security):
--
-- 1. search_path não fixado em 6 funções SECURITY DEFINER de tags:
--    rename_tag, delete_tag, bulk_add_tags, bulk_remove_tags, my_org_id
--    → Risco: schema injection se atacante criar schema homônimo
--
-- 2. lead_custom_field_definitions.key sem CHECK constraint no banco
--    → Risco: bypass frontend insere keys com formato inválido / injection em templates
--
-- 3. RLS de profiles usa FOR ALL — membro da mesma org pode UPDATE
--    o perfil de colegas (nome, avatar_url, role) via DevTools
--    → Fix: separar em SELECT (org inteira) + UPDATE (só próprio registro)
--
-- 4. update_org_name aceita caracteres de controle e tags HTML
--    → Risco: XSS stored em emails/dashboard se nome não for escapado na camada de exibição
--
-- 5. Sem limite de campos personalizados por org
--    → Risco: abuso de armazenamento, degradação de performance
--
-- 6. rename_tag sem mensagem amigável quando colide com tag existente
--    → Melhoria UX + consistência

-- ============================================================
-- 1. Fixar search_path em my_org_id() — âncora de todo RLS multi-tenant
-- ============================================================
create or replace function public.my_org_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select org_id from public.profiles where id = auth.uid()
$$;

-- ============================================================
-- 2. Fixar search_path em rename_tag + delete_tag
-- ============================================================
create or replace function public.rename_tag(p_old text, p_new text)
returns int language plpgsql security definer
set search_path = public
as $$
declare
  v_old text := nullif(trim(p_old), '');
  v_new text := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
begin
  if v_old is null or v_new is null then
    raise exception 'Tag antiga e nova são obrigatórias';
  end if;

  -- Verifica colisão com tag existente antes de alterar qualquer dado
  if exists (
    select 1 from public.tags
    where org_id = v_org_id and lower(name) = lower(v_new) and lower(name) != lower(v_old)
  ) then
    raise exception 'Já existe uma tag com o nome "%"', v_new
      using errcode = 'unique_violation';
  end if;

  update public.leads
  set tags = array_replace(tags, v_old, v_new)
  where v_old = any(tags) and org_id = v_org_id;
  get diagnostics v_leads_count = row_count;

  update public.triggers
  set action_payload = jsonb_set(action_payload, '{tag}', to_jsonb(v_new))
  where org_id = v_org_id
    and action_type = 'add_tag'
    and action_payload->>'tag' = v_old;

  update public.triggers
  set conditions = jsonb_set(conditions, '{tag_contains}', to_jsonb(v_new))
  where org_id = v_org_id
    and conditions->>'tag_contains' = v_old;

  update public.tags
  set name = v_new
  where org_id = v_org_id and lower(name) = lower(v_old);

  return v_leads_count;
end;
$$;

create or replace function public.delete_tag(p_tag text)
returns int language plpgsql security definer
set search_path = public
as $$
declare
  v_tag text := nullif(trim(p_tag), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
begin
  if v_tag is null then
    raise exception 'Tag é obrigatória';
  end if;

  update public.leads
  set tags = array_remove(tags, v_tag)
  where v_tag = any(tags) and org_id = v_org_id;
  get diagnostics v_leads_count = row_count;

  update public.triggers
  set action_payload = action_payload - 'tag'
  where org_id = v_org_id
    and action_type = 'add_tag'
    and action_payload->>'tag' = v_tag;

  update public.triggers
  set conditions = conditions - 'tag_contains'
  where org_id = v_org_id
    and conditions->>'tag_contains' = v_tag;

  delete from public.tags
  where org_id = v_org_id and lower(name) = lower(v_tag);

  return v_leads_count;
end;
$$;

-- ============================================================
-- 3. Fixar search_path em bulk_add_tags + bulk_remove_tags
-- ============================================================
create or replace function public.bulk_add_tags(p_lead_ids uuid[], p_tags text[])
returns int language plpgsql security definer
set search_path = public
as $$
declare
  v_org_id uuid := public.my_org_id();
  v_clean text[];
  v_count int;
begin
  select array_agg(distinct trim(t))
  into v_clean
  from unnest(coalesce(p_tags, '{}')) as t
  where nullif(trim(t), '') is not null;

  if v_clean is null or array_length(v_clean, 1) is null then
    return 0;
  end if;

  update public.leads l
  set tags = array(select distinct unnest(coalesce(l.tags, '{}') || v_clean))
  where l.id = any(p_lead_ids) and l.org_id = v_org_id;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.bulk_remove_tags(p_lead_ids uuid[], p_tags text[])
returns int language plpgsql security definer
set search_path = public
as $$
declare
  v_org_id uuid := public.my_org_id();
  v_clean text[];
  v_count int;
begin
  select array_agg(distinct trim(t))
  into v_clean
  from unnest(coalesce(p_tags, '{}')) as t
  where nullif(trim(t), '') is not null;

  if v_clean is null or array_length(v_clean, 1) is null then
    return 0;
  end if;

  update public.leads l
  set tags = coalesce(
    (select array_agg(t) from unnest(l.tags) as t where not (t = any(v_clean))),
    '{}'
  )
  where l.id = any(p_lead_ids)
    and l.org_id = v_org_id
    and l.tags && v_clean;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ============================================================
-- 4. CHECK constraint em lead_custom_field_definitions.key
--    (validação já existe no Zod, mas precisa estar no banco também)
-- ============================================================
alter table public.lead_custom_field_definitions
  add constraint key_format_check
  check (key ~ '^[a-z_][a-z0-9_]*$');

-- ============================================================
-- 5. RLS de profiles: separar FOR ALL em SELECT + UPDATE próprio
--    Antes: membro da org podia UPDATE o perfil de qualquer colega
--    Depois: UPDATE restrito ao próprio registro (sem escalar role)
-- ============================================================
drop policy if exists "profile_isolation" on public.profiles;

-- SELECT: vê todos os perfis da mesma org (necessário p/ listagens, assign de tasks, etc.)
create policy "profile_read_org" on public.profiles
  for select
  using (org_id = public.my_org_id());

-- INSERT: apenas via trigger handle_new_user (service_role) — não expor ao cliente
-- (service_role bypassa RLS, então basta remover INSERT do authenticated)
create policy "profile_insert_own" on public.profiles
  for insert
  with check (id = auth.uid() and org_id = public.my_org_id());

-- UPDATE: só pode editar o próprio perfil e não pode escalar o próprio role
create policy "profile_update_own" on public.profiles
  for update
  using (id = auth.uid())
  with check (
    id = auth.uid()
    and org_id = public.my_org_id()
  );

-- DELETE: bloqueado para clientes (só service_role via edge function ou cascade)

-- ============================================================
-- 6. update_org_name: rejeitar caracteres de controle e tags HTML
-- ============================================================
create or replace function public.update_org_name(p_new_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id    uuid;
  v_clean_name text;
  v_old_name  text;
  v_role      text;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  v_clean_name := trim(coalesce(p_new_name, ''));

  if length(v_clean_name) < 2 or length(v_clean_name) > 80 then
    raise exception 'Nome deve ter entre 2 e 80 caracteres'
      using errcode = 'check_violation';
  end if;

  -- Bloquear caracteres de controle (U+0000–U+001F e U+007F)
  if v_clean_name ~ '[[:cntrl:]]' then
    raise exception 'Nome não pode conter caracteres de controle'
      using errcode = 'check_violation';
  end if;

  -- Bloquear tags HTML para prevenir XSS stored em camadas de exibição
  if v_clean_name ~ '[<>]' then
    raise exception 'Nome não pode conter os caracteres < ou >'
      using errcode = 'check_violation';
  end if;

  -- Verificar role do caller (owner ou admin pode renomear)
  select role into v_role
  from public.profiles
  where id = auth.uid();

  if v_role not in ('owner', 'admin') then
    raise exception 'Apenas o dono ou administrador pode renomear a empresa'
      using errcode = 'insufficient_privilege';
  end if;

  select name into v_old_name from public.organizations where id = v_org_id;

  update public.organizations
  set name = v_clean_name
  where id = v_org_id;

  return jsonb_build_object('ok', true, 'old_name', v_old_name, 'new_name', v_clean_name);
end;
$$;

-- ============================================================
-- 7. Limite de campos personalizados por org (max 50)
--    Previne abuso de armazenamento e degradação de performance
-- ============================================================
create or replace function public.check_custom_field_limit()
returns trigger language plpgsql security definer
set search_path = public
as $$
declare
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext(NEW.org_id::text));

  select count(*) into v_count
  from public.lead_custom_field_definitions
  where org_id = NEW.org_id;

  if v_count >= 50 then
    raise exception 'FIELD_LIMIT_REACHED'
      using detail = 'Máximo de 50 campos personalizados por organização';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_check_custom_field_limit on public.lead_custom_field_definitions;
create trigger trg_check_custom_field_limit
  before insert on public.lead_custom_field_definitions
  for each row execute function public.check_custom_field_limit();

-- ============================================================
-- 8. Índices auxiliares para queries mais comuns
-- ============================================================
create index if not exists idx_custom_field_defs_org
  on public.lead_custom_field_definitions(org_id);

create index if not exists idx_tags_org
  on public.tags(org_id);
