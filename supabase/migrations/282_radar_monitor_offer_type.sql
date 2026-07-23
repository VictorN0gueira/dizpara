-- Radar de Oportunidades 2.0 — Fase 1, Task 1.4
-- "O que você oferece?" no monitor, usado pro score client-side de oportunidade
-- (site prioriza negócio sem site; tráfego prioriza quem já tem site mas pouca
-- visibilidade). Nullable — monitores existentes ficam sem preset (fit neutro).

ALTER TABLE public.radar_monitors
  ADD COLUMN IF NOT EXISTS offer_type text
    CHECK (offer_type IS NULL OR offer_type IN ('site', 'trafego', 'generico'));
