-- RPCs para CRUD de tags em massa, com escopo automático por org (my_org_id()).
--
-- Tags são denormalizadas em 3 lugares e estas funções propagam em todos:
--   1. public.leads.tags                          (array de texto)
--   2. public.triggers.action_payload->>'tag'     (ação add_tag das automações)
--   3. public.triggers.conditions->>'tag_contains' (condição filtrar por tag)

create or replace function public.rename_tag(p_old text, p_new text)
returns int language plpgsql security definer as $$
declare
  v_old text   := nullif(trim(p_old), '');
  v_new text   := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
begin
  if v_old is null or v_new is null then
    raise exception 'Tag antiga e nova são obrigatórias';
  end if;

  -- 1. Renomeia em leads
  update public.leads
  set tags = array_replace(tags, v_old, v_new)
  where v_old = any(tags) and org_id = v_org_id;
  get diagnostics v_leads_count = row_count;

  -- 2. Propaga em automações: ação add_tag
  update public.triggers
  set action_payload = jsonb_set(action_payload, '{tag}', to_jsonb(v_new))
  where org_id = v_org_id
    and action_type = 'add_tag'
    and action_payload->>'tag' = v_old;

  -- 3. Propaga em automações: condição tag_contains
  update public.triggers
  set conditions = jsonb_set(conditions, '{tag_contains}', to_jsonb(v_new))
  where org_id = v_org_id
    and conditions->>'tag_contains' = v_old;

  return v_leads_count;
end;
$$;

create or replace function public.delete_tag(p_tag text)
returns int language plpgsql security definer as $$
declare
  v_tag text   := nullif(trim(p_tag), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
begin
  if v_tag is null then
    raise exception 'Tag é obrigatória';
  end if;

  -- 1. Remove da array de tags dos leads
  update public.leads
  set tags = array_remove(tags, v_tag)
  where v_tag = any(tags) and org_id = v_org_id;
  get diagnostics v_leads_count = row_count;

  -- 2. Limpa ação add_tag das automações que apontavam pra essa tag
  --    (a automação fica sem tag → trigger-processor faz no-op nessa acao)
  update public.triggers
  set action_payload = action_payload - 'tag'
  where org_id = v_org_id
    and action_type = 'add_tag'
    and action_payload->>'tag' = v_tag;

  -- 3. Limpa condição tag_contains das automações
  update public.triggers
  set conditions = conditions - 'tag_contains'
  where org_id = v_org_id
    and conditions->>'tag_contains' = v_tag;

  return v_leads_count;
end;
$$;

grant execute on function public.rename_tag(text, text) to authenticated;
grant execute on function public.delete_tag(text) to authenticated;
