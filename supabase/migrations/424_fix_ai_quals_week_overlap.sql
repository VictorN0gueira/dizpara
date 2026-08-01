-- Achado 27.14 (Ultimate Code Review, MÉDIO): get_analytics_kpis filtrava
-- `week_start >= p_start::date AND week_start <= p_end::date` — containment
-- estrito da DATA DE INÍCIO da semana dentro do período, não overlap real.
-- ai_weekly_quota.week_start é sempre uma segunda-feira (date_trunc('week',
-- ...)) e cada linha representa uma semana inteira de 7 dias (week_start até
-- week_start+6, ver migration 306). Um período "últimos 7 dias" quarta-a-
-- quarta cruza DUAS semanas-calendário — a semana corrente começou antes de
-- p_start (segunda) mas tem uso registrado dentro do período (quarta a
-- quarta). Com containment estrito essa linha é excluída inteira: o widget
-- mostra 0 IA usada mesmo a org tendo gasto 400 qualificações naquela janela.
--
-- Fix: condição de overlap real entre [week_start, week_start+6] e
-- [p_start, p_end] — inclui a semana se qualquer parte dela cair dentro do
-- período pedido.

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

  -- Fix 27.14: overlap real, não containment do início da semana.
  SELECT COALESCE(SUM(count), 0) INTO v_ai_quals
  FROM ai_weekly_quota
  WHERE org_id = v_org
    AND week_start <= p_end::date
    AND (week_start + 6) >= p_start::date;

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

    -- Fix 27.14: mesmo overlap real pro período anterior.
    SELECT COALESCE(SUM(count), 0) INTO v_prev_ai_quals
    FROM ai_weekly_quota
    WHERE org_id = v_org
      AND week_start <= p_prev_end::date
      AND (week_start + 6) >= p_prev_start::date;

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
