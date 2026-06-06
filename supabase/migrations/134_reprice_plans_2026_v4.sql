-- Migration 134: Repricing 2026 v4
--
-- Novos preços e limites de leads:
--   Básico:  R$52 → R$55 | 500 leads  → 200 leads/mês
--   Starter: R$120 → R$125 | 1.500 leads → 450 leads/mês
--   Pro:     R$347 (mantido) | 5.000 leads → 1.300 leads/mês
--
-- Motivação: custo real de ~R$0,156/lead via Google Maps API tornava os
-- planos anteriores deficitários. Novos limites garantem ~40% de margem.
--
-- Top-ups:
--   v2 (1k/R$69, 5k/R$249, 10k/R$429) → substituídos por novos Stripe
--   Price IDs que serão criados manualmente no dashboard Stripe após deploy.
--   Packs novos: 200/R$55 · 500/R$125 · 1k/R$240.

-- Atualiza leads_limit de orgs existentes no novo padrão por plano
UPDATE public.organizations SET leads_limit = 200  WHERE plan = 'basico';
UPDATE public.organizations SET leads_limit = 450  WHERE plan = 'inicial';
UPDATE public.organizations SET leads_limit = 1300 WHERE plan = 'pro';
-- Business não muda

-- Atualiza a função SQL de limites por plano (usada por RPCs internas)
CREATE OR REPLACE FUNCTION public.plan_leads_limit(p_plan text)
RETURNS integer
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 200
    WHEN 'inicial'  THEN 450
    WHEN 'pro'      THEN 1300
    WHEN 'business' THEN 15000
    ELSE 450
  END;
$$;

-- Garante que o default para novas orgs reflita o plano inicial correto
ALTER TABLE public.organizations
  ALTER COLUMN leads_limit SET DEFAULT 450;
