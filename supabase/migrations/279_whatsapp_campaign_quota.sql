-- ═══════════════════════════════════════════════════════════════════════════════
-- Cota mensal de CAMPANHAS de WhatsApp por plano
--
-- Limita quantas CAMPANHAS de WhatsApp uma org pode DISPARAR por ciclo (não
-- limita mensagens — cada campanha conta 1, independente de ter 1 ou 5000
-- destinatários). Espelha a mecânica da cota de leads (reserve_leads):
-- contador em organizations, reset de ciclo, GREATEST(0,...) no downgrade,
-- extras que nunca resetam e são consumidos só após esgotar o plano.
--
-- Só WhatsApp. E-mail continua ilimitado. Automações/Fluxos NÃO contam.
-- Números por plano: basico 0, inicial 50, pro 150, business 250.
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── Colunas na organizations (espelham leads_limit/leads_used/leads_cycle_start/extra_leads)
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS whatsapp_campaign_limit        int          NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS whatsapp_campaigns_used        int          NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS whatsapp_campaign_cycle_start  timestamptz  NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS extra_whatsapp_campaigns       int          NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wa_quota_notified_80           boolean      NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS wa_quota_notified_100          boolean      NOT NULL DEFAULT false;

-- ── Marcador idempotente por campanha: "esta campanha já consumiu 1 da cota"
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS whatsapp_quota_counted_at timestamptz;

-- ── Limite por plano (lido do banco, nunca de parâmetro do cliente)
CREATE OR REPLACE FUNCTION public.whatsapp_campaign_limit_for_plan(p_plan text)
RETURNS int
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'basico'   THEN 0
    WHEN 'inicial'  THEN 50
    WHEN 'pro'      THEN 150
    WHEN 'business' THEN 250
    ELSE 0
  END;
$$;

-- ── Gate atômico de disparo. Chamado no início de send-whatsapp, ANTES da
-- transição para 'enviando'. Idempotente por campanha (só conta a 1ª vez).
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
BEGIN
  -- Lock na campanha + dados da org na mesma leitura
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

  -- Já contada antes (retomada, reprocessamento de lote) → não reconta, não bloqueia
  IF v_counted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already_counted', true);
  END IF;

  -- Esta campanha realmente dispara WhatsApp? Campanha simples de WhatsApp sempre;
  -- sequência só se tiver ao menos um step de WhatsApp (channel da campanha não
  -- reflete os canais dos steps). Se não dispara WhatsApp, não consome cota.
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

  -- Reset de ciclo (fallback p/ orgs sem Stripe; renovação Stripe reseta via webhook)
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

  -- Sem saldo: NÃO marca counted_at (campanha não inicia). Notifica 100% se ainda não notificou.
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

  -- Consome: plano primeiro, extras depois
  IF v_plan_avail >= 1 THEN
    UPDATE public.organizations SET whatsapp_campaigns_used = whatsapp_campaigns_used + 1 WHERE id = v_org_id;
    v_used := v_used + 1;
  ELSE
    UPDATE public.organizations SET extra_whatsapp_campaigns = extra_whatsapp_campaigns - 1 WHERE id = v_org_id;
    v_extra := v_extra - 1;
  END IF;

  -- Marca a campanha como contada (idempotência)
  UPDATE public.campaigns SET whatsapp_quota_counted_at = v_now WHERE id = p_campaign_id;

  -- Cruzamento de thresholds (só sobre a cota do plano)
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

-- ── Leitura da cota: nenhuma RPC dedicada necessária — get_my_org_context()
-- (migration 168) já serializa organizations.* via to_jsonb(o), então
-- whatsapp_campaign_limit/whatsapp_campaigns_used/extra_whatsapp_campaigns/
-- whatsapp_campaign_cycle_start já chegam no `org` do OrgContext automaticamente,
-- exatamente como leads_limit/leads_used/extra_leads já chegam hoje.

-- ── Backfill: aplica o limite do plano atual às orgs existentes
UPDATE public.organizations
SET whatsapp_campaign_limit = public.whatsapp_campaign_limit_for_plan(plan);

-- ── restart_campaign: reiniciar campanha = novo disparo = conta de novo.
-- Recria a função adicionando o reset de whatsapp_quota_counted_at ao UPDATE
-- (mantém todo o resto idêntico à migration 189).
CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid := public.my_org_id();
  v_reset_count int;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  SELECT status INTO v_status FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada' USING errcode = 'no_data_found';
  END IF;

  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar' USING errcode = 'check_violation';
  END IF;

  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  UPDATE public.campaigns
  SET status = 'rascunho',
      sent_count = 0,
      failed_count = 0,
      started_at = NULL,
      completed_at = NULL,
      sent_today = 0,
      next_batch_at = NULL,
      next_batch_step_id = NULL,
      pause_reason = NULL,
      consecutive_failures = 0,
      whatsapp_quota_counted_at = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN v_reset_count;
END;
$$;

REVOKE ALL ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) TO service_role;
GRANT  EXECUTE ON FUNCTION public.whatsapp_campaign_limit_for_plan(text) TO authenticated, service_role;
