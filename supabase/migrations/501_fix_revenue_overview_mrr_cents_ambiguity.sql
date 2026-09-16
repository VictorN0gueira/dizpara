-- Migration 501 — segunda instância do MESMO bug corrigido pela migration
-- 500 em admin_revenue_overview(), achada ao vivo ao testar a RPC de
-- verdade depois de aplicar a 500 (2026-09-16): a 500 corrigiu as 2
-- ocorrências de `month_start` não-qualificado, mas deixou passar
-- `SUM(mrr_cents)` na mesma CTE `monthly` -- `mrr_cents` também é uma
-- coluna de RETURNS TABLE, então também vira variável PL/pgSQL implícita
-- da função inteira, colidindo com a coluna `eom_snapshot.mrr_cents` da
-- mesma forma que `month_start` colidia (SQLSTATE 42702, "column
-- reference is ambiguous"). Confirmado ao vivo: `admin_org_margin` (outro
-- fix da migration 500) já funciona; só esta função continuava quebrada.
--
-- Revisão desta vez feita por grep de TODAS as 7 colunas de saída
-- (month_start, mrr_cents, paying_orgs, arpu_cents, new_orgs,
-- churned_orgs, churn_rate) contra cada ocorrência no corpo inteiro da
-- função, não só leitura visual -- "revisão por leitura" já tinha
-- deixado passar 2 instâncias do mesmo bug na mesma função antes desta.
-- As demais 6 colunas já estão todas qualificadas (m., s., mo., mv., f.,
-- prev., eom_snapshot.) ou só aparecem como alias `AS coluna` (definição,
-- não leitura -- não gera ambiguidade). Fix: qualificar com o alias da
-- CTE de origem, igual ao padrão já usado pra month_start.
CREATE OR REPLACE FUNCTION public.admin_revenue_overview(p_months integer DEFAULT 12)
RETURNS TABLE(
  month_start date,
  mrr_cents bigint,
  paying_orgs integer,
  arpu_cents numeric,
  new_orgs integer,
  churned_orgs integer,
  churn_rate numeric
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
  WITH months AS (
    SELECT date_trunc('month', d)::date AS month_start
    FROM generate_series(
      date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval,
      date_trunc('month', CURRENT_DATE),
      '1 month'::interval
    ) d
  ),
  eom_snapshot AS (
    SELECT m.month_start,
           s.org_id,
           COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) AS entity_key,
           s.mrr_cents, s.is_paying,
           row_number() OVER (
             PARTITION BY m.month_start, COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text)
             ORDER BY s.snapshot_date DESC
           ) AS rn
    FROM months m
    JOIN public.billing_daily_snapshot s
      ON s.snapshot_date <= (m.month_start + interval '1 month' - interval '1 day')::date
     AND s.snapshot_date >  (m.month_start - interval '1 month')::date
  ),
  monthly AS (
    SELECT eom_snapshot.month_start,
           SUM(eom_snapshot.mrr_cents) FILTER (WHERE rn = 1) AS mrr_cents,
           COUNT(*) FILTER (WHERE rn = 1 AND is_paying) AS paying_orgs
    FROM eom_snapshot
    WHERE rn = 1
    GROUP BY eom_snapshot.month_start
  ),
  flags AS (
    SELECT eom_snapshot.month_start, entity_key,
           bool_or(is_paying) FILTER (WHERE rn = 1) AS paying_this_month
    FROM eom_snapshot
    GROUP BY eom_snapshot.month_start, entity_key
  ),
  movement AS (
    SELECT f.month_start,
           COUNT(*) FILTER (
             WHERE f.paying_this_month AND NOT COALESCE(prev.paying_this_month, false)
           ) AS new_orgs,
           COUNT(*) FILTER (
             WHERE NOT f.paying_this_month AND COALESCE(prev.paying_this_month, false)
           ) AS churned_orgs
    FROM flags f
    LEFT JOIN flags prev
      ON prev.entity_key = f.entity_key
     AND prev.month_start = (f.month_start - interval '1 month')::date
    GROUP BY f.month_start
  )
  SELECT
    m.month_start,
    COALESCE(mo.mrr_cents, 0),
    COALESCE(mo.paying_orgs, 0)::integer,
    CASE WHEN COALESCE(mo.paying_orgs, 0) > 0
      THEN ROUND(COALESCE(mo.mrr_cents, 0)::numeric / mo.paying_orgs, 2)
      ELSE 0 END,
    COALESCE(mv.new_orgs, 0)::integer,
    COALESCE(mv.churned_orgs, 0)::integer,
    CASE WHEN COALESCE(mo.paying_orgs, 0) + COALESCE(mv.churned_orgs, 0) > 0
      THEN ROUND(100.0 * COALESCE(mv.churned_orgs, 0) / (COALESCE(mo.paying_orgs, 0) + COALESCE(mv.churned_orgs, 0)), 2)
      ELSE 0 END
  FROM months m
  LEFT JOIN monthly mo ON mo.month_start = m.month_start
  LEFT JOIN movement mv ON mv.month_start = m.month_start
  ORDER BY m.month_start;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_overview(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_overview(integer) TO authenticated;
