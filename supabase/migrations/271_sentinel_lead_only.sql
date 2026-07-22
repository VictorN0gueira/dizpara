-- Migration 271: Sentinela de engajamento passa a contar só recipients 'lead'
--
-- Contexto: a Fase 5 do projeto de grupos de WhatsApp corrigiu send-whatsapp
-- para basear sentSinceBaseline numa contagem de campaign_recipients com
-- recipient_type='lead' (não mais campaigns.sent_count, que inclui grupo) —
-- grupo nunca recebe replied_at (whatsapp-webhook casa resposta só por
-- lead_id, e grupo tem lead_id NULL por design), então usar o sent_count
-- global faria qualquer campanha com 30+ envios a grupo ser pausada como
-- falso shadow-ban.
--
-- Esta migration corrige resume_campaign() (definida em 262) para a MESMA
-- base: hoje ela re-arma sentinel_baseline_sent = sent_count (global) ao
-- retomar de 'no_engagement'. Sem esse ajuste, o baseline re-armado ficaria
-- MAIOR que a contagem lead-only usada pelo send-whatsapp na próxima
-- invocação (sent_count global >= contagem lead-only sempre que a campanha
-- tem qualquer recipient de grupo), fazendo sentSinceBaseline ficar negativo
-- e desarmando a sentinela permanentemente para essa campanha após a
-- retomada — perde a proteção anti-ban original pros leads da campanha.

CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status           text;
  v_pause_reason      text;
  v_lead_sent_count   int;
BEGIN
  SELECT status, pause_reason INTO v_status, v_pause_reason
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  -- Mesma base usada pelo send-whatsapp: só recipients 'lead' enviados,
  -- nunca o sent_count global da campanha (que inclui grupo).
  SELECT count(*) INTO v_lead_sent_count
  FROM public.campaign_recipients
  WHERE campaign_id = p_id AND recipient_type = 'lead' AND status = 'enviado';

  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  UPDATE public.campaigns
  SET status              = 'enviando',
      pause_reason        = NULL,
      next_batch_at       = NULL,
      next_batch_step_id  = NULL,
      sentinel_baseline_sent = CASE WHEN v_pause_reason = 'no_engagement' THEN v_lead_sent_count ELSE sentinel_baseline_sent END,
      sentinel_baseline_at   = CASE WHEN v_pause_reason = 'no_engagement' THEN now() ELSE sentinel_baseline_at END
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.resume_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid) TO authenticated;

