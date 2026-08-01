-- Fase 14 da auditoria completa (2026-08-01), achado 14.2 (decisão do usuário:
-- cache do Google Places é GLOBAL entre orgs — resultado da Text Search é
-- dado público do Google, isolamento de leads não é afetado por compartilhar
-- o CACHE da busca).
--
-- lead_search_cache era UNIQUE(org_id, query_hash) — cada org paga a MESMA
-- Text Search de novo, mesmo que outra org já tenha buscado a mesma
-- query+localização há 5 minutos. Migra pra UNIQUE(query_hash) global.
--
-- Pré-requisito de segurança (acopla o achado 27.8, ALTO, do mesmo plano):
-- a tabela dava INSERT/UPDATE/DELETE pra `authenticated` (migration 133) —
-- nunca usada pelo frontend (grep confirma: só o service_role do
-- collect-leads toca essa tabela). Tornar o cache GLOBAL sem fechar essa
-- grant primeiro seria pior que o problema original: qualquer membro
-- autenticado de QUALQUER org poderia envenenar resultados vistos por TODAS
-- as orgs (antes só envenenava a própria), ou forçar reprocessamento pago
-- apagando linhas do cache global. REVOKE first.

REVOKE ALL ON TABLE public.lead_search_cache FROM authenticated;

-- Dedup: mantém a linha mais recente por query_hash antes de poder criar o
-- UNIQUE global (múltiplas orgs podem ter cacheado a mesma busca).
DELETE FROM public.lead_search_cache a
WHERE EXISTS (
  SELECT 1 FROM public.lead_search_cache b
  WHERE b.query_hash = a.query_hash
    AND (b.searched_at, b.id) > (a.searched_at, a.id)
);

ALTER TABLE public.lead_search_cache DROP CONSTRAINT IF EXISTS lead_search_cache_org_id_query_hash_key;
DROP INDEX IF EXISTS idx_lead_search_cache_lookup;

ALTER TABLE public.lead_search_cache
  ALTER COLUMN org_id DROP NOT NULL,
  ADD CONSTRAINT lead_search_cache_query_hash_key UNIQUE (query_hash);

CREATE INDEX IF NOT EXISTS idx_lead_search_cache_query_hash
  ON public.lead_search_cache (query_hash);

-- RLS agora é irrelevante (só service_role toca a tabela), mas mantém a
-- policy antiga inofensiva em vez de derrubar RLS da tabela toda.
DROP POLICY IF EXISTS "org_isolation_search_cache" ON public.lead_search_cache;
