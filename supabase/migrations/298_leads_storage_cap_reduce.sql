-- Reduz o teto de capacidade da base em todos os planos (Fase 5 do plano de
-- melhorias de Leads — ajuste de precificação decidido após o rollout
-- inicial). Valores antigos → novos: basico 2.000→1.500, inicial 4.500→3.500,
-- pro 13.000→10.000, business 50.000→25.000.

CREATE OR REPLACE FUNCTION public.leads_storage_cap_for_plan(p_plan text)
RETURNS int
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 1500
    WHEN 'inicial'  THEN 3500
    WHEN 'pro'      THEN 10000
    WHEN 'business' THEN 25000
    ELSE 1500
  END;
$$;

-- Só ajusta orgs que ainda estão no default antigo do próprio plano — nunca
-- sobrescreve um teto individual que um admin tenha customizado manualmente.
UPDATE public.organizations
SET leads_storage_cap = 1500
WHERE plan = 'basico' AND leads_storage_cap = 2000;

UPDATE public.organizations
SET leads_storage_cap = 3500
WHERE plan = 'inicial' AND leads_storage_cap = 4500;

UPDATE public.organizations
SET leads_storage_cap = 10000
WHERE plan = 'pro' AND leads_storage_cap = 13000;

UPDATE public.organizations
SET leads_storage_cap = 25000
WHERE plan = 'business' AND leads_storage_cap = 50000;
