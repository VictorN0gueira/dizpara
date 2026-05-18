-- RPCs para adicionar/remover tags em massa (vários leads de uma vez).
-- Usadas pela barra de seleção da página de Leads.
-- Escopo automático por org via my_org_id().

create or replace function public.bulk_add_tags(p_lead_ids uuid[], p_tags text[])
returns int language plpgsql security definer as $$
declare
  v_org_id uuid := public.my_org_id();
  v_clean text[];
  v_count int;
begin
  -- Limpa e deduplica as tags de entrada
  select array_agg(distinct trim(t))
  into v_clean
  from unnest(coalesce(p_tags, '{}')) as t
  where nullif(trim(t), '') is not null;

  if v_clean is null or array_length(v_clean, 1) is null then
    return 0;
  end if;

  -- Para cada lead, faz set-union das tags atuais com as novas (sem duplicatas)
  update public.leads l
  set tags = array(select distinct unnest(coalesce(l.tags, '{}') || v_clean))
  where l.id = any(p_lead_ids) and l.org_id = v_org_id;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.bulk_remove_tags(p_lead_ids uuid[], p_tags text[])
returns int language plpgsql security definer as $$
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

  -- Remove as tags do array (mantém o array, opera só nos leads que tinham alguma das tags)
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

grant execute on function public.bulk_add_tags(uuid[], text[]) to authenticated;
grant execute on function public.bulk_remove_tags(uuid[], text[]) to authenticated;
