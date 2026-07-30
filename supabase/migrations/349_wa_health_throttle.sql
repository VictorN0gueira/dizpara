-- Fase 4 do plano Anti-ban v3: freio automático pela saúde. Reduz
-- velocidade e teto diário quando a nota de saúde cai — NUNCA pausa a
-- campanha (regra invariável do plano). O gatilho é o `score` agregado que
-- get_instance_health já calcula (migration 347); a intensidade do freio
-- varia por risk_profile (migration 348) — ver getHealthThrottle em
-- supabase/functions/_shared/risk-profile.ts.
--
-- get_instance_health deriva org_id de auth.uid() (RLS-style), mas
-- send-whatsapp roda como service_role, sem JWT de usuário — auth.uid()
-- é NULL nesse contexto e a função sempre voltaria NULL. Estende com um
-- p_org_id opcional, só aceito quando o caller é service_role (mesmo
-- padrão de bypass já usado em record_terms_acceptance/migration 348).
-- Comportamento pra `authenticated` (todo o frontend hoje) fica idêntico.

BEGIN;

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS throttle_reason text,
  ADD COLUMN IF NOT EXISTS throttle_until timestamptz;

COMMENT ON COLUMN public.whatsapp_instances.throttle_reason IS
  'Motivo do freio automático de saúde ativo agora (Fase 4 do plano Anti-ban v3), ou NULL se não há freio. Só informativo — o freio em si é recalculado a cada envio, não lido daqui.';
COMMENT ON COLUMN public.whatsapp_instances.throttle_until IS
  'Previsão de quando o freio se soltaria se o comportamento normalizasse agora — estimativa (score é uma janela de 7 dias), não uma trava com timer.';

-- CREATE OR REPLACE com uma lista de parâmetros diferente cria um OVERLOAD
-- novo em vez de substituir — ficariam get_instance_health(uuid) e
-- get_instance_health(uuid, uuid) coexistindo, e qualquer chamada com 1
-- argumento (todo call-site hoje) vira "function is not unique" (achado
-- real do dry-run desta migration). Precisa dropar a assinatura antiga
-- primeiro, mesmo padrão já usado em 347_delivery_rate_signal.sql pro
-- overload antigo de check_webhook_rate_limit.
DROP FUNCTION IF EXISTS public.get_instance_health(uuid);

CREATE OR REPLACE FUNCTION public.get_instance_health(
  p_instance_id uuid,
  p_org_id uuid DEFAULT NULL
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
  v_delivered_7d         int := 0;
  v_delivery_rate_pct    numeric := NULL;
BEGIN
  IF current_setting('role', true) = 'service_role' AND p_org_id IS NOT NULL THEN
    v_org := p_org_id;
  ELSE
    SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();
  END IF;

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
      'reply_rate_pct',           NULL,
      'delivery_rate_pct',        NULL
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

  -- Taxa de resposta 7d (migrations 263/271).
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

  -- Taxa de entrega 7d (Fase 2 do Anti-ban v3) — só conta recipients com
  -- wa_message_id preenchido, ou seja, enviados DEPOIS deste deploy; e
  -- delivered_at != NULL depende do ack real chegar via MESSAGES_UPDATE,
  -- que a Evolution normalmente confirma em segundos.
  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL AND cr.delivered_at IS NOT NULL)
  INTO v_sent_7d, v_delivered_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_delivery_rate_pct := ROUND(v_delivered_7d::numeric / v_sent_7d * 100, 1);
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

  IF v_reply_rate_pct IS NOT NULL THEN
    IF    v_reply_rate_pct < 2  THEN v_score := v_score - 25;
    ELSIF v_reply_rate_pct < 5  THEN v_score := v_score - 10;
    END IF;
  END IF;

  -- Penalidade por taxa de entrega baixa — sinal de soft-ban silencioso
  -- (a mensagem "sai" mas o destinatário nunca recebe o duplo-check).
  IF v_delivery_rate_pct IS NOT NULL THEN
    IF    v_delivery_rate_pct < 60 THEN v_score := v_score - 25;
    ELSIF v_delivery_rate_pct < 80 THEN v_score := v_score - 10;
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
    'reply_rate_pct',           v_reply_rate_pct,
    'delivery_rate_pct',        v_delivery_rate_pct
  );
END;
$$;

-- DROP FUNCTION acima apaga as ACLs também — regrava exatamente o que já
-- existia antes desta migration (confirmado via pg_proc.proacl em produção:
-- anon, authenticated e service_role tinham EXECUTE; anon nunca vaza dado
-- de verdade porque cai no ramo auth.uid() = NULL → NOT FOUND → NULL).
REVOKE ALL ON FUNCTION public.get_instance_health(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health(uuid, uuid) TO anon, authenticated, service_role;

COMMIT;
