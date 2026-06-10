-- supabase/migrations/173_analytics_rpcs.sql
--
-- 5 RPCs para o Analytics Dashboard (/dashboard aba Analytics).
-- Todas SECURITY DEFINER, lêem org_id do caller via auth.uid().
-- Parâmetros de período: p_start / p_end (timestamptz).
-- Parâmetro opcional p_user_id: NULL = toda a org; UUID = apenas esse membro.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. KPIs do período
--    Retorna: leads_count, conversion_rate, best_campaign_name,
--             best_campaign_delivery, ai_quals_used
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_kpis(
  p_start    timestamptz,
  p_end      timestamptz,
  p_user_id  uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org                  uuid;
  v_leads_count          bigint;
  v_novo                 bigint;
  v_qualificado          bigint;
  v_conversion_rate      numeric;
  v_best_campaign_name   text;
  v_best_delivery        numeric;
  v_ai_quals             bigint;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  -- Total de leads no período
  SELECT COUNT(*) INTO v_leads_count
  FROM leads
  WHERE org_id = v_org
    AND created_at >= p_start AND created_at <= p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  -- Contagem por status para calcular conversão
  SELECT
    COUNT(*) FILTER (WHERE status = 'novo'),
    COUNT(*) FILTER (WHERE status = 'qualificado')
  INTO v_novo, v_qualificado
  FROM leads
  WHERE org_id = v_org
    AND created_at >= p_start AND created_at <= p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  v_conversion_rate := CASE WHEN v_novo > 0
    THEN ROUND((v_qualificado::numeric / v_novo) * 100, 1)
    ELSE 0
  END;

  -- Melhor campanha do período (maior taxa de entrega)
  SELECT
    c.name,
    ROUND(c.sent_count::numeric / NULLIF(c.total_recipients, 0) * 100, 1)
  INTO v_best_campaign_name, v_best_delivery
  FROM campaigns c
  WHERE c.org_id = v_org
    AND c.status = 'concluida'
    AND c.started_at >= p_start AND c.started_at <= p_end
    AND (p_user_id IS NULL OR c.created_by = p_user_id)
  ORDER BY ROUND(c.sent_count::numeric / NULLIF(c.total_recipients, 0) * 100, 1) DESC NULLS LAST
  LIMIT 1;

  -- IA: soma das qualificações nas semanas que se sobrepõem ao período
  SELECT COALESCE(SUM(aq.count), 0) INTO v_ai_quals
  FROM ai_weekly_quota aq
  WHERE aq.org_id = v_org
    AND aq.week_start >= p_start::date
    AND aq.week_start <= p_end::date;

  RETURN jsonb_build_object(
    'leads_count',           v_leads_count,
    'conversion_rate',       v_conversion_rate,
    'best_campaign_name',    v_best_campaign_name,
    'best_campaign_delivery', v_best_delivery,
    'ai_quals_used',         v_ai_quals
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Funil de conversão
--    Retorna: [{ stage, count }] ordenado: novo → em_contato → qualificado → vendido
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_funnel(
  p_start    timestamptz,
  p_end      timestamptz,
  p_user_id  uuid DEFAULT NULL
) RETURNS TABLE(stage text, count bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org uuid;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  RETURN QUERY
  SELECT
    s.stage,
    COUNT(l.id)::bigint
  FROM (VALUES
    ('novo'::text, 1),
    ('em_contato',  2),
    ('qualificado', 3),
    ('vendido',     4)
  ) AS s(stage, ord)
  LEFT JOIN leads l
    ON l.org_id = v_org
    AND l.status = s.stage
    AND l.created_at >= p_start AND l.created_at <= p_end
    AND (p_user_id IS NULL OR l.assigned_to = p_user_id)
  GROUP BY s.stage, s.ord
  ORDER BY s.ord;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Leads por origem
--    Retorna: [{ source, count, pct }]
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_sources(
  p_start    timestamptz,
  p_end      timestamptz,
  p_user_id  uuid DEFAULT NULL
) RETURNS TABLE(source text, count bigint, pct numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org   uuid;
  v_total bigint;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  SELECT COUNT(*) INTO v_total
  FROM leads
  WHERE org_id = v_org
    AND created_at >= p_start AND created_at <= p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  RETURN QUERY
  SELECT
    COALESCE(l.source, 'manual') AS source,
    COUNT(*)::bigint,
    ROUND(COUNT(*)::numeric / NULLIF(v_total, 0) * 100, 1)
  FROM leads l
  WHERE l.org_id = v_org
    AND l.created_at >= p_start AND l.created_at <= p_end
    AND (p_user_id IS NULL OR l.assigned_to = p_user_id)
  GROUP BY COALESCE(l.source, 'manual')
  ORDER BY COUNT(*) DESC;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Top campanhas
--    Retorna: [{ id, name, channel, sent_count, delivery_pct, open_pct }]
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_top_campaigns(
  p_start    timestamptz,
  p_end      timestamptz,
  p_user_id  uuid DEFAULT NULL,
  p_limit    int  DEFAULT 5
) RETURNS TABLE(
  id           uuid,
  name         text,
  channel      text,
  sent_count   int,
  delivery_pct numeric,
  open_pct     numeric
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org uuid;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.name,
    c.channel,
    c.sent_count,
    ROUND(c.sent_count::numeric / NULLIF(c.total_recipients, 0) * 100, 1) AS delivery_pct,
    ROUND(c.open_count::numeric  / NULLIF(c.sent_count, 0)        * 100, 1) AS open_pct
  FROM campaigns c
  WHERE c.org_id = v_org
    AND c.status = 'concluida'
    AND c.started_at >= p_start AND c.started_at <= p_end
    AND (p_user_id IS NULL OR c.created_by = p_user_id)
  ORDER BY c.sent_count DESC NULLS LAST
  LIMIT p_limit;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Atividade do time (admin/owner only)
--    Retorna: [{ user_id, member_name, leads_assigned, campaigns_created }]
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_team(
  p_start timestamptz,
  p_end   timestamptz
) RETURNS TABLE(
  user_id           uuid,
  member_name       text,
  leads_assigned    bigint,
  campaigns_created bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org  uuid;
  v_role text;
BEGIN
  SELECT org_id, role INTO v_org, v_role FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;
  IF v_role NOT IN ('owner', 'admin') THEN RAISE EXCEPTION 'Permissão negada'; END IF;

  RETURN QUERY
  SELECT
    p.id                   AS user_id,
    p.name                 AS member_name,
    COUNT(DISTINCT l.id)   AS leads_assigned,
    COUNT(DISTINCT c.id)   AS campaigns_created
  FROM profiles p
  LEFT JOIN leads l
    ON l.assigned_to = p.id
    AND l.org_id = v_org
    AND l.created_at >= p_start AND l.created_at <= p_end
  LEFT JOIN campaigns c
    ON c.created_by = p.id
    AND c.org_id = v_org
    AND c.created_at >= p_start AND c.created_at <= p_end
  WHERE p.org_id = v_org
  GROUP BY p.id, p.name
  ORDER BY COUNT(DISTINCT l.id) DESC;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Score de IA no período (para o donut Hot/Warm/Cold filtrado por datas)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_ai_qualify(
  p_start    timestamptz,
  p_end      timestamptz,
  p_user_id  uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_hot  bigint; v_warm bigint; v_cold bigint; v_total bigint; v_avg numeric;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  IF v_org IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  SELECT
    COUNT(*) FILTER (WHERE lead_score >= 71),
    COUNT(*) FILTER (WHERE lead_score >= 41 AND lead_score <= 70),
    COUNT(*) FILTER (WHERE lead_score IS NOT NULL AND lead_score < 41),
    COUNT(*) FILTER (WHERE lead_score IS NOT NULL),
    COALESCE(ROUND(AVG(lead_score) FILTER (WHERE lead_score IS NOT NULL), 1), 0)
  INTO v_hot, v_warm, v_cold, v_total, v_avg
  FROM leads
  WHERE org_id = v_org
    AND created_at >= p_start AND created_at <= p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  RETURN jsonb_build_object(
    'hot',   v_hot,
    'warm',  v_warm,
    'cold',  v_cold,
    'total', v_total,
    'avg',   v_avg
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Permissões
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.get_analytics_kpis(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_funnel(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_sources(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_top_campaigns(timestamptz, timestamptz, uuid, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_team(timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_ai_qualify(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_analytics_kpis(timestamptz, timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_funnel(timestamptz, timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_sources(timestamptz, timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_top_campaigns(timestamptz, timestamptz, uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_team(timestamptz, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_ai_qualify(timestamptz, timestamptz, uuid) TO authenticated;
