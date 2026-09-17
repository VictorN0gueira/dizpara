-- Migration 514 — da paginacao real a admin_revenue_movements, que ate
-- aqui trazia o periodo inteiro de uma vez (a "paginacao" no frontend era
-- so slice client-side de um array ja 100% carregado -- achado real da
-- auditoria de paginacao, ver docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md).
--
-- A assinatura muda de 2 pra 4 parametros (date, date) -> (date, date,
-- integer, integer) -- uma funcao DIFERENTE aos olhos do Postgres (que
-- identifica funcao por nome+tipos dos parametros). Por isso o DROP
-- explicito abaixo: sem ele, a versao de 2 parametros ficaria orfa no
-- banco, ainda chamavel, sem manutencao.
--
-- Logica de deteccao de evento (entrada/saida/troca_plano via LAG sobre
-- billing_daily_snapshot) colada integralmente da versao viva (migration
-- 497) -- so reestruturada em duas CTEs (ranked -> filtered) pra poder
-- envolver com o CTE de total/paginacao no final, sem mudar a logica de
-- deteccao em si. O calculo de prev_plan/prev_mrr/prev_is_paying via LAG
-- PRECISA rodar sobre TODO o historico da entidade (particionado, sem
-- filtro de data) antes do filtro por p_from/p_to -- por isso a paginacao
-- (LIMIT/OFFSET) so entra na ultima etapa (filtered), nunca antes.
DROP FUNCTION IF EXISTS public.admin_revenue_movements(date, date);

CREATE OR REPLACE FUNCTION public.admin_revenue_movements(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20
)
RETURNS TABLE(
  event_date date,
  org_id uuid,
  org_name text,
  event_type text,
  plan_before text,
  plan_after text,
  mrr_before_cents integer,
  mrr_after_cents integer,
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
  ),
  filtered AS (
    SELECT
      r.snapshot_date,
      r.org_id,
      CASE
        WHEN r.is_paying AND NOT COALESCE(r.prev_is_paying, false) THEN 'entrada'
        WHEN NOT r.is_paying AND COALESCE(r.prev_is_paying, false) THEN 'saida'
        WHEN r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL THEN 'troca_plano'
        ELSE NULL
      END AS event_type,
      r.prev_plan,
      r.plan,
      COALESCE(r.prev_mrr, 0) AS prev_mrr,
      r.mrr_cents
    FROM ranked r
    WHERE r.snapshot_date >= p_from AND r.snapshot_date <= p_to
      AND (
        (r.is_paying AND NOT COALESCE(r.prev_is_paying, false)) OR
        (NOT r.is_paying AND COALESCE(r.prev_is_paying, false)) OR
        (r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL)
      )
  ),
  total AS (SELECT COUNT(*) AS n FROM filtered)
  SELECT
    f.snapshot_date,
    f.org_id,
    COALESCE(o.name, 'Org excluída'),
    f.event_type,
    f.prev_plan,
    f.plan,
    f.prev_mrr,
    f.mrr_cents,
    total.n
  FROM filtered f
  LEFT JOIN public.organizations o ON o.id = f.org_id
  CROSS JOIN total
  ORDER BY f.snapshot_date DESC
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_movements(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_movements(date, date, integer, integer) TO authenticated;
