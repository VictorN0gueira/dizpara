-- Migration 513 — converte admin_org_margin e admin_invoices_list de
-- p_limit/p_offset pra p_page/p_page_size, unificando com o padrao de
-- paginacao por pagina numerada adotado em toda a iniciativa (ver
-- docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md).
--
-- As duas funcoes mantem a MESMA assinatura de TIPOS (date, date, integer,
-- integer) -- so os NOMES dos parametros mudam. Isso e suficiente pro
-- Postgres continuar tratando como a MESMA funcao (identifica por
-- nome+tipos, nao pelos nomes dos parametros) -- mas o CREATE OR REPLACE
-- em si NAO PERMITE renomear parametro de entrada, mesmo mantendo o tipo
-- identico (`ERROR: cannot change name of input parameter "p_limit"`,
-- pego no dry-run desta migration -- nem a revisao de codigo nem a
-- redacao do plano pegaram, so a execucao real contra Postgres). Por isso
-- o DROP FUNCTION explicito antes de cada CREATE OR REPLACE abaixo --
-- sem ele, a migration falha com o erro acima e nao aplica nada.
--
-- Corpo colado integralmente das versoes vivas (admin_org_margin:
-- migration 500; admin_invoices_list: migration 512, ja com o fix do
-- cast ::bigint em amount_paid_cents) -- unica mudanca real e trocar
-- "LIMIT p_limit OFFSET p_offset" por
-- "LIMIT p_page_size OFFSET (p_page - 1) * p_page_size" no fim de cada
-- funcao, e os nomes dos parametros na assinatura.
--
-- ATENCAO (armadilha ja documentada no CLAUDE.md deste projeto): este
-- mesmo par de RPCs ja teve um bug real de tipo (migration 500 Bug 2:
-- ROUND sem cast; migration 512: integer vs bigint sem cast) que so
-- quebrou no primeiro teste real, nunca na revisao de codigo. Os tipos
-- abaixo sao colados EXATAMENTE como estao nas versoes vivas -- nenhuma
-- coluna teve tipo alterado por esta migration.
DROP FUNCTION IF EXISTS public.admin_org_margin(date, date, integer, integer);

CREATE OR REPLACE FUNCTION public.admin_org_margin(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50
)
RETURNS TABLE(
  org_id uuid,
  org_name text,
  revenue_brl_cents bigint,
  fee_brl_cents bigint,
  places_cost_brl_cents bigint,
  ai_cost_brl_cents bigint,
  margin_brl_cents bigint,
  margin_pct numeric,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH inv AS (
    SELECT i.org_id, SUM(i.amount_paid_cents) AS revenue, SUM(COALESCE(i.fee_cents, 0)) AS fee
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
    GROUP BY i.org_id
  ),
  places AS (
    SELECT p.org_id,
           SUM(p.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.places_api_usage_log p
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = p.created_at::date
    WHERE p.created_at::date BETWEEN p_from AND p_to AND p.match_type = 'miss'
    GROUP BY p.org_id
  ),
  ai AS (
    SELECT a.org_id,
           SUM(a.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.ai_usage_log a
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = a.created_at::date
    WHERE a.created_at::date BETWEEN p_from AND p_to
    GROUP BY a.org_id
  ),
  -- Orgs excluídas (org_id NULL em mais de uma das 3 fontes) podem aparecer
  -- fragmentadas em várias linhas "Org excluída" em vez de uma só --
  -- diferente do snapshot diário, não existe nenhuma coluna em comum entre
  -- billing_invoices/places_api_usage_log/ai_usage_log que sobreviva à
  -- exclusão pra correlacionar de verdade. Os totais agregados continuam
  -- corretos; só a granularidade por linha degrada nesse caso raro
  -- (avaliado e aceito na revisão de qualidade da Tarefa 5, 2026-09-16).
  combined AS (
    SELECT
      COALESCE(inv.org_id, places.org_id, ai.org_id) AS org_id,
      COALESCE(inv.revenue, 0) AS revenue_cents,
      COALESCE(inv.fee, 0) AS fee_cents,
      COALESCE(ROUND(places.cost_brl * 100), 0)::bigint AS places_cents,
      COALESCE(ROUND(ai.cost_brl * 100), 0)::bigint AS ai_cents
    FROM inv
    FULL OUTER JOIN places ON places.org_id = inv.org_id
    FULL OUTER JOIN ai ON ai.org_id = COALESCE(inv.org_id, places.org_id)
  ),
  total AS (SELECT COUNT(*) AS n FROM combined)
  SELECT
    c.org_id,
    COALESCE(o.name, 'Org excluída'),
    c.revenue_cents,
    c.fee_cents,
    c.places_cents,
    c.ai_cents,
    (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents),
    CASE WHEN c.revenue_cents > 0
      THEN ROUND(100.0 * (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) / c.revenue_cents, 2)
      ELSE 0 END,
    total.n
  FROM combined c
  LEFT JOIN public.organizations o ON o.id = c.org_id
  CROSS JOIN total
  ORDER BY (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) ASC -- pior margem primeiro
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_org_margin(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_org_margin(date, date, integer, integer) TO authenticated;

DROP FUNCTION IF EXISTS public.admin_invoices_list(date, date, integer, integer);

CREATE OR REPLACE FUNCTION public.admin_invoices_list(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50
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
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_invoices_list(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_invoices_list(date, date, integer, integer) TO authenticated;
