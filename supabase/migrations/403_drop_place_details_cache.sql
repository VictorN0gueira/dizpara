-- Fase 14 da auditoria completa (2026-08-01), achado 14.A: a migração do
-- collect-leads pra Places API (New) elimina a chamada de Place Details por
-- lead inteiramente — a Text Search (New) já devolve telefone/site/foto
-- numa chamada só (ver textSearch() em collect-leads/index.ts). A tabela
-- place_details_cache (migration 399, dessa MESMA fase) fica sem nenhum
-- leitor/escritor no código a partir deste deploy — dropar em vez de deixar
-- uma tabela morta em produção.

DROP TABLE IF EXISTS public.place_details_cache;
