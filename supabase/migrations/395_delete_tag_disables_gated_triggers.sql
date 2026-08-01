-- Fase 13 da auditoria completa (2026-08-01), achado 13.2 (parte automações):
-- delete_tag fazia `conditions - 'tag_contains'` e deixava o trigger ATIVO —
-- matchesConditions (trigger-processor/index.ts:450) só filtra por tag quando
-- a chave existe; removida a chave, a condição vira um no-op silencioso e o
-- gatilho passa a disparar pra QUALQUER lead, não só os que tinham a tag.
-- Um gatilho "quando ganhar a tag renovação → mandar WhatsApp" que dependia
-- de tag_contains pra também filtrar outros eventos passa a disparar sem
-- filtro nenhum depois que a tag é excluída.
--
-- Fix: em vez de só apagar a condição, desabilita o trigger afetado (enabled
-- = false) — o mesmo estado "precisa de atenção" que o usuário já vê pra
-- qualquer trigger pausado manualmente, em vez de uma automação que muda de
-- comportamento sem aviso.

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
  --    (ação sem payload.tag é inofensiva — no pior caso não adiciona tag
  --    nenhuma, não passa a agir sobre todo lead)
  UPDATE public.triggers
  SET action_payload = action_payload - 'tag'
  WHERE org_id = v_org_id
    AND action_type = 'add_tag'
    AND action_payload->>'tag' = v_tag;

  -- 3. Condição tag_contains: desabilita o trigger em vez de só apagar a
  --    condição — apagar sozinho faz o trigger disparar sem filtro nenhum
  UPDATE public.triggers
  SET conditions = conditions - 'tag_contains',
      enabled = false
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
