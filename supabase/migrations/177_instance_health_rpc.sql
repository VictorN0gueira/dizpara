-- Migration 177: RPC get_instance_health
-- Calcula score de saúde (0-100) de uma instância WhatsApp com base em dados existentes.
-- Sem nova coluna — usa whatsapp_instances, campaigns, warmup logic.
-- SECURITY DEFINER garante que só dados da org do auth.uid() são retornados.

CREATE OR REPLACE FUNCTION public.get_instance_health(
  p_instance_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org            uuid;
  v_status         text;
  v_connected_at   timestamptz;
  v_warmup_day     int;
  v_warmup_max     int;
  v_daily_sent     int;
  v_effective_max  int;
  v_max_failures   int;
  v_has_error      boolean;
  v_util_pct       numeric;
  v_score          int := 100;
BEGIN
  -- Resolve org do usuário autenticado
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();

  -- Busca instância garantindo ownership (IDOR guard)
  SELECT status, connected_at
  INTO v_status, v_connected_at
  FROM whatsapp_instances
  WHERE id = p_instance_id AND org_id = v_org;

  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Desconectada = score 0 imediatamente
  IF v_status != 'connected' THEN
    RETURN jsonb_build_object(
      'score', 0,
      'status', v_status,
      'warmup_day', NULL,
      'daily_sent', 0,
      'daily_max', 0,
      'max_consecutive_failures', 0,
      'has_error_campaign', false,
      'utilization_pct', 0
    );
  END IF;

  -- Dia de aquecimento (começa no 1)
  v_warmup_day := GREATEST(1,
    (EXTRACT(epoch FROM (now() - v_connected_at)) / 86400)::int + 1
  );

  -- Teto de mensagens por dia conforme cronograma de warmup (_shared/warmup.ts)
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

  -- Utilização percentual
  v_util_pct := CASE
    WHEN v_effective_max > 0
    THEN ROUND(v_daily_sent::numeric / v_effective_max * 100, 1)
    ELSE 0
  END;

  -- ── Cálculo do score ──────────────────────────────────────────────────────

  -- Penalidade extra nos primeiros 3 dias de warmup (número mais sensível)
  IF v_warmup_day <= 3 THEN
    IF    v_util_pct > 80 THEN v_score := v_score - 20;
    ELSIF v_util_pct > 50 THEN v_score := v_score - 10;
    END IF;
  END IF;

  -- Penalidade por utilização geral
  IF    v_util_pct > 90 THEN v_score := v_score - 20;
  ELSIF v_util_pct > 70 THEN v_score := v_score - 10;
  END IF;

  -- Penalidade por falhas consecutivas (-8 por falha, máx -40)
  v_score := v_score - LEAST(v_max_failures * 8, 40);

  -- Penalidade por circuit-breaker ativado (pause_reason='error')
  IF v_has_error THEN v_score := v_score - 40; END IF;

  -- Garantir intervalo [0, 100]
  v_score := GREATEST(0, LEAST(100, v_score));

  RETURN jsonb_build_object(
    'score',                   v_score,
    'status',                  v_status,
    'warmup_day',              v_warmup_day,
    'daily_sent',              v_daily_sent,
    'daily_max',               v_effective_max,
    'max_consecutive_failures', v_max_failures,
    'has_error_campaign',      v_has_error,
    'utilization_pct',         v_util_pct
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_instance_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health TO authenticated;
