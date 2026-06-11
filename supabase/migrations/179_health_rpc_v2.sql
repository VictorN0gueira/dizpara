-- Migration 179: Health RPC v2
-- Adiciona active_days_7d (dias com disparo nos últimos 7) e recently_reconnected
-- (instância reconectada há menos de 2h). Inclui penalidade para disparos em dias
-- consecutivos — padrão que aumenta significativamente o risco de ban da Meta.
-- Retrocompatível: retorna todos os campos anteriores + 2 novos.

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
BEGIN
  -- Resolve org do usuário autenticado (IDOR guard)
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();

  -- Busca instância garantindo ownership
  SELECT status, connected_at
  INTO v_status, v_connected_at
  FROM whatsapp_instances
  WHERE id = p_instance_id AND org_id = v_org;

  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Desconectada = score 0 (retorna novos campos com zero)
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
      'recently_reconnected',     false
    );
  END IF;

  -- Dia de aquecimento (começa no 1)
  v_warmup_day := GREATEST(1,
    (EXTRACT(epoch FROM (now() - v_connected_at)) / 86400)::int + 1
  );

  -- Reconectada recentemente (< 2 horas) — sinal de possível ban/restrição
  v_recently_reconnected := (
    v_connected_at IS NOT NULL AND
    v_connected_at > now() - INTERVAL '2 hours'
  );

  -- Teto de mensagens por dia (cronograma de warmup)
  v_warmup_max := CASE
    WHEN v_warmup_day = 1        THEN 15
    WHEN v_warmup_day = 2        THEN 25
    WHEN v_warmup_day IN (3, 4)  THEN 50
    WHEN v_warmup_day IN (5, 6)  THEN 80
    WHEN v_warmup_day IN (7, 8)  THEN 150
    WHEN v_warmup_day IN (9, 10) THEN 250
    ELSE 1000
  END;

  -- Total enviado hoje em todas as campanhas desta instância
  SELECT COALESCE(SUM(
    CASE WHEN sent_today_date = CURRENT_DATE THEN sent_today ELSE 0 END
  ), 0)
  INTO v_daily_sent
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada', 'concluida');

  v_effective_max := v_warmup_max;

  -- Pior nível de falhas consecutivas + flag de campanha em erro
  SELECT
    COALESCE(MAX(consecutive_failures), 0),
    COALESCE(BOOL_OR(pause_reason = 'error'), false)
  INTO v_max_failures, v_has_error
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada');

  -- Dias com envios nos últimos 7 dias (contagem de dias distintos com ao menos 1 envio)
  -- Usa sent_at da campaign_recipients para precisão real (não estimativa de campanha)
  SELECT COUNT(DISTINCT DATE(cr.sent_at AT TIME ZONE 'America/Sao_Paulo'))::int
  INTO v_active_days_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado'
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  -- Utilização percentual
  v_util_pct := CASE
    WHEN v_effective_max > 0
    THEN ROUND(v_daily_sent::numeric / v_effective_max * 100, 1)
    ELSE 0
  END;

  -- ── Cálculo do score ──────────────────────────────────────────────────────

  -- Penalidade extra nos primeiros 3 dias de warmup
  IF v_warmup_day <= 3 THEN
    IF    v_util_pct > 80 THEN v_score := v_score - 20;
    ELSIF v_util_pct > 50 THEN v_score := v_score - 10;
    END IF;
  END IF;

  -- Penalidade por utilização geral
  IF    v_util_pct > 90 THEN v_score := v_score - 20;
  ELSIF v_util_pct > 70 THEN v_score := v_score - 10;
  END IF;

  -- Penalidade por falhas consecutivas (-8/falha, máx -40)
  v_score := v_score - LEAST(v_max_failures * 8, 40);

  -- Penalidade por circuit-breaker ativado
  IF v_has_error THEN v_score := v_score - 40; END IF;

  -- Penalidade por dias consecutivos de disparo (acima de 4 dias = risco crescente)
  -- Dia 5 → -10, dia 6 → -20, dia 7 → -30 (teto)
  -- Baseado em evidências: número disparando por 5+ dias seguidos tem risco elevado de ban
  IF v_active_days_7d >= 5 THEN
    v_score := v_score - LEAST((v_active_days_7d - 4) * 10, 30);
  END IF;

  -- Garantir intervalo [0, 100]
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
    'recently_reconnected',     v_recently_reconnected
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_instance_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health TO authenticated;
