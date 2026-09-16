-- Migration 497 — RPCs de leitura do painel /admin/financeiro + par
-- get/set do custo fixo da plataforma + reconstrução de histórico a partir
-- de faturas. Todas seguem o padrão de is_platform_admin() já usado em
-- admin_ai_usage/admin_places_api_usage (migrations 464/433/490).

-- ─── admin_revenue_overview: série mensal derivada do snapshot diário ──────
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
    SELECT month_start,
           SUM(mrr_cents) FILTER (WHERE rn = 1) AS mrr_cents,
           COUNT(*) FILTER (WHERE rn = 1 AND is_paying) AS paying_orgs
    FROM eom_snapshot
    WHERE rn = 1
    GROUP BY month_start
  ),
  -- entradas: entidade que não tinha snapshot pagante no mês anterior e passou a ter
  flags AS (
    SELECT month_start, entity_key,
           bool_or(is_paying) FILTER (WHERE rn = 1) AS paying_this_month
    FROM eom_snapshot
    GROUP BY month_start, entity_key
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

-- ─── admin_revenue_movements: quem entrou/saiu/trocou de plano no período ──
CREATE OR REPLACE FUNCTION public.admin_revenue_movements(p_from date, p_to date)
RETURNS TABLE(
  event_date date,
  org_id uuid,
  org_name text,
  event_type text,
  plan_before text,
  plan_after text,
  mrr_before_cents integer,
  mrr_after_cents integer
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
  WITH ranked AS (
    -- entity_key (não só org_id) pelo mesmo motivo de admin_revenue_overview:
    -- excluir uma org zera org_id (ON DELETE SET NULL) em TODAS as linhas
    -- históricas dela, inclusive eventos já mostrados no passado -- sem
    -- isso, um evento de "saída" já exibido ao admin sumiria silenciosamente
    -- depois da org ser excluída (achado real na re-revisão da Tarefa 5,
    -- 2026-09-16 -- mesma classe do achado crítico original, que não tinha
    -- sido propagada pra essa função irmã).
    SELECT s.*,
           COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) AS entity_key,
           LAG(s.plan) OVER w AS prev_plan, LAG(s.mrr_cents) OVER w AS prev_mrr,
           LAG(s.is_paying) OVER w AS prev_is_paying
    FROM public.billing_daily_snapshot s
    WINDOW w AS (PARTITION BY COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) ORDER BY s.snapshot_date)
  )
  SELECT
    r.snapshot_date,
    r.org_id,
    COALESCE(o.name, 'Org excluída'),
    CASE
      WHEN r.is_paying AND NOT COALESCE(r.prev_is_paying, false) THEN 'entrada'
      WHEN NOT r.is_paying AND COALESCE(r.prev_is_paying, false) THEN 'saida'
      WHEN r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL THEN 'troca_plano'
      ELSE NULL
    END AS event_type,
    r.prev_plan,
    r.plan,
    COALESCE(r.prev_mrr, 0),
    r.mrr_cents
  FROM ranked r
  LEFT JOIN public.organizations o ON o.id = r.org_id
  WHERE r.snapshot_date >= p_from AND r.snapshot_date <= p_to
    AND (
      (r.is_paying AND NOT COALESCE(r.prev_is_paying, false)) OR
      (NOT r.is_paying AND COALESCE(r.prev_is_paying, false)) OR
      (r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL)
    )
  ORDER BY r.snapshot_date DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_movements(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_movements(date, date) TO authenticated;

-- ─── admin_org_margin: receita - custo variavel - taxa Stripe, por cliente ──
-- SEM LIMIT fixo (paginação por parâmetro) — diferente de admin_ai_usage/
-- admin_places_api_usage, que hoje truncam em 50 silenciosamente.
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
      COALESCE(ROUND(places.cost_brl * 100), 0) AS places_cents,
      COALESCE(ROUND(ai.cost_brl * 100), 0) AS ai_cents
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

-- ─── admin_platform_result: consolidado + ponto de equilíbrio ──────────────
CREATE OR REPLACE FUNCTION public.admin_platform_result(p_from date, p_to date)
RETURNS TABLE(
  revenue_brl_cents bigint,
  variable_cost_brl_cents bigint,
  fee_brl_cents bigint,
  fixed_cost_brl_cents bigint,
  result_brl_cents bigint,
  paying_orgs integer,
  breakeven_customers numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_revenue bigint;
  v_fee bigint;
  v_places bigint;
  v_ai bigint;
  v_fixed bigint;
  v_fixed_raw text;
  v_paying integer;
  v_arpu numeric;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT COALESCE(SUM(amount_paid_cents), 0), COALESCE(SUM(fee_cents), 0)
    INTO v_revenue, v_fee
    FROM public.billing_invoices WHERE paid_at::date BETWEEN p_from AND p_to;

  -- Fallback de câmbio igual ao de admin_org_margin: cotação exata da data
  -- do gasto, senão a última conhecida. Câmbio 1:1 (fallback anterior desta
  -- função) subestimava o custo em ~5x e não deveria ter divergido do padrão
  -- da RPC irmã — achado da própria implementação desta tarefa.
  SELECT COALESCE(ROUND(SUM(p.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) * 100), 0)
    INTO v_places
    FROM public.places_api_usage_log p
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = p.created_at::date
    WHERE p.created_at::date BETWEEN p_from AND p_to AND p.match_type = 'miss';

  SELECT COALESCE(ROUND(SUM(a.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) * 100), 0)
    INTO v_ai
    FROM public.ai_usage_log a
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = a.created_at::date
    WHERE a.created_at::date BETWEEN p_from AND p_to;

  -- COALESCE aplicado FORA do SELECT (não dentro da lista) — se a linha
  -- ainda não existir em _system_config (antes do primeiro
  -- admin_set_platform_fixed_cost), o SELECT INTO não projeta nada e
  -- v_fixed fica NULL, não 16666; o COALESCE precisa vir depois, igual ao
  -- padrão já usado em admin_get_platform_fixed_cost.
  SELECT value INTO v_fixed_raw
    FROM public._system_config WHERE key = 'platform_fixed_cost_brl_cents';
  v_fixed := COALESCE(v_fixed_raw::bigint, 16666);

  SELECT COUNT(*) INTO v_paying
    FROM public.billing_daily_snapshot
    WHERE snapshot_date = p_to AND is_paying;

  v_arpu := CASE WHEN v_paying > 0 THEN v_revenue::numeric / v_paying ELSE 0 END;

  RETURN QUERY SELECT
    v_revenue, v_places + v_ai, v_fee, v_fixed,
    (v_revenue - v_places - v_ai - v_fee - v_fixed),
    v_paying,
    CASE WHEN v_arpu > 0 THEN ROUND(v_fixed / v_arpu, 1) ELSE NULL END;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_platform_result(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_platform_result(date, date) TO authenticated;

-- ─── Custo fixo da plataforma: get/set em _system_config ───────────────────
-- _system_config não tem NENHUMA policy (só service_role/SECURITY DEFINER
-- acessam) — por isso o par get/set, não select direto.
CREATE OR REPLACE FUNCTION public.admin_get_platform_fixed_cost()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_value text;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT value INTO v_value FROM public._system_config WHERE key = 'platform_fixed_cost_brl_cents';
  RETURN COALESCE(v_value::integer, 16666);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_platform_fixed_cost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_platform_fixed_cost() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_platform_fixed_cost(p_value_cents integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_value_cents < 0 THEN
    RAISE EXCEPTION 'Valor não pode ser negativo';
  END IF;
  INSERT INTO public._system_config (key, value, updated_at)
  VALUES ('platform_fixed_cost_brl_cents', p_value_cents::text, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_platform_fixed_cost(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_platform_fixed_cost(integer) TO authenticated;

-- ─── Backfill: reconstroi billing_daily_snapshot a partir de faturas pagas ──
-- Só cobre dias com pelo menos 1 fatura cobrindo aquele período — sem fatura
-- paga não há receita a reconstruir, e está correto não inventar um valor.
-- ON CONFLICT DO NOTHING: nunca sobrescreve um dia que o cron diário (mais
-- preciso — sabe de trial/past_due, que fatura sozinha não revela) já
-- tenha gravado de verdade.
--
-- SEM guarda interna de is_platform_admin(): diferente das outras RPCs de
-- leitura desta migration (chamadas direto pelo frontend com o JWT do
-- usuário comum), esta função é chamada EXCLUSIVAMENTE pela Edge Function
-- billing-backfill via ctx.adminClient — um client service_role puro
-- (supabase/functions/_shared/admin-auth.ts, requireAdmin()), sem o JWT do
-- admin propagado. O gate de autorização já acontece ali (JWT +
-- is_platform_admin, na camada do Edge Function) antes desta RPC ser
-- chamada. Uma guarda `IF NOT is_platform_admin()` aqui usaria auth.uid(),
-- que sob service_role puro resolve sempre NULL — `user_id = NULL` nunca é
-- verdadeiro (semântica de 3 valores do SQL), então a guarda SEMPRE
-- levantaria 'Acesso negado', mesmo pra chamada legítima do Edge Function
-- (achado real na revisão de qualidade da Tarefa 9, 2026-09-16: o
-- .rpc() não checava error, então essa falha passava silenciosa —
-- devolvia HTTP 200 como se o backfill tivesse rodado). Mesmo padrão de
-- platform_campaign_audience() (migrations 447/484, chamada por
-- send-platform-campaign/index.ts) e das ~10 RPCs chamadas via
-- ctx.adminClient em admin-actions/index.ts (add_extra_leads,
-- check_rate_limit, deduct_extra_leads, etc.) — nenhuma delas tem guarda
-- interna, todas confiam no gate já feito no Edge Function.
CREATE OR REPLACE FUNCTION public.admin_backfill_snapshot_from_invoices()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_min_date date;
  v_inserted integer;
BEGIN
  SELECT MIN(period_start)::date INTO v_min_date
    FROM public.billing_invoices WHERE org_id IS NOT NULL AND period_start IS NOT NULL;

  IF v_min_date IS NULL THEN
    RETURN 0; -- nenhuma fatura ingerida ainda
  END IF;

  WITH days AS (
    SELECT generate_series(v_min_date, CURRENT_DATE - 1, '1 day'::interval)::date AS d
  ),
  covered AS (
    -- billing_reason filtrado pra 'subscription_create'/'subscription_cycle':
    -- fatura de PRORAÇÃO ('subscription_update', troca de plano no meio do
    -- ciclo) tem period_start/period_end curto por natureza (o restante do
    -- ciclo atual, às vezes poucas horas) — mrr_cents_normalized(500 centavos
    -- em período de 1h) já vira ~360000 mesmo com o guard de
    -- normalizeInvoiceToMonthlyCents (achado real na revisão de qualidade da
    -- Tarefa 2, 2026-09-16). Fatura de proração é fato contábil real (fica em
    -- billing_invoices pra receita/admin_org_margin, que soma valor bruto
    -- pago, sem normalizar) mas não representa "o MRR daquele dia" e não deve
    -- alimentar a reconstrução de snapshot.
    SELECT d.d AS snapshot_date, i.org_id, i.plan, i.mrr_cents_normalized, i.currency,
           i.stripe_subscription_id,
           row_number() OVER (PARTITION BY d.d, i.org_id ORDER BY i.paid_at DESC) AS rn
    FROM days d
    JOIN public.billing_invoices i
      ON i.org_id IS NOT NULL
     AND i.period_start IS NOT NULL AND i.period_end IS NOT NULL
     AND i.billing_reason IN ('subscription_create', 'subscription_cycle')
     AND d.d >= i.period_start::date
     AND d.d <  i.period_end::date
  )
  INSERT INTO public.billing_daily_snapshot
    (snapshot_date, org_id, stripe_subscription_id, plan, status, mrr_cents, currency, is_paying)
  SELECT c.snapshot_date, c.org_id, c.stripe_subscription_id, c.plan, 'active',
         c.mrr_cents_normalized, c.currency, true
  FROM covered c
  WHERE c.rn = 1
  ON CONFLICT (snapshot_date, org_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_backfill_snapshot_from_invoices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_backfill_snapshot_from_invoices() TO service_role;
