-- Migration 180: Melhorias de Analytics
-- 1. get_analytics_kpis: adiciona comparação com período anterior (p_prev_start / p_prev_end opcionais)
-- 2. get_analytics_leads_over_time: nova RPC — leads capturados por dia no período

CREATE OR REPLACE FUNCTION public.get_analytics_kpis(
  p_start      timestamptz,
  p_end        timestamptz,
  p_user_id    uuid         DEFAULT NULL,
  p_prev_start timestamptz  DEFAULT NULL,
  p_prev_end   timestamptz  DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org              uuid;
  v_leads_count      int     := 0;
  v_novo             int     := 0;
  v_qualificado      int     := 0;
  v_conversion_rate  numeric := 0;
  v_best_name        text;
  v_best_delivery    numeric;
  v_ai_quals         int     := 0;
  v_prev_leads       int     := 0;
  v_prev_novo        int     := 0;
  v_prev_qualificado int     := 0;
  v_prev_conversion  numeric := 0;
  v_prev_ai_quals    int     := 0;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();

  -- ── Período atual ──────────────────────────────────────────────────────────
  SELECT COUNT(*) INTO v_leads_count FROM leads
  WHERE org_id = v_org AND created_at BETWEEN p_start AND p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  SELECT COUNT(*) INTO v_novo FROM leads
  WHERE org_id = v_org AND status = 'novo'
    AND created_at BETWEEN p_start AND p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  SELECT COUNT(*) INTO v_qualificado FROM leads
  WHERE org_id = v_org AND status = 'qualificado'
    AND created_at BETWEEN p_start AND p_end
    AND (p_user_id IS NULL OR assigned_to = p_user_id);

  v_conversion_rate := CASE WHEN v_novo > 0
    THEN ROUND((v_qualificado::numeric / v_novo) * 100, 1) ELSE 0 END;

  SELECT name, ROUND(sent_count::numeric / NULLIF(total_recipients, 0) * 100, 1)
  INTO v_best_name, v_best_delivery
  FROM campaigns
  WHERE org_id = v_org AND status = 'concluida'
    AND started_at BETWEEN p_start AND p_end
    AND (p_user_id IS NULL OR created_by = p_user_id)
  ORDER BY ROUND(sent_count::numeric / NULLIF(total_recipients, 0) * 100, 1) DESC
  LIMIT 1;

  SELECT COALESCE(SUM(count), 0) INTO v_ai_quals
  FROM ai_weekly_quota
  WHERE org_id = v_org
    AND week_start >= p_start::date AND week_start <= p_end::date;

  -- ── Período anterior (apenas se as datas forem fornecidas) ─────────────────
  IF p_prev_start IS NOT NULL AND p_prev_end IS NOT NULL THEN

    SELECT COUNT(*) INTO v_prev_leads FROM leads
    WHERE org_id = v_org AND created_at BETWEEN p_prev_start AND p_prev_end
      AND (p_user_id IS NULL OR assigned_to = p_user_id);

    SELECT COUNT(*) INTO v_prev_novo FROM leads
    WHERE org_id = v_org AND status = 'novo'
      AND created_at BETWEEN p_prev_start AND p_prev_end
      AND (p_user_id IS NULL OR assigned_to = p_user_id);

    SELECT COUNT(*) INTO v_prev_qualificado FROM leads
    WHERE org_id = v_org AND status = 'qualificado'
      AND created_at BETWEEN p_prev_start AND p_prev_end
      AND (p_user_id IS NULL OR assigned_to = p_user_id);

    v_prev_conversion := CASE WHEN v_prev_novo > 0
      THEN ROUND((v_prev_qualificado::numeric / v_prev_novo) * 100, 1) ELSE 0 END;

    SELECT COALESCE(SUM(count), 0) INTO v_prev_ai_quals
    FROM ai_weekly_quota
    WHERE org_id = v_org
      AND week_start >= p_prev_start::date AND week_start <= p_prev_end::date;

  END IF;

  RETURN jsonb_build_object(
    'leads_count',            v_leads_count,
    'conversion_rate',        v_conversion_rate,
    'best_campaign_name',     v_best_name,
    'best_campaign_delivery', v_best_delivery,
    'ai_quals_used',          v_ai_quals,
    'prev_leads_count',       v_prev_leads,
    'prev_conversion_rate',   v_prev_conversion,
    'prev_ai_quals_used',     v_prev_ai_quals
  );
END;
$$;

-- ── Leads capturados por dia no período ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_analytics_leads_over_time(
  p_start   timestamptz,
  p_end     timestamptz,
  p_user_id uuid DEFAULT NULL
) RETURNS TABLE(day date, count bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  RETURN QUERY
  SELECT
    DATE(l.created_at AT TIME ZONE 'America/Sao_Paulo') AS day,
    COUNT(*)::bigint
  FROM leads l
  WHERE l.org_id = v_org
    AND l.created_at BETWEEN p_start AND p_end
    AND (p_user_id IS NULL OR l.assigned_to = p_user_id)
  GROUP BY DATE(l.created_at AT TIME ZONE 'America/Sao_Paulo')
  ORDER BY day;
END;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_leads_over_time FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_leads_over_time TO authenticated;
