-- Migration 495: atribuição de custo de Places API por monitor do Radar +
-- 2 RPCs de overview pro painel /admin/radar.
--
-- Ver docs/superpowers/specs/2026-09-06-admin-radar-panel-design.md pro
-- raciocínio completo.

ALTER TABLE public.places_api_usage_log
  ADD COLUMN radar_monitor_id uuid REFERENCES public.radar_monitors(id) ON DELETE SET NULL;

CREATE INDEX idx_places_api_usage_log_radar_monitor
  ON public.places_api_usage_log (radar_monitor_id) WHERE radar_monitor_id IS NOT NULL;

-- Tabela paginada: todos os monitores de todas as orgs, com custo de
-- Places API atribuído (janela de p_days, mesma convenção de
-- admin_places_api_usage) e total_count via window function (evita 2ª
-- query no frontend só pra saber o nº de páginas).
CREATE OR REPLACE FUNCTION public.admin_radar_monitors_overview(
  p_page int DEFAULT 1, p_page_size int DEFAULT 25, p_days int DEFAULT 30
)
RETURNS TABLE(
  monitor_id uuid, org_id uuid, org_name text,
  query text, location text, active boolean,
  last_scan_at timestamptz, next_scan_at timestamptz, scan_interval_days int,
  cost_usd numeric, total_count bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT m.id, m.org_id, o.name, m.query, m.location, m.active,
         m.last_scan_at, m.next_scan_at, m.scan_interval_days,
         COALESCE(SUM(l.cost_usd) FILTER (
           WHERE l.match_type = 'miss' AND l.created_at > now() - (p_days || ' days')::interval
         ), 0),
         count(*) OVER ()
  FROM public.radar_monitors m
  JOIN public.organizations o ON o.id = m.org_id
  LEFT JOIN public.places_api_usage_log l ON l.radar_monitor_id = m.id
  GROUP BY m.id, o.name
  ORDER BY m.active DESC, m.last_scan_at DESC NULLS LAST
  OFFSET (p_page - 1) * p_page_size LIMIT p_page_size;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_radar_monitors_overview(int, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_radar_monitors_overview(int, int, int) TO authenticated;

-- Cards de resumo (sem paginação).
CREATE OR REPLACE FUNCTION public.admin_radar_summary(p_days int DEFAULT 30)
RETURNS TABLE(total_monitors bigint, active_monitors bigint, total_cost_usd numeric, distinct_orgs bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT
    (SELECT count(*) FROM public.radar_monitors),
    (SELECT count(*) FROM public.radar_monitors WHERE active),
    (SELECT COALESCE(SUM(cost_usd), 0) FROM public.places_api_usage_log
       WHERE radar_monitor_id IS NOT NULL AND match_type = 'miss'
         AND created_at > now() - (p_days || ' days')::interval),
    (SELECT count(DISTINCT org_id) FROM public.radar_monitors WHERE active);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_radar_summary(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_radar_summary(int) TO authenticated;