-- Mesma raiz: get_instance_health (migration 263) calcula reply_rate_pct
-- contando TODOS os recipients enviados nos últimos 7 dias no denominador,
-- incluindo grupo — que nunca tem replied_at. Isso deflaciona artificialmente
-- a taxa de resposta de qualquer chip usado também para disparo a grupo,
-- podendo aplicar a penalidade de -25/-10 do score de saúde sem sinal real
-- de shadow-ban. Filtra por recipient_type='lead' nos dois lados da conta,
-- igual ao ajuste do sentinela acima.
CREATE OR REPLACE FUNCTION public.get_instance_health(
  p_instance_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org                  uuid;
  v_status               text;
  v_connected_at         timestamptz;
  v_warmup_day           int;
  v_warmup_max           int;
  v_daily_sent           int;
  v_effective_max        int;
  v_max_failures         int;
  v_has_error            boolean;
  v_util_pct             numeric;
  v_score                int := 100;
  v_active_days_7d       int := 0;
  v_recently_reconnected boolean := false;
  v_sent_7d              int := 0;
  v_replied_7d           int := 0;
  v_reply_rate_pct       numeric := NULL;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();

  SELECT status, connected_at
  INTO v_status, v_connected_at
  FROM whatsapp_instances
  WHERE id = p_instance_id AND org_id = v_org;

  IF NOT FOUND THEN RETURN NULL; END IF;

  IF v_status != 'connected' THEN
    RETURN jsonb_build_object(
      'score',                    0,
      'status',                   v_status,
      'warmup_day',               NULL,
      'daily_sent',               0,
      'daily_max',                0,
      'max_consecutive_failures', 0,
      'has_error_campaign',       false,
      'utilization_pct',          0,
      'active_days_7d',           0,
      'recently_reconnected',     false,
      'reply_rate_pct',           NULL
    );
  END IF;

  v_warmup_day := GREATEST(1,
    (EXTRACT(epoch FROM (now() - v_connected_at)) / 86400)::int + 1
  );

  v_recently_reconnected := (
    v_connected_at IS NOT NULL AND
    v_connected_at > now() - INTERVAL '2 hours'
  );

  v_warmup_max := CASE
    WHEN v_warmup_day = 1        THEN 15
    WHEN v_warmup_day = 2        THEN 25
    WHEN v_warmup_day IN (3, 4)  THEN 50
    WHEN v_warmup_day IN (5, 6)  THEN 80
    WHEN v_warmup_day IN (7, 8)  THEN 150
    WHEN v_warmup_day IN (9, 10) THEN 250
    ELSE 1000
  END;

  SELECT COALESCE(SUM(
    CASE WHEN sent_today_date = CURRENT_DATE THEN sent_today ELSE 0 END
  ), 0)
  INTO v_daily_sent
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada', 'concluida');

  v_effective_max := v_warmup_max;

  SELECT
    COALESCE(MAX(consecutive_failures), 0),
    COALESCE(BOOL_OR(pause_reason = 'error'), false)
  INTO v_max_failures, v_has_error
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada');

  SELECT COUNT(DISTINCT DATE(cr.sent_at AT TIME ZONE 'America/Sao_Paulo'))::int
  INTO v_active_days_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado'
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  -- Taxa de resposta nos últimos 7 dias (migration 263). Filtrado também por
  -- recipient_type='lead' (migration 271) — grupo nunca recebe replied_at,
  -- então contá-lo no denominador deflacionaria a taxa sem sinal real.
  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead'),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.replied_at IS NOT NULL)
  INTO v_sent_7d, v_replied_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_reply_rate_pct := ROUND(v_replied_7d::numeric / v_sent_7d * 100, 1);
  END IF;

  v_util_pct := CASE
    WHEN v_effective_max > 0
    THEN ROUND(v_daily_sent::numeric / v_effective_max * 100, 1)
    ELSE 0
  END;

  IF v_warmup_day <= 3 THEN
    IF    v_util_pct > 80 THEN v_score := v_score - 20;
    ELSIF v_util_pct > 50 THEN v_score := v_score - 10;
    END IF;
  END IF;

  IF    v_util_pct > 90 THEN v_score := v_score - 20;
  ELSIF v_util_pct > 70 THEN v_score := v_score - 10;
  END IF;

  v_score := v_score - LEAST(v_max_failures * 8, 40);

  IF v_has_error THEN v_score := v_score - 40; END IF;

  IF v_active_days_7d >= 5 THEN
    v_score := v_score - LEAST((v_active_days_7d - 4) * 10, 30);
  END IF;

  -- Penalidade por taxa de resposta muito baixa (só considera com volume
  -- mínimo de 10 envios para não penalizar por amostra pequena/ruidosa).
  IF v_reply_rate_pct IS NOT NULL THEN
    IF    v_reply_rate_pct < 2  THEN v_score := v_score - 25;
    ELSIF v_reply_rate_pct < 5  THEN v_score := v_score - 10;
    END IF;
  END IF;

  v_score := GREATEST(0, LEAST(100, v_score));

  RETURN jsonb_build_object(
    'score',                    v_score,
    'status',                   v_status,
    'warmup_day',               v_warmup_day,
    'daily_sent',               v_daily_sent,
    'daily_max',                v_effective_max,
    'max_consecutive_failures', v_max_failures,
    'has_error_campaign',       v_has_error,
    'utilization_pct',          v_util_pct,
    'active_days_7d',           v_active_days_7d,
    'recently_reconnected',     v_recently_reconnected,
    'reply_rate_pct',           v_reply_rate_pct
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_instance_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health TO authenticated;
