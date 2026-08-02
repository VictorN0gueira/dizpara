-- Migration 433: cache inteligente cross-org da Places API (match por
-- trigram + embedding semantico) + log de uso pra visibilidade de custo
-- no painel /admin/sistema. Ver docs/superpowers/specs/2026-08-02-places-
-- cache-intelligence-design.md.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;

-- ── lead_search_cache: coluna de embedding + indices ─────────────────────
ALTER TABLE public.lead_search_cache
  ADD COLUMN IF NOT EXISTS niche_embedding vector(1536);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_trgm_query
  ON public.lead_search_cache USING gin (query_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_trgm_location
  ON public.lead_search_cache USING gin (location_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_embedding_hnsw
  ON public.lead_search_cache USING hnsw (niche_embedding vector_cosine_ops)
  WHERE niche_embedding IS NOT NULL;

-- ── find_similar_search_cache(): match por trigram (texto parecido) ─────
-- Chamada só pelo service_role (Edge Function collect-leads, que já tem
-- acesso total à tabela via service role — esta função só encapsula a
-- expressão de similarity(), que o PostgREST não expõe via query builder).
CREATE OR REPLACE FUNCTION public.find_similar_search_cache(
  p_query_text text,
  p_location_text text,
  p_query_threshold real DEFAULT 0.5,
  p_location_threshold real DEFAULT 0.6,
  p_ttl_days int DEFAULT 30
)
RETURNS TABLE (place_data jsonb, similarity_score real)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    c.place_data,
    similarity(c.query_text, p_query_text) AS similarity_score
  FROM public.lead_search_cache c
  WHERE c.searched_at > now() - (p_ttl_days || ' days')::interval
    AND jsonb_array_length(c.place_data) > 0
    AND similarity(c.query_text, p_query_text) >= p_query_threshold
    AND similarity(COALESCE(c.location_text, ''), COALESCE(p_location_text, '')) >= p_location_threshold
  ORDER BY similarity(c.query_text, p_query_text) DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.find_similar_search_cache(text, text, real, real, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_similar_search_cache(text, text, real, real, int) TO service_role;

-- ── find_semantic_search_cache(): match por embedding (sinonimos) ───────
CREATE OR REPLACE FUNCTION public.find_semantic_search_cache(
  p_embedding vector(1536),
  p_location_text text,
  p_similarity_threshold real DEFAULT 0.90,
  p_location_threshold real DEFAULT 0.6,
  p_ttl_days int DEFAULT 30
)
RETURNS TABLE (place_data jsonb, similarity_score real)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    c.place_data,
    (1 - (c.niche_embedding <=> p_embedding))::real AS similarity_score
  FROM public.lead_search_cache c
  WHERE c.niche_embedding IS NOT NULL
    AND c.searched_at > now() - (p_ttl_days || ' days')::interval
    AND jsonb_array_length(c.place_data) > 0
    AND similarity(COALESCE(c.location_text, ''), COALESCE(p_location_text, '')) >= p_location_threshold
    AND (1 - (c.niche_embedding <=> p_embedding)) >= p_similarity_threshold
  ORDER BY c.niche_embedding <=> p_embedding ASC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.find_semantic_search_cache(vector, text, real, real, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_semantic_search_cache(vector, text, real, real, int) TO service_role;

-- ── places_api_usage_log ─────────────────────────────────────────────────
CREATE TABLE public.places_api_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  query_text text NOT NULL,
  location_text text,
  match_type text NOT NULL CHECK (match_type IN ('exact', 'trigram', 'embedding', 'miss')),
  similarity_score real,
  cost_usd numeric(10,5) NOT NULL DEFAULT 0.04,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_places_api_usage_log_created ON public.places_api_usage_log (created_at DESC);
CREATE INDEX idx_places_api_usage_log_org ON public.places_api_usage_log (org_id, created_at DESC);

ALTER TABLE public.places_api_usage_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_places_usage" ON public.places_api_usage_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.places_api_usage_log FROM anon, authenticated;
GRANT SELECT ON public.places_api_usage_log TO authenticated; -- gated by RLS acima
GRANT INSERT ON public.places_api_usage_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.places_api_usage_log;

-- ── admin_places_api_usage() ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_places_api_usage(p_days int DEFAULT 30)
RETURNS TABLE (
  total_searches bigint,
  real_calls bigint,
  cache_hits_exact bigint,
  cache_hits_trigram bigint,
  cache_hits_embedding bigint,
  total_cost_usd numeric,
  total_saved_usd numeric,
  per_org jsonb,
  daily_trend jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE l.match_type = 'miss'),
    COUNT(*) FILTER (WHERE l.match_type = 'exact'),
    COUNT(*) FILTER (WHERE l.match_type = 'trigram'),
    COUNT(*) FILTER (WHERE l.match_type = 'embedding'),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type = 'miss'), 0),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type != 'miss'), 0),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id,
        'org_name', o.org_name,
        'searches', o.searches,
        'real_calls', o.real_calls,
        'cache_hits', o.cache_hits,
        'cost_usd', o.cost_usd,
        'saved_usd', o.saved_usd
      ) ORDER BY o.searches DESC)
      FROM (
        SELECT
          org.id AS org_id,
          org.name AS org_name,
          COUNT(sub.id) AS searches,
          COUNT(sub.id) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(sub.id) FILTER (WHERE sub.match_type != 'miss') AS cache_hits,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type = 'miss'), 0) AS cost_usd,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type != 'miss'), 0) AS saved_usd
        FROM public.places_api_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'date', d.date,
        'real_calls', d.real_calls,
        'cache_hits', d.cache_hits
      ) ORDER BY d.date)
      FROM (
        SELECT
          DATE(sub.created_at) AS date,
          COUNT(*) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(*) FILTER (WHERE sub.match_type != 'miss') AS cache_hits
        FROM public.places_api_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.places_api_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_places_api_usage(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_places_api_usage(int) TO authenticated;
