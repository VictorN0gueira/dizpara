-- RPCs para CRUD de tags em massa, com escopo automático por org (my_org_id())
-- As tags são denormalizadas em public.leads.tags (text[]); estas funções
-- aplicam rename/delete a todos os leads da org que contêm a tag.

create or replace function public.rename_tag(p_old text, p_new text)
returns int language plpgsql security definer as $$
declare
  v_old text := nullif(trim(p_old), '');
  v_new text := nullif(trim(p_new), '');
  v_count int;
begin
  if v_old is null or v_new is null then
    raise exception 'Tag antiga e nova são obrigatórias';
  end if;

  -- Substitui a tag em todos os leads da org que a contêm
  update public.leads
  set tags = array_replace(tags, v_old, v_new)
  where v_old = any(tags) and org_id = public.my_org_id();

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.delete_tag(p_tag text)
returns int language plpgsql security definer as $$
declare
  v_tag text := nullif(trim(p_tag), '');
  v_count int;
begin
  if v_tag is null then
    raise exception 'Tag é obrigatória';
  end if;

  update public.leads
  set tags = array_remove(tags, v_tag)
  where v_tag = any(tags) and org_id = public.my_org_id();

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

grant execute on function public.rename_tag(text, text) to authenticated;
grant execute on function public.delete_tag(text) to authenticated;
