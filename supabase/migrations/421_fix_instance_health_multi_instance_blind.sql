-- Achado 27.2 (Ultimate Code Review, CRÍTICO): get_instance_health é cego no
-- modo multi-instância — todas as agregações filtravam por
-- campaigns.whatsapp_instance_id (coluna legada, NULL por design em
-- campanha multi, send-whatsapp:505 documenta), então pra qualquer chip
-- usado só em campanhas multi: sent_7d=0, active_days_7d=0, delivery_rate/
-- reply_rate ficam NULL, daily_sent=0 → score sempre 100, getHealthThrottle
-- nunca dispara, applyVolumeRange sempre no teto. As Fases 4/5 do Anti-ban
-- v3 têm teste unitário e nunca agiram em produção pra chip multi-instância.
--
-- Fix: aplica o padrão já estabelecido e comprovado nesta base (migration
-- 326, whatsapp_group_campaign_stats) — COALESCE(cr.whatsapp_instance_id,
-- c.whatsapp_instance_id) em vez de só a coluna da campanha. cr.*
-- (campaign_recipients) é preenchida pelo assign_recipients_to_instances
-- em modo multi; c.* (campaigns) é a única fonte em modo legado (o insert
-- de recipients nunca grava whatsapp_instance_id ali — confirmado lendo
-- CampaignCreateModal.tsx:1489-1497). Cobre os dois modos ao mesmo tempo.
--
-- Bônus real encontrado nesta investigação: get_instance_sent_today
-- (migration 379, corrigida há poucas migrations pro MESMO bug) foi
-- reescrita usando SÓ cr.whatsapp_instance_id — sem o COALESCE, isso
-- REGREDIU o modo legado (cr.whatsapp_instance_id nunca é preenchido pra
-- campanha single-instância, então a soma cross-campanha do mesmo chip
-- passou a retornar sempre 0 pra qualquer campanha legada). Corrigida
-- junto, com o mesmo COALESCE.
--
-- Limitação documentada e intencionalmente NÃO resolvida aqui:
-- max_consecutive_failures/has_error_campaign continuam vindo só de
-- campaigns.consecutive_failures/pause_reason, que o modo multi-instância
-- nunca escreve (confirmado: send-whatsapp só atualiza esses campos no
-- branch legado; multi-instância não tem circuit breaker por chip — usa
-- whatsapp_instances.throttle_reason, um mecanismo diferente). Não existe
-- hoje um dado real de "falhas consecutivas por instância" em modo multi
-- pra popular esse sinal — seria uma feature nova, não um bug a corrigir
-- com os dados existentes. Os outros 6 sinais (daily_sent, active_days_7d,
-- days_since_last_send, reply_rate_pct, delivery_rate_pct e o próprio
-- score) já saem do estado "sempre neutro" com este fix.

CREATE OR REPLACE FUNCTION public.get_instance_sent_today(
  p_instance_id      uuid,
  p_exclude_campaign uuid,
  p_today            date
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total int;
  v_midnight_utc timestamptz;
BEGIN
  v_midnight_utc := (p_today::text || 'T03:00:00.000Z')::timestamptz;

  SELECT COUNT(*)
  INTO v_total
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND (p_exclude_campaign IS NULL OR cr.campaign_id <> p_exclude_campaign)
    AND cr.status IN ('enviado', 'abriu', 'clicou')
    AND cr.sent_at >= v_midnight_utc
    AND c.status IN ('enviando', 'pausada', 'concluida');

  RETURN COALESCE(v_total, 0);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_instance_sent_today(uuid, uuid, date) TO service_role;

CREATE OR REPLACE FUNCTION public.get_instance_health(p_instance_id uuid, p_org_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_org                    uuid;
  v_status                 text;
  v_connected_at           timestamptz;
  v_warmup_day             int;
  v_warmup_max             int;
  v_daily_sent             int;
  v_effective_max          int;
  v_max_failures           int;
  v_has_error              boolean;
  v_util_pct               numeric;
  v_score                  int := 100;
  v_active_days_7d         int := 0;
  v_recently_reconnected   boolean := false;
  v_sent_7d                int := 0;
  v_replied_7d             int := 0;
  v_reply_rate_pct         numeric := NULL;
  v_delivered_7d           int := 0;
  v_delivery_rate_pct      numeric := NULL;
  v_last_sent_at           timestamptz;
  v_days_since_last_send   numeric := NULL;
  v_midnight_brt_utc       timestamptz;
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
      'delivery_rate_pct',        NULL,
      'days_since_last_send',     NULL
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

  -- Fix 27.2: daily_sent via campaign_recipients (mesma fonte já corrigida
  -- em get_instance_sent_today) em vez de campaigns.sent_today, que nunca
  -- reflete o volume por CHIP quando a campanha é multi-instância. Meia-
  -- noite BRT calculada com a mesma técnica já validada em
  -- get_instance_sent_today/send-whatsapp:1058 (BRT = UTC-3).
  v_midnight_brt_utc := (((now() AT TIME ZONE 'America/Sao_Paulo')::date)::text || 'T03:00:00.000Z')::timestamptz;

  SELECT COUNT(*)
  INTO v_daily_sent
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status IN ('enviado', 'abriu', 'clicou')
    AND cr.sent_at >= v_midnight_brt_utc;

  v_effective_max := v_warmup_max;

  -- max_consecutive_failures/has_error_campaign: sinal exclusivo do modo
  -- legado (multi-instância não tem circuit breaker por chip hoje — ver
  -- cabeçalho desta migration). Mantém o filtro por campanha single-
  -- instância; não regride o que já funcionava, não finge um dado que não
  -- existe pra multi.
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
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado'
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  SELECT MAX(cr.sent_at)
  INTO v_last_sent_at
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado';

  IF v_last_sent_at IS NOT NULL THEN
    v_days_since_last_send := EXTRACT(epoch FROM (now() - v_last_sent_at)) / 86400;
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead'),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.replied_at IS NOT NULL)
  INTO v_sent_7d, v_replied_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_reply_rate_pct := ROUND(v_replied_7d::numeric / v_sent_7d * 100, 1);
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL),
    COUNT(*) FILTER (WHERE cr.status = 'enviado' AND cr.recipient_type = 'lead' AND cr.wa_message_id IS NOT NULL AND cr.delivered_at IS NOT NULL)
  INTO v_sent_7d, v_delivered_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE COALESCE(cr.whatsapp_instance_id, c.whatsapp_instance_id) = p_instance_id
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
    'delivery_rate_pct',        v_delivery_rate_pct,
    'days_since_last_send',     v_days_since_last_send
  );
END;
$function$;
