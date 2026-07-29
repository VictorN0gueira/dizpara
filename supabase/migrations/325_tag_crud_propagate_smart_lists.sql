-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 9 da auditoria completa (2026-07-28): rename_tag/delete_tag (migration
-- 022) propagam em leads.tags e nos 2 pontos de automações (triggers), mas
-- NUNCA em smart_lists.filters — uma Smart List com regra "tem a tag X"
-- fica com o valor antigo pra sempre depois de renomear/excluir a tag,
-- passando a bater com 0 leads silenciosamente (sem aviso, sem re-resolução).
-- Se essa lista alimenta uma campanha, a campanha esvazia sem explicação.
--
-- filters é {"operator":"AND","rules":[{field,op,value}, ...]} — não dá pra
-- usar jsonb_set direto num índice de array por condição, então reconstrói
-- o array via jsonb_agg sobre jsonb_array_elements.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.rename_tag(p_old text, p_new text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_old text   := nullif(trim(p_old), '');
  v_new text   := nullif(trim(p_new), '');
  v_org_id uuid := public.my_org_id();
  v_leads_count int;
BEGIN
  IF v_old IS NULL OR v_new IS NULL THEN
    RAISE EXCEPTION 'Tag antiga e nova são obrigatórias';
  END IF;

  -- 1. Renomeia em leads
  UPDATE public.leads
  SET tags = array_replace(tags, v_old, v_new)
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

  RETURN v_leads_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_tag(p_tag text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER AS $$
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

  -- 4. Remove a regra inteira de Smart Lists que filtravam por essa tag —
  -- diferente de rename, não dá pra só "limpar o valor" (uma regra
  -- "tem a tag" sem valor não tem sentido, melhor tirar a regra da lista).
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

  RETURN v_leads_count;
END;
$$;

-- Grants já existentes (migration 022) permanecem — CREATE OR REPLACE preserva.
