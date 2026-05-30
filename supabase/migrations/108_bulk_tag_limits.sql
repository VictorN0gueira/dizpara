-- Adiciona limites de segurança nas RPCs de bulk tags para prevenir DoS:
-- máx 200 leads por chamada e máx 20 tags por chamada.

CREATE OR REPLACE FUNCTION public.bulk_add_tags(p_lead_ids uuid[], p_tags text[])
RETURNS int LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.my_org_id();
  v_clean  text[];
  v_count  int;
BEGIN
  IF array_length(p_lead_ids, 1) > 200 THEN
    RAISE EXCEPTION 'Máximo de 200 leads por operação';
  END IF;
  IF array_length(p_tags, 1) > 20 THEN
    RAISE EXCEPTION 'Máximo de 20 tags por operação';
  END IF;

  SELECT array_agg(DISTINCT trim(t))
    INTO v_clean
    FROM unnest(COALESCE(p_tags, '{}')) AS t
   WHERE nullif(trim(t), '') IS NOT NULL;

  IF v_clean IS NULL OR array_length(v_clean, 1) IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.leads l
     SET tags = array(SELECT DISTINCT unnest(COALESCE(l.tags, '{}') || v_clean))
   WHERE l.id = ANY(p_lead_ids) AND l.org_id = v_org_id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.bulk_remove_tags(p_lead_ids uuid[], p_tags text[])
RETURNS int LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.my_org_id();
  v_clean  text[];
  v_count  int;
BEGIN
  IF array_length(p_lead_ids, 1) > 200 THEN
    RAISE EXCEPTION 'Máximo de 200 leads por operação';
  END IF;
  IF array_length(p_tags, 1) > 20 THEN
    RAISE EXCEPTION 'Máximo de 20 tags por operação';
  END IF;

  SELECT array_agg(DISTINCT trim(t))
    INTO v_clean
    FROM unnest(COALESCE(p_tags, '{}')) AS t
   WHERE nullif(trim(t), '') IS NOT NULL;

  IF v_clean IS NULL OR array_length(v_clean, 1) IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.leads l
     SET tags = COALESCE(
           (SELECT array_agg(t) FROM unnest(l.tags) AS t WHERE NOT (t = ANY(v_clean))),
           '{}'
         )
   WHERE l.id = ANY(p_lead_ids)
     AND l.org_id = v_org_id
     AND l.tags && v_clean;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_add_tags(uuid[], text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bulk_remove_tags(uuid[], text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bulk_add_tags(uuid[], text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_remove_tags(uuid[], text[]) TO authenticated;
