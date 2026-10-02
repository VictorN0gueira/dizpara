-- Migration 574: RPCs de tags para a API pública (org explícita, service_role).
--
-- POR QUE EXISTEM: delete_tag(text) e rename_tag(text,text) -- as RPCs que a UI
-- usa em Configurações > Tags -- derivam a org de my_org_id(), que é NULL
-- quando quem chama é service_role (o gateway da API). Chamar delete_tag pelo
-- gateway "funcionaria" (sem erro) e não apagaria NADA, porque `org_id = NULL`
-- nunca casa -- o pior tipo de falha: sucesso silencioso. Estas versões recebem
-- a org do TOKEN como parâmetro.
--
-- api_delete_tag = corpo da delete_tag VIVA (conferido com pg_get_functiondef em
-- 2026-10-02: remove dos leads, limpa add_tag/tag_contains das automações,
-- remove a regra das smart lists, apaga do registry) trocando my_org_id() por
-- p_org_id, mais um 404 quando a tag não existe em lugar nenhum (a UI devolve 0
-- em silêncio; numa API o integrador precisa saber).
--
-- api_list_tags = a mesma união que a UI mostra (registry `tags` + tags em uso
-- em leads.tags, com a contagem de leads distintos). O registry de produção
-- pode estar vazio com tags existindo só em leads.tags -- por isso a união.
--
-- GRANTS: todas nascem abertas (ALTER DEFAULT PRIVILEGES do schema public);
-- REVOKE nomeia PUBLIC, anon, authenticated e o dry-run confirma nas 4 roles.

CREATE OR REPLACE FUNCTION public.api_list_tags(p_org_id uuid, p_limit integer DEFAULT 1000)
RETURNS TABLE (id uuid, name text, lead_count bigint, created_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH used AS (
    SELECT t.tag_name, count(DISTINCT l.id)::bigint AS cnt
      FROM public.leads l
     CROSS JOIN LATERAL unnest(l.tags) AS t(tag_name)
     WHERE l.org_id = p_org_id AND t.tag_name IS NOT NULL AND t.tag_name <> ''
     GROUP BY t.tag_name
  ), registry AS (
    SELECT g.id AS reg_id, g.name AS reg_name, g.created_at AS reg_created_at
      FROM public.tags g WHERE g.org_id = p_org_id
  )
  SELECT r.reg_id, COALESCE(r.reg_name, u.tag_name), COALESCE(u.cnt, 0)::bigint, r.reg_created_at
    FROM used u FULL OUTER JOIN registry r ON r.reg_name = u.tag_name
   ORDER BY COALESCE(u.cnt, 0) DESC, COALESCE(r.reg_name, u.tag_name)
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1001);
$$;

REVOKE ALL ON FUNCTION public.api_list_tags(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_list_tags(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.api_delete_tag(p_org_id uuid, p_tag text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tag text := nullif(trim(p_tag), '');
  v_leads_count int;
  v_registry_count int;
BEGIN
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'Organização é obrigatória';
  END IF;
  IF v_tag IS NULL THEN
    RAISE EXCEPTION 'Tag é obrigatória';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.leads WHERE org_id = p_org_id AND v_tag = ANY (tags))
     AND NOT EXISTS (SELECT 1 FROM public.tags WHERE org_id = p_org_id AND lower(name) = lower(v_tag)) THEN
    RAISE EXCEPTION 'Tag não encontrada';
  END IF;

  -- 1. Remove da array de tags dos leads
  UPDATE public.leads SET tags = array_remove(tags, v_tag)
   WHERE v_tag = ANY (tags) AND org_id = p_org_id;
  GET DIAGNOSTICS v_leads_count = ROW_COUNT;

  -- 2. Limpa ação add_tag das automações que apontavam pra essa tag (ação sem
  --    payload.tag é inofensiva: no pior caso não adiciona tag nenhuma)
  UPDATE public.triggers SET action_payload = action_payload - 'tag'
   WHERE org_id = p_org_id AND action_type = 'add_tag' AND action_payload->>'tag' = v_tag;

  -- 3. Condição tag_contains: desabilita o trigger em vez de só apagar a
  --    condição -- apagar sozinho faz o trigger disparar sem filtro nenhum
  UPDATE public.triggers SET conditions = conditions - 'tag_contains', enabled = false
   WHERE org_id = p_org_id AND conditions->>'tag_contains' = v_tag;

  -- 4. Remove a regra inteira das Smart Lists que filtravam por essa tag
  UPDATE public.smart_lists sl
     SET filters = jsonb_set(sl.filters, '{rules}', COALESCE((
           SELECT jsonb_agg(elem) FROM jsonb_array_elements(sl.filters->'rules') AS elem
            WHERE NOT (elem->>'field' = 'tags' AND elem->>'value' = v_tag)), '[]'::jsonb))
   WHERE sl.org_id = p_org_id
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(sl.filters->'rules') AS elem
                  WHERE elem->>'field' = 'tags' AND elem->>'value' = v_tag);

  -- 5. Remove do registry -- sem isso vira "tag fantasma" imortal em todo picker
  DELETE FROM public.tags WHERE org_id = p_org_id AND lower(name) = lower(v_tag);
  GET DIAGNOSTICS v_registry_count = ROW_COUNT;

  RETURN jsonb_build_object('leads_updated', v_leads_count, 'registry_removed', v_registry_count);
END;
$$;

REVOKE ALL ON FUNCTION public.api_delete_tag(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_delete_tag(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
