-- Ultimate Code Review — Fase 5.6 (MÉDIO): cota de campanha WhatsApp
-- consumida sem estorno quando o disparo aborta antes de enviar qualquer
-- coisa.
--
-- try_count_whatsapp_campaign_dispatch (migration 279) roda ANTES de
-- send-whatsapp checar se existe alguma instância conectada. Se não existir
-- (o caso concreto: campanha criada, nenhum chip vinculado ficou online até
-- o disparo), a função retorna 403 "Instância WhatsApp não está conectada"
-- — mas a cota do CICLO já foi debitada (whatsapp_campaigns_used ou
-- extra_whatsapp_campaigns, dependendo de qual tinha saldo). A única forma
-- de recuperar a vaga era `restart_campaign`, que reseta o counter da
-- campanha mas exige a campanha já ter chegado a rodar pelo menos uma vez —
-- uma campanha que nunca saiu do zero fica com a cota presa até o fim do
-- ciclo mensal por um problema de configuração (chip caído), não de uso.
--
-- Fix: grava qual bucket foi debitado (whatsapp_quota_source) junto com
-- whatsapp_quota_counted_at, e adiciona uma RPC de estorno que só age
-- quando a campanha genuinamente NUNCA progrediu (sent_count = 0 e nenhum
-- recipient saiu de 'pendente') — nunca estorna uma campanha que já mandou
-- alguma mensagem antes de falhar depois.

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS whatsapp_quota_source text
    CHECK (whatsapp_quota_source IS NULL OR whatsapp_quota_source IN ('plan', 'extra'));

CREATE OR REPLACE FUNCTION public.try_count_whatsapp_campaign_dispatch(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now            timestamptz := now();
  v_org_id         uuid;
  v_counted_at     timestamptz;
  v_campaign_type  text;
  v_channel        text;
  v_has_wa_step    boolean;
  v_plan           text;
  v_limit          int;
  v_used           int;
  v_extra          int;
  v_cycle_start    timestamptz;
  v_was_80         boolean;
  v_was_100        boolean;
  v_plan_avail     int;
  v_total_avail    int;
  v_cross_80       boolean := false;
  v_cross_100      boolean := false;
  v_source         text;
BEGIN
  SELECT c.org_id, c.whatsapp_quota_counted_at, c.campaign_type, c.channel,
         o.plan, o.whatsapp_campaign_limit, o.whatsapp_campaigns_used,
         o.extra_whatsapp_campaigns, o.whatsapp_campaign_cycle_start,
         o.wa_quota_notified_80, o.wa_quota_notified_100
    INTO v_org_id, v_counted_at, v_campaign_type, v_channel,
         v_plan, v_limit, v_used, v_extra, v_cycle_start, v_was_80, v_was_100
  FROM public.campaigns c
  JOIN public.organizations o ON o.id = c.org_id
  WHERE c.id = p_campaign_id
  FOR UPDATE OF c, o;

  IF v_org_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'campaign_not_found');
  END IF;

  IF v_counted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already_counted', true);
  END IF;

  IF v_campaign_type = 'sequence' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.campaign_steps
      WHERE campaign_id = p_campaign_id AND channel = 'whatsapp'
    ) INTO v_has_wa_step;
    IF NOT v_has_wa_step THEN
      RETURN jsonb_build_object('ok', true, 'not_whatsapp', true);
    END IF;
  ELSIF v_channel <> 'whatsapp' THEN
    RETURN jsonb_build_object('ok', true, 'not_whatsapp', true);
  END IF;

  IF v_cycle_start IS NULL OR v_cycle_start + interval '30 days' <= v_now THEN
    UPDATE public.organizations
    SET whatsapp_campaigns_used = 0,
        whatsapp_campaign_cycle_start = v_now,
        wa_quota_notified_80 = false,
        wa_quota_notified_100 = false
    WHERE id = v_org_id;
    v_used := 0;
    v_was_80 := false;
    v_was_100 := false;
  END IF;

  v_plan_avail  := GREATEST(0, v_limit - v_used);
  v_total_avail := v_plan_avail + v_extra;

  IF v_total_avail < 1 THEN
    IF NOT v_was_100 THEN
      UPDATE public.organizations SET wa_quota_notified_100 = true WHERE id = v_org_id;
      v_cross_100 := true;
    END IF;
    RETURN jsonb_build_object(
      'ok', false, 'reason', 'quota_exceeded',
      'limit', v_limit, 'used', v_used, 'extra', v_extra,
      'notify_100', v_cross_100
    );
  END IF;

  -- Consome: plano primeiro, extras depois — agora grava a origem em
  -- whatsapp_quota_source pra permitir estorno correto depois.
  IF v_plan_avail >= 1 THEN
    UPDATE public.organizations SET whatsapp_campaigns_used = whatsapp_campaigns_used + 1 WHERE id = v_org_id;
    v_used := v_used + 1;
    v_source := 'plan';
  ELSE
    UPDATE public.organizations SET extra_whatsapp_campaigns = extra_whatsapp_campaigns - 1 WHERE id = v_org_id;
    v_extra := v_extra - 1;
    v_source := 'extra';
  END IF;

  UPDATE public.campaigns
    SET whatsapp_quota_counted_at = v_now, whatsapp_quota_source = v_source
    WHERE id = p_campaign_id;

  IF v_limit > 0 AND v_used >= FLOOR(v_limit * 0.8)::int AND NOT v_was_80 THEN
    UPDATE public.organizations SET wa_quota_notified_80 = true WHERE id = v_org_id;
    v_cross_80 := true;
  END IF;
  IF v_limit > 0 AND v_used >= v_limit AND NOT v_was_100 THEN
    UPDATE public.organizations SET wa_quota_notified_100 = true WHERE id = v_org_id;
    v_cross_100 := true;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'used', v_used,
    'limit', v_limit,
    'extra', v_extra,
    'remaining', GREATEST(0, v_limit - v_used) + v_extra,
    'notify_80', v_cross_80,
    'notify_100', v_cross_100
  );
