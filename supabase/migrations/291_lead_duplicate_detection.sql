-- Migration 291: detecção de duplicados sem IA (Fase 4.2 do plano de
-- melhorias de Leads) — similaridade determinística de telefone/site
-- normalizados e nome+cidade via pg_trgm. Mais confiável que IA pra esse
-- caso e sem custo nenhum.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_leads_name_trgm ON public.leads USING gin (name gin_trgm_ops);

-- Retorna pares de leads prováveis duplicados, por org (my_org_id()).
-- Limita a base a no máximo 3000 leads mais recentes por org (proteção de
-- performance — self-join de similaridade não escala arbitrariamente) e o
-- resultado final a p_limit pares, ordenado por score de confiança.
CREATE OR REPLACE FUNCTION public.find_duplicate_leads(p_limit int DEFAULT 100)
RETURNS TABLE(
  lead_id_a uuid, lead_name_a text,
  lead_id_b uuid, lead_name_b text,
  match_reason text, score real
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH base AS (
    SELECT id, name, city,
           regexp_replace(coalesce(phone, ''), '\D', '', 'g') AS phone_digits,
           regexp_replace(lower(coalesce(website, '')), '^https?://(www\.)?|/.*$', '', 'g') AS domain
    FROM public.leads
    WHERE org_id = public.my_org_id()
      AND status <> 'descartado'
    ORDER BY created_at DESC
    LIMIT 3000
  )
  SELECT
    a.id, a.name, b.id, b.name,
    CASE
      WHEN a.phone_digits <> '' AND a.phone_digits = b.phone_digits THEN 'mesmo_telefone'
      WHEN a.domain <> '' AND a.domain = b.domain THEN 'mesmo_site'
      ELSE 'nome_similar'
    END AS match_reason,
    CASE
      WHEN a.phone_digits <> '' AND a.phone_digits = b.phone_digits THEN 1.0
      WHEN a.domain <> '' AND a.domain = b.domain THEN 0.95
      ELSE similarity(a.name, b.name)
    END::real AS score
  FROM base a
  JOIN base b ON a.id < b.id
  WHERE (a.phone_digits <> '' AND a.phone_digits = b.phone_digits)
     OR (a.domain <> '' AND a.domain = b.domain)
     OR (a.city IS NOT DISTINCT FROM b.city AND similarity(a.name, b.name) > 0.5)
  ORDER BY score DESC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.find_duplicate_leads(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_duplicate_leads(int) FROM anon;
GRANT EXECUTE ON FUNCTION public.find_duplicate_leads(int) TO authenticated;
