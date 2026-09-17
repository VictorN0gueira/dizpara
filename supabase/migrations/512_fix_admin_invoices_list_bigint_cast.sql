-- Fix (verificacao ao vivo pos-aplicacao real da migration 511, Tarefa 7 do
-- plano financeiro-metodo-pagamento): admin_invoices_list() declara
-- amount_paid_cents como bigint no RETURNS TABLE, mas billing_invoices.
-- amount_paid_cents e' integer NOT NULL (migration 496) -- Postgres nao
-- faz cast implicito integer->bigint no retorno de uma funcao PL/pgSQL, e
-- o SELECT direto (sem agregacao) desta coluna simplesmente devolve o tipo
-- real da tabela. Toda chamada real falhava com "structure of query does
-- not match function result type ... Returned type integer does not match
-- expected type bigint in column 4" -- so descoberto no primeiro teste real
-- via SQL (nao pego por CREATE OR REPLACE FUNCTION nem por revisao de
-- codigo), mesma classe de armadilha ja documentada no CLAUDE.md deste
-- projeto pra admin_org_margin (migration 500, Bug 2: ROUND(numeric) sem
-- cast). admin_payment_method_breakdown() nao tem esse problema porque usa
-- SUM()/COUNT(), que ja retornam bigint nativamente.
--
-- Fix: cast explicito ::bigint na coluna. Unica mudanca real -- resto da
-- funcao colado identico da migration 511.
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
    f.amount_paid_cents::bigint,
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
