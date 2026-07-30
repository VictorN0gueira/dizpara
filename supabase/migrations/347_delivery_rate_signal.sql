-- Fase 2 do plano Anti-ban v3 (2026-07-30): a Evolution já assina o evento
-- MESSAGES_UPDATE (recibos de entrega/leitura), mas whatsapp-webhook o
-- descarta explicitamente. Taxa de entrega (double-tick) é apontada pela
-- pesquisa como o melhor early-warning de shadow-ban que existe — cai
-- ANTES do ban. Hoje o campaign_recipients.status='enviado' é otimista,
-- carimbado no momento do envio, nunca confirmado pelo ack real.

-- 1) Colunas de correlação envio↔recibo.
ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS wa_message_id text,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS read_at timestamptz;

-- Índice parcial — só recipients com id de mensagem gravado (a maioria das
-- linhas antigas nunca terá, e não precisa: o webhook só busca por esse id).
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_wa_message_id
  ON public.campaign_recipients (wa_message_id)
  WHERE wa_message_id IS NOT NULL;

-- 2) Orçamento próprio de rate-limit pra MESSAGES_UPDATE — preserva o
-- motivo já documentado em whatsapp-webhook/index.ts: uma rajada de
-- recibos não pode consumir o mesmo orçamento das mensagens reais
-- (MESSAGES_UPSERT), senão cliques em massa em campanha com botões podem
-- ser descartados pelo limite e a sentinela de engajamento interpretaria
-- como falso shadow-ban.
ALTER TABLE public.webhook_rate_counters
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'message';

ALTER TABLE public.webhook_rate_counters
  DROP CONSTRAINT IF EXISTS webhook_rate_counters_pkey;

ALTER TABLE public.webhook_rate_counters
  ADD CONSTRAINT webhook_rate_counters_pkey PRIMARY KEY (instance_id, kind, window_start);

CREATE OR REPLACE FUNCTION public.check_webhook_rate_limit(
  p_instance_id    UUID,
  p_kind           TEXT DEFAULT 'message',
  p_limit          INTEGER DEFAULT 120,
  p_window_seconds INTEGER DEFAULT 60
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_window TIMESTAMPTZ;
  v_count  INTEGER;
BEGIN
  v_window := date_trunc('minute', NOW());

  INSERT INTO webhook_rate_counters (instance_id, kind, window_start, count)
    VALUES (p_instance_id, p_kind, v_window, 1)
    ON CONFLICT (instance_id, kind, window_start) DO UPDATE
      SET count = webhook_rate_counters.count + 1
    RETURNING count INTO v_count;

  RETURN v_count <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.check_webhook_rate_limit(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_webhook_rate_limit(UUID, TEXT, INTEGER, INTEGER) TO service_role;

-- Assinatura antiga (3 args) não é mais usada por nenhum código depois
-- deste deploy — removida pra não sobrar uma versão órfã ambígua pro
-- PostgREST resolver em chamadas nomeadas.
DROP FUNCTION IF EXISTS public.check_webhook_rate_limit(UUID, INTEGER, INTEGER);

-- 3) Sinal de taxa de entrega no score de saúde do chip — mesmo padrão do
-- reply_rate_pct (migrations 263/271), incluindo o mesmo filtro por
-- recipient_type='lead' nos dois lados da conta (grupo nunca recebe
-- delivered_at/read_at pelas mesmas razões já documentadas pra replied_at).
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
  v_delivered_7d         int := 0;
  v_delivery_rate_pct    numeric := NULL;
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

REVOKE ALL ON FUNCTION public.get_instance_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health TO authenticated;

NOTIFY pgrst, 'reload schema';
