-- Migration 132: Forçar reload do schema cache do PostgREST
--
-- A tabela lead_search_cache (migration 007) existe no PostgreSQL mas o
-- PostgREST não a enxerga por schema cache desatualizado. Toda operação
-- via Supabase client falha com "table not found in schema cache",
-- tornando o cache de buscas do Google Maps completamente inoperante.
--
-- NOTIFY pgrst, 'reload schema' força o PostgREST a reler o schema do banco.

NOTIFY pgrst, 'reload schema';
