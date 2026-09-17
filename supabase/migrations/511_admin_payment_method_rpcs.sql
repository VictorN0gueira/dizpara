-- Migration 511 — RPCs de leitura pro bloco de metodo de pagamento em
-- /admin/financeiro (ver docs/superpowers/specs/2026-09-17-financeiro-metodo-pagamento-design.md).
-- Mesmo padrao de guarda/grants de todas as outras RPCs deste bloco
-- (admin_revenue_overview/movements/org_margin/platform_result, migrations
-- 497/500).

-- admin_payment_method_breakdown: resumo por tipo+bandeira no periodo, sem
-- paginacao (cardinalidade baixa -- no maximo ~10 combinacoes tipo+bandeira
-- possiveis, nunca vai precisar de "carregar mais").
CREATE OR REPLACE FUNCTION public.admin_payment_method_breakdown(p_from date, p_to date)
RETURNS TABLE(
  payment_method_type text,
  payment_method_brand text,
  invoice_count bigint,
  revenue_brl_cents bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    i.payment_method_type,
    i.payment_method_brand,
    COUNT(*),
    SUM(i.amount_paid_cents)
  FROM public.billing_invoices i
  WHERE i.paid_at::date BETWEEN p_from AND p_to
  GROUP BY i.payment_method_type, i.payment_method_brand
  ORDER BY SUM(i.amount_paid_cents) DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_payment_method_breakdown(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_payment_method_breakdown(date, date) TO authenticated;

-- admin_invoices_list: lista paginada de faturas do periodo, mesmo padrao de
-- paginacao (p_limit/p_offset, total_count replicado em cada linha) ja
-- usado por admin_org_margin (migration 497, corrigida na 500) -- nao o
-- padrao de leitura direta de tabela usado no bloco de Observabilidade
-- (esta tela ja tem sua propria convencao estabelecida, nao misturar).
CREATE OR REPLACE FUNCTION public.admin_invoices_list(
  p_from date, p_to date, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0
)
RETURNS TABLE(
  stripe_invoice_id text,
  org_id uuid,
  org_name text,
  amount_paid_cents bigint,
  payment_method_type text,
  payment_method_brand text,
  paid_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT i.stripe_invoice_id, i.org_id, i.amount_paid_cents, i.payment_method_type, i.payment_method_brand, i.paid_at
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
  ),
  total AS (SELECT COUNT(*) AS n FROM filtered)
  SELECT
    f.stripe_invoice_id,
    f.org_id,
    COALESCE(o.name, 'Org excluída'),
    f.amount_paid_cents,
    f.payment_method_type,
    f.payment_method_brand,
    f.paid_at,
    total.n
  FROM filtered f
  LEFT JOIN public.organizations o ON o.id = f.org_id
  CROSS JOIN total
  ORDER BY f.paid_at DESC
  LIMIT p_limit OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_invoices_list(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_invoices_list(date, date, integer, integer) TO authenticated;
