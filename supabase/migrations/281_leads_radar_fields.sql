-- Radar de Oportunidades 2.0 — Fase 1, Task 1.2
-- Google Text Search já devolve user_ratings_total (nº de avaliações) e
-- business_status (aberto/fechado) de graça; hoje descartamos os dois.
-- Capturá-los destrava os filtros/score da Caixa de Oportunidades sem custo novo de API.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS review_count int,
  ADD COLUMN IF NOT EXISTS business_status text;
