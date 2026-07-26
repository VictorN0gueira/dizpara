-- Migration 288: RPCs de DISTINCT para os dropdowns de Categoria/Região da tela de Leads
--
-- BUG (Fase 1.1 do plano de melhorias de Leads): os dropdowns de Categoria e
-- Região em Leads.tsx eram montados no frontend a partir de um
-- SELECT category/state ... LIMIT 500 — em uma org com mais de 500 leads,
-- categorias/estados que só aparecem depois da linha 500 somem em silêncio
-- do filtro, mesmo existindo leads reais com esses valores.
--
-- Fix: mesma técnica das RPCs de agregação do Dashboard (migration 167) —
-- GROUP BY/DISTINCT roda no banco, sem trazer as N linhas pro JS.

CREATE OR REPLACE FUNCTION public.get_leads_distinct_categories()
RETURNS TABLE(category text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT category
  FROM public.leads
  WHERE org_id = public.my_org_id()
    AND category IS NOT NULL
    AND category <> ''
  ORDER BY category;
$$;

REVOKE ALL ON FUNCTION public.get_leads_distinct_categories() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_distinct_categories() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_distinct_categories() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_leads_distinct_states()
RETURNS TABLE(state text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT state
  FROM public.leads
  WHERE org_id = public.my_org_id()
    AND state IS NOT NULL
    AND state <> ''
  ORDER BY state;
$$;

REVOKE ALL ON FUNCTION public.get_leads_distinct_states() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_distinct_states() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_distinct_states() TO authenticated;
