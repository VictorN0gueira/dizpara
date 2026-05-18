-- Track when the current lead quota cycle started (null = cycle hasn't started yet)
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS leads_cycle_start TIMESTAMPTZ;
