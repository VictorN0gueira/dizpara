-- Fase 13 da auditoria completa (2026-08-01), achado 13.1: a migration 325
-- fez CREATE OR REPLACE de rename_tag/delete_tag a partir da versão original
-- (022), não da versão hardened (054) — perdendo 4 comportamentos que a 054
-- havia introduzido e que a 325 nunca recriou:
--
--   1. SET search_path = public — as duas funções são SECURITY DEFINER e
--      ficaram sem o guard desde a 325 (confirmado: pg_proc.proconfig vazio
--      em produção hoje)
--   2. rename_tag não verifica colisão com tag existente antes de renomear
--      → duas tags distintas colapsam num merge silencioso sem aviso
--   3. Nenhuma das duas propaga para o registry public.tags — renomear deixa
--      uma linha órfã com o nome antigo pra sempre; excluir deixa uma "tag
--      fantasma" que nunca some de nenhum picker/filtro
--   4. array_replace(tags, v_old, v_new) pode gerar duplicata dentro do
--      array quando o lead já tem as duas tags (ex.: ["vip","VIP"] rename
--      vip→VIP vira ["VIP","VIP"]) — dedupe explícito depois do replace
--
-- A propagação pra triggers/smart_lists introduzida pela 325 é preservada.

CREATE OR REPLACE FUNCTION public.rename_tag(p_old text, p_new text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old text   := nullif(trim(p_old), '');
  v_new text   := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
BEGIN
  IF v_old IS NULL OR v_new IS NULL THEN
    RAISE EXCEPTION 'Tag antiga e nova são obrigatórias';
  END IF;

  -- Verifica colisão com outra tag já existente antes de alterar qualquer dado
  IF v_old <> v_new AND EXISTS (
    SELECT 1 FROM public.tags
    WHERE org_id = v_org_id AND lower(name) = lower(v_new) AND lower(name) <> lower(v_old)
  ) THEN
    RAISE EXCEPTION 'Já existe uma tag com o nome "%"', v_new
      USING errcode = 'unique_violation';
  END IF;

  -- 1. Renomeia em leads (dedupe pra não duplicar se o lead já tinha as duas)
  UPDATE public.leads
  SET tags = (SELECT array_agg(DISTINCT t) FROM unnest(array_replace(tags, v_old, v_new)) AS t)
  WHERE v_old = any(tags) AND org_id = v_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Propaga em automações: ação add_tag
  UPDATE public.triggers
  SET action_payload = jsonb_set(action_payload, '{tag}', to_jsonb(v_new))
  WHERE org_id = v_org_id
    AND action_type = 'add_tag'
    AND action_payload->>'tag' = v_old;

  -- 3. Propaga em automações: condição tag_contains
  UPDATE public.triggers
  SET conditions = jsonb_set(conditions, '{tag_contains}', to_jsonb(v_new))
  WHERE org_id = v_org_id
    AND conditions->>'tag_contains' = v_old;

  -- 4. Propaga em Smart Lists: qualquer regra field='tags' com esse valor
  UPDATE public.smart_lists sl
  SET filters = jsonb_set(
    sl.filters,
    '{rules}',
    COALESCE((
      SELECT jsonb_agg(
        CASE
          WHEN elem->>'field' = 'tags' AND elem->>'value' = v_old
          THEN jsonb_set(elem, '{value}', to_jsonb(v_new))
          ELSE elem
        END
      )
      FROM jsonb_array_elements(sl.filters->'rules') AS elem
    ), '[]'::jsonb)
  )
  WHERE sl.org_id = v_org_id
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE elem->>'field' = 'tags' AND elem->>'value' = v_old
    );

  -- 5. Propaga no registry — sem isso a linha antiga fica órfã pra sempre
  UPDATE public.tags
  SET name = v_new
  WHERE org_id = v_org_id AND lower(name) = lower(v_old);

  RETURN v_leads_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_tag(p_tag text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tag text   := nullif(trim(p_tag), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
BEGIN
  IF v_tag IS NULL THEN
    RAISE EXCEPTION 'Tag é obrigatória';
  END IF;

  -- 1. Remove da array de tags dos leads
  UPDATE public.leads
  SET tags = array_remove(tags, v_tag)
  WHERE v_tag = any(tags) AND org_id = v_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Limpa ação add_tag das automações que apontavam pra essa tag
  UPDATE public.triggers
  SET action_payload = action_payload - 'tag'
  WHERE org_id = v_org_id
    AND action_type = 'add_tag'
    AND action_payload->>'tag' = v_tag;

  -- 3. Limpa condição tag_contains das automações
  UPDATE public.triggers
  SET conditions = conditions - 'tag_contains'
  WHERE org_id = v_org_id
    AND conditions->>'tag_contains' = v_tag;

  -- 4. Remove a regra inteira de Smart Lists que filtravam por essa tag
  UPDATE public.smart_lists sl
  SET filters = jsonb_set(
    sl.filters,
    '{rules}',
    COALESCE((
      SELECT jsonb_agg(elem)
      FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE NOT (elem->>'field' = 'tags' AND elem->>'value' = v_tag)
    ), '[]'::jsonb)
  )
  WHERE sl.org_id = v_org_id
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
      WHERE elem->>'field' = 'tags' AND elem->>'value' = v_tag
    );

  -- 5. Remove do registry — sem isso vira "tag fantasma" imortal em todo picker
  DELETE FROM public.tags
  WHERE org_id = v_org_id AND lower(name) = lower(v_tag);

  RETURN v_leads_count;
END;
$$;
