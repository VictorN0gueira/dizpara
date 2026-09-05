-- Migration 490 — achado pendente da Fase 10 (Admin Sistema) da
-- mega-auditoria "de cabo a rabo": 3 RPCs de métricas agregam per_org sem
-- nenhum LIMIT — bomba-relógio de performance/payload conforme a base de
-- orgs cresce (não é problema hoje, pré-lançamento público). Cada
-- CREATE OR REPLACE abaixo foi conferido contra pg_get_functiondef() ao
-- vivo antes de escrever — só a subquery per_org ganha ORDER BY + LIMIT 50
-- (mesma métrica que já ordenava o jsonb_agg externo), todo o resto é
-- idêntico à versão em produção.

CREATE OR REPLACE FUNCTION public.admin_ai_usage(p_days integer DEFAULT 30)
RETURNS TABLE(total_cost_usd numeric, total_calls bigint, calls_unknown_price bigint, per_site jsonb, per_org jsonb, daily_trend jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(l.cost_usd), 0),
    COUNT(*),
    COUNT(*) FILTER (WHERE NOT l.cost_known),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'usage_site', s.usage_site, 'calls', s.calls, 'cost_usd', s.cost_usd
      ) ORDER BY s.cost_usd DESC)
      FROM (
        SELECT sub.usage_site, COUNT(*) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY sub.usage_site
      ) s
    ) AS per_site,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id, 'org_name', o.org_name, 'calls', o.calls, 'cost_usd', o.cost_usd
      ) ORDER BY o.cost_usd DESC)
      FROM (
        SELECT org.id AS org_id, org.name AS org_name, COUNT(sub.id) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
        ORDER BY cost_usd DESC
        LIMIT 50
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object('date', d.date, 'cost_usd', d.cost_usd) ORDER BY d.date)
      FROM (
        SELECT DATE(sub.created_at) AS date, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.ai_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_places_api_usage(p_days integer DEFAULT 30)
RETURNS TABLE(total_searches bigint, real_calls bigint, cache_hits_exact bigint, cache_hits_trigram bigint, cache_hits_embedding bigint, total_cost_usd numeric, total_saved_usd numeric, per_org jsonb, daily_trend jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE l.match_type = 'miss'),
    COUNT(*) FILTER (WHERE l.match_type = 'exact'),
    COUNT(*) FILTER (WHERE l.match_type = 'trigram'),
    COUNT(*) FILTER (WHERE l.match_type = 'embedding'),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type = 'miss'), 0),
    COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type != 'miss'), 0),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id,
        'org_name', o.org_name,
        'searches', o.searches,
        'real_calls', o.real_calls,
        'cache_hits', o.cache_hits,
        'cost_usd', o.cost_usd,
        'saved_usd', o.saved_usd
      ) ORDER BY o.searches DESC)
      FROM (
        SELECT
          org.id AS org_id,
          org.name AS org_name,
          COUNT(sub.id) AS searches,
          COUNT(sub.id) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(sub.id) FILTER (WHERE sub.match_type != 'miss') AS cache_hits,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type = 'miss'), 0) AS cost_usd,
          COALESCE(SUM(sub.cost_usd) FILTER (WHERE sub.match_type != 'miss'), 0) AS saved_usd
        FROM public.places_api_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
        ORDER BY searches DESC
        LIMIT 50
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'date', d.date,
        'real_calls', d.real_calls,
        'cache_hits', d.cache_hits
      ) ORDER BY d.date)
      FROM (
        SELECT
          DATE(sub.created_at) AS date,
          COUNT(*) FILTER (WHERE sub.match_type = 'miss') AS real_calls,
          COUNT(*) FILTER (WHERE sub.match_type != 'miss') AS cache_hits
        FROM public.places_api_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.places_api_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_business_overview()
RETURNS TABLE(total_leads bigint, leads_today bigint, total_campaigns bigint, campaigns_active bigint, per_org jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    (SELECT count(*) FROM public.leads),
    (SELECT count(*) FROM public.leads WHERE created_at > now() - interval '24 hours'),
    (SELECT count(*) FROM public.campaigns),
    (SELECT count(*) FROM public.campaigns WHERE status IN ('processando', 'enviando')),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', ov.org_id,
        'org_name', ov.org_name,
        'total_leads', ov.total_leads,
        'leads_today', ov.leads_today,
        'total_campaigns', ov.total_campaigns,
        'campaigns_active', ov.campaigns_active
      ))
      FROM (
        SELECT
          o.id AS org_id,
          o.name AS org_name,
          COALESCE(l.total, 0) AS total_leads,
          COALESCE(l.today, 0) AS leads_today,
          COALESCE(c.total, 0) AS total_campaigns,
          COALESCE(c.active, 0) AS campaigns_active
        FROM public.organizations o
        LEFT JOIN (
          SELECT org_id, count(*) AS total,
                 count(*) FILTER (WHERE created_at > now() - interval '24 hours') AS today
          FROM public.leads GROUP BY org_id
        ) l ON l.org_id = o.id
        LEFT JOIN (
          SELECT org_id, count(*) AS total,
                 count(*) FILTER (WHERE status IN ('processando', 'enviando')) AS active
          FROM public.campaigns GROUP BY org_id
        ) c ON c.org_id = o.id
        ORDER BY COALESCE(l.total, 0) DESC
        LIMIT 50
      ) ov
    );
END;
$function$;
