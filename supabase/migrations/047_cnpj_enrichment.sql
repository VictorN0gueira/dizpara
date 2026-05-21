-- Migration 047: CNPJ enrichment fields on leads
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS cnpj          TEXT,
  ADD COLUMN IF NOT EXISTS company_name  TEXT,
  ADD COLUMN IF NOT EXISTS company_size  TEXT,
  ADD COLUMN IF NOT EXISTS company_cnae  TEXT,
  ADD COLUMN IF NOT EXISTS company_state TEXT,
  ADD COLUMN IF NOT EXISTS company_status TEXT;
