-- Radar de Oportunidades 2.0 — Fase 2, Task 2.5: teto de cota por monitor.
--
-- monthly_lead_cap: limite opcional de leads que ESSE monitor pode trazer desde
-- o início do ciclo de leads da org (organizations.leads_cycle_start) — null =
-- sem teto. Existe pra dar previsibilidade de custo por monitor, complementando
-- (não substituindo) a cota de leads da org inteira, que continua sendo o freio
-- principal (Modelo A — nada muda em como a cota é consumida).

ALTER TABLE public.radar_monitors
  ADD COLUMN IF NOT EXISTS monthly_lead_cap int;
