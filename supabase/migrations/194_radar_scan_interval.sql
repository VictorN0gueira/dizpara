-- ─────────────────────────────────────────────────────────────────────────────
-- 194: Frequência configurável de varredura por monitor do Radar
--
-- Antes a varredura era fixa em 7 dias. Agora cada monitor define seu intervalo
-- (diária=1, semanal=7, quinzenal=14). O run-radar-scans usa esse valor para
-- agendar a próxima varredura (next_scan_at = now + scan_interval_days).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.radar_monitors
  ADD COLUMN IF NOT EXISTS scan_interval_days integer NOT NULL DEFAULT 7
    CHECK (scan_interval_days BETWEEN 1 AND 30);
