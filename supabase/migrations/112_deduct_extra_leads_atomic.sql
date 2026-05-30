-- ─────────────────────────────────────────────────────────────────────────────
-- 112: Função atômica para dedução de extra_leads no reembolso de topup
--
-- PROBLEMA:
--   O handler charge.refunded no stripe-webhook usava READ-THEN-WRITE:
--   1. SELECT extra_leads FROM organizations WHERE id = orgId
--   2. UPDATE organizations SET extra_leads = MAX(0, valor - leadsToRemove)
--
--   Em refunds simultâneos de dois topups distintos do mesmo org, ambas as
--   transações leriam o mesmo valor de extra_leads e deduziriam menos do que
--   deveriam — uma das deduções seria perdida.
--
-- SOLUÇÃO:
--   Um único UPDATE com GREATEST(0, extra_leads - p_amount) é atômico ao nível
--   do banco — não há janela de tempo entre leitura e escrita.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.deduct_extra_leads(
  p_org_id UUID,
  p_amount  INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Atômico: nunca reduz abaixo de zero, sem leitura separada
  UPDATE public.organizations
    SET extra_leads = GREATEST(0, COALESCE(extra_leads, 0) - p_amount)
    WHERE id = p_org_id;
END;
$$;

REVOKE ALL ON FUNCTION public.deduct_extra_leads(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.deduct_extra_leads(UUID, INTEGER) TO service_role;