END;
$$;

-- Estorna a cota de UMA campanha que nunca progrediu (sent_count = 0 e
-- nenhum recipient saiu de 'pendente') — chamada quando o disparo aborta
-- antes de qualquer envio real (ex.: nenhuma instância conectada).
CREATE OR REPLACE FUNCTION public.release_whatsapp_campaign_quota(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id      uuid;
  v_counted_at  timestamptz;
  v_source      text;
  v_sent_count  int;
  v_has_progress boolean;
BEGIN
  SELECT org_id, whatsapp_quota_counted_at, whatsapp_quota_source, sent_count
    INTO v_org_id, v_counted_at, v_source, v_sent_count
  FROM public.campaigns
  WHERE id = p_campaign_id
  FOR UPDATE;

  IF v_org_id IS NULL OR v_counted_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_counted');
  END IF;

  IF COALESCE(v_sent_count, 0) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_progressed');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.campaign_recipients
    WHERE campaign_id = p_campaign_id AND status <> 'pendente'
  ) INTO v_has_progress;
  IF v_has_progress THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_progressed');
  END IF;

  IF v_source = 'extra' THEN
    UPDATE public.organizations SET extra_whatsapp_campaigns = extra_whatsapp_campaigns + 1 WHERE id = v_org_id;
  ELSE
    UPDATE public.organizations
      SET whatsapp_campaigns_used = GREATEST(0, whatsapp_campaigns_used - 1)
      WHERE id = v_org_id;
  END IF;

  UPDATE public.campaigns
    SET whatsapp_quota_counted_at = NULL, whatsapp_quota_source = NULL
    WHERE id = p_campaign_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.release_whatsapp_campaign_quota(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_campaign_quota(uuid) TO service_role;
