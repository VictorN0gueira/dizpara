-- Migration 292: campos extras de empresa vindos do enrich-lead-cnpj
-- (natureza jurídica, data de fundação, capital social, regime tributário)
--
-- Complementam company_name/company_size/company_cnae/company_state/
-- company_status (já existentes) com sinais de porte/maturidade — sem
-- nenhum dado pessoal de sócio (nome, CPF), que a API já mascara e que
-- este projeto não guarda.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS company_legal_nature text,
  ADD COLUMN IF NOT EXISTS company_founded_at date,
  ADD COLUMN IF NOT EXISTS company_capital_social numeric,
  ADD COLUMN IF NOT EXISTS company_tax_regime text;
