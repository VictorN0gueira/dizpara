-- Registry de tags pra permitir criar tags standalone (sem precisar
-- aplicar a um lead na hora). Tags em leads continuam denormalizadas
-- em leads.tags — esta tabela é uma fonte adicional para listagem e
-- autocomplete. As RPCs rename_tag e delete_tag são atualizadas pra
-- propagar nesta tabela também.

create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

-- Dedup case-insensitive por org
create unique index if not exists tags_org_name_uq on public.tags (org_id, lower(name));

alter table public.tags enable row level security;

create policy "isolamento_org_tags" on public.tags
  for all using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());

-- Atualiza rename_tag para também renomear no registry
create or replace function public.rename_tag(p_old text, p_new text)
returns int language plpgsql security definer as $$
declare
  v_old text := nullif(trim(p_old), '');
  v_new text := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
begin
  if v_old is null or v_new is null then
    raise exception 'Tag antiga e nova são obrigatórias';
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

  -- Registry: renomeia se existir (case-insensitive)
  update public.tags
  set name = v_new
  where org_id = v_org_id and lower(name) = lower(v_old);

  return v_leads_count;
end;
$$;

-- Atualiza delete_tag para também remover do registry
create or replace function public.delete_tag(p_tag text)
returns int language plpgsql security definer as $$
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

  -- Registry: remove
  delete from public.tags
  where org_id = v_org_id and lower(name) = lower(v_tag);

  return v_leads_count;
end;
$$;
