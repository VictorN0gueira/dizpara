-- Migration 500 — corrige 2 bugs reais de SQL em admin_revenue_overview() e
-- admin_org_margin() (migration 497), achados na conferência visual ao vivo
-- da Tarefa 13 (2026-09-16): CREATE OR REPLACE FUNCTION sempre "aplicava"
-- com sucesso (o Postgres não faz checagem estática completa do corpo de uma
-- função PL/pgSQL na criação), mas as duas RPCs davam erro em toda chamada
-- real via PostgREST — nunca tinham sido exercitadas contra o Postgres de
-- verdade antes, só revisadas por leitura. Nenhuma mudança de comportamento
-- pretendido, só correção de sintaxe/tipo.
--
-- ─── Bug 1: admin_revenue_overview -- "column reference month_start is
-- ambiguous" (SQLSTATE 42702) ────────────────────────────────────────────
-- RETURNS TABLE(month_start date, ...) declara `month_start` como variável
-- implícita da função PL/pgSQL inteira. As CTEs `monthly` e `flags` faziam
-- `SELECT month_start ... GROUP BY month_start` sem qualificar a origem,
-- colidindo com essa variável -- toda chamada real falhava com 400. As
-- demais ~10 ocorrências no arquivo já usavam alias qualificado (m., mo.,
-- mv., prev.) e nunca tiveram esse problema; só essas duas CTEs foram
-- escritas sem qualificar. Fix: qualificar com o alias da CTE de origem
-- (eom_snapshot.month_start).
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
  -- último snapshot de cada ENTIDADE (org viva, ou org já excluída
  -- identificada por stripe_subscription_id) em cada mês. entity_key NUNCA
  -- usa só org_id: apagar uma org zera org_id (ON DELETE SET NULL, de
  -- propósito -- migration 496) em TODAS as linhas históricas dela, então
  -- agrupar só por org_id faria linhas de orgs excluídas diferentes
  -- colidirem umas com as outras (todo NULL cai no mesmo grupo). Achado
  -- real na revisão de qualidade da Tarefa 5, 2026-09-16: o filtro anterior
  -- (`AND s.org_id IS NOT NULL`) excluía TODO o histórico de uma org depois
  -- dela ser apagada, mudando retroativamente o gráfico de meses passados
  -- que já tinham sido mostrados -- exatamente o que a migration 496 dizia
  -- que nunca deveria acontecer. stripe_subscription_id (texto simples, não
  -- é FK, não é zerado pela exclusão) é quem continua identificando a
  -- entidade depois do org_id sumir.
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
           SUM(mrr_cents) FILTER (WHERE rn = 1) AS mrr_cents,
           COUNT(*) FILTER (WHERE rn = 1 AND is_paying) AS paying_orgs
    FROM eom_snapshot
    WHERE rn = 1
    GROUP BY eom_snapshot.month_start
  ),
  -- entradas: entidade que não tinha snapshot pagante no mês anterior e passou a ter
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

-- ─── Bug 2: admin_org_margin -- "structure of query does not match function
-- result type" (SQLSTATE 42804), coluna 5 (places_cost_brl_cents) ─────────
-- RETURNS TABLE declara places_cost_brl_cents/ai_cost_brl_cents como
-- bigint, mas ROUND(numeric) sem 2º argumento devolve numeric, não bigint
-- -- Postgres não faz cast implícito numeric->bigint no retorno de função,
-- então toda chamada real falhava com 400. margin_brl_cents (coluna 7) é
-- calculado por subtração envolvendo essas duas colunas, então herdaria o
-- mesmo problema em cascata se não fossem corrigidas primeiro. Fix: cast
-- explícito ::bigint depois do ROUND (o valor já não tem parte fracionária
-- depois de arredondar, então o cast é seguro, não trunca nada).
CREATE OR REPLACE FUNCTION public.admin_org_margin(
  p_from date, p_to date, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0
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
  LIMIT p_limit OFFSET p_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_org_margin(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_org_margin(date, date, integer, integer) TO authenticated;
