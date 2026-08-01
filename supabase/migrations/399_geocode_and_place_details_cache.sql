-- Fase 14 da auditoria completa (2026-08-01), achado 14.4: cache de
-- Geocoding por cidade (praticamente permanente — mapeamento cidade↔estado
-- não muda) e cache global de Place Details por place_id (TTL 30d, mesmo
-- padrão do achado 14.2 já aplicado em lead_search_cache).
--
-- Aprendendo com o achado 27.8 do mesmo plano (lead_search_cache dava GRANT
-- pra `authenticated` sem nenhum uso real, abrindo risco de envenenamento):
-- as duas tabelas abaixo nascem SEM nenhum grant pra `authenticated` —
-- só o service_role do collect-leads as toca.

CREATE TABLE IF NOT EXISTS public.geocode_cache (
  id            uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  location_key  text        NOT NULL UNIQUE, -- location normalizado (lower+trim)
  city          text        NOT NULL,
  state         text        NOT NULL,
  state_short   text        NOT NULL,
  is_large_city boolean     NOT NULL DEFAULT false,
  cached_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.place_details_cache (
  id          uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  place_id    text        NOT NULL UNIQUE,
  details     jsonb       NOT NULL DEFAULT '{}',
  cached_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_place_details_cache_cached_at ON public.place_details_cache (cached_at);

ALTER TABLE public.geocode_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.place_details_cache ENABLE ROW LEVEL SECURITY;
-- Nenhuma policy criada de propósito: sem policy + RLS habilitado = ninguém
-- além de service_role (que bypassa RLS) lê/escreve, mesmo que alguém
-- adicione um GRANT por engano depois.

REVOKE ALL ON TABLE public.geocode_cache FROM PUBLIC, authenticated, anon;
REVOKE ALL ON TABLE public.place_details_cache FROM PUBLIC, authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.geocode_cache TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.place_details_cache TO service_role;

NOTIFY pgrst, 'reload schema';
