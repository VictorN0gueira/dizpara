-- Fase 9 da auditoria completa (2026-07-30, continuação): monitor com mais
-- combos nicho/cidade do que orçamento (max_per_scan) sempre varria os
-- MESMOS primeiros N combos (allCombos.slice(0, N)) — os combos além do
-- orçamento nunca eram varridos, varredura após varredura, pra sempre.
--
-- Guarda o ponto de parada da última varredura pra retomar dali na próxima
-- (round-robin), em vez de sempre reiniciar do índice 0.

ALTER TABLE public.radar_monitors
  ADD COLUMN IF NOT EXISTS combo_rotation_offset integer NOT NULL DEFAULT 0;
