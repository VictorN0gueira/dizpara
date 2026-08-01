-- Achado 27.3 (Ultimate Code Review, ALTO): conversion_rate divide pelo
-- denominador errado. get_analytics_kpis (migration 173, replicado em 180)
-- calcula v_conversion_rate = v_qualificado / v_novo, onde v_novo são os
-- leads que AINDA estão em status='novo' — não o total de leads do
-- período. Org com 100 leads todos já qualificados no período →
-- v_novo=0 → conversão mostrada é 0% (deveria ser ~100%). Org com 10 em
-- 'novo' e 30 'qualificado' → 300%. Mesmo bug replicado no cálculo do
-- período anterior (v_prev_conversion / v_prev_novo). É o KPI de destaque
-- do Analytics — o denominador correto (v_leads_count / v_prev_leads,
-- total de leads do período) já é calculado algumas linhas acima.
--
-- Único caller real: AnalyticsTab.tsx (get_analytics_kpis com 5 params).

CREATE OR REPLACE FUNCTION public.get_analytics_kpis(
  p_start        timestamptz,
  p_end          timestamptz,
  p_user_id      uuid DEFAULT NULL::uuid,
  p_prev_start   timestamptz DEFAULT NULL::timestamptz,
  p_prev_end     timestamptz DEFAULT NULL::timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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

  -- ── Período atual ──────────────────────────────────────────────────────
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

  -- Fix 27.3: denominador é o total de leads do período, não os que ainda
  -- estão em 'novo'.
  v_conversion_rate := CASE WHEN v_leads_count > 0
    THEN ROUND((v_qualificado::numeric / v_leads_count) * 100, 1) ELSE 0 END;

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

  -- ── Período anterior (apenas se as datas forem fornecidas) ──────────────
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

    -- Fix 27.3: mesmo denominador correto pro período anterior.
    v_prev_conversion := CASE WHEN v_prev_leads > 0
      THEN ROUND((v_prev_qualificado::numeric / v_prev_leads) * 100, 1) ELSE 0 END;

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
$function$;
