-- Migration 133: Criação e GRANTs da tabela lead_search_cache
--
-- A migration 007 criou esta tabela localmente mas ela NUNCA foi aplicada
-- no banco de produção. Resultado: o cache de buscas do Google Maps nunca
-- funcionou — todo Text Search era re-executado a cada chamada (custo dobrado).
--
-- Esta migration re-cria a tabela (IF NOT EXISTS para idempotência),
-- adiciona GRANTs necessários para o PostgREST enxergá-la, e força
-- reload do schema cache.

CREATE TABLE IF NOT EXISTS public.lead_search_cache (
  id            uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  org_id        uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  query_hash    text        NOT NULL,
  query_text    text        NOT NULL,
  location_text text,
  place_data    jsonb       NOT NULL DEFAULT '[]',
  searched_at   timestamptz DEFAULT now(),
  UNIQUE (org_id, query_hash)
);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_lookup
  ON public.lead_search_cache (org_id, query_hash);

ALTER TABLE public.lead_search_cache ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_isolation_search_cache" ON public.lead_search_cache;
CREATE POLICY "org_isolation_search_cache" ON public.lead_search_cache
  FOR ALL
  USING  (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

-- GRANTs necessários para o PostgREST incluir a tabela no schema cache
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.lead_search_cache
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
