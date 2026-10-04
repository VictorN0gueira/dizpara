-- 590: o ciclo de cota NAO renova sem pagamento (regra do dono, 2026-10-04).
--
-- Problema: reserve_leads / try_count_whatsapp_campaign_dispatch / peek_whatsapp_campaign_quota
-- (e reset_lead_cycle_if_due, hoje sem agendamento) zeravam leads_used e whatsapp_campaigns_used
-- quando <cycle_start> + 30 dias <= now(), SEM olhar a assinatura. Uma org em past_due (carencia de
-- 3 dias, em que o app ainda funciona) ganhava um ciclo novo de cota de graca. A Josiane, com
-- 450/450 leads, ja estava elegivel a isso desde 04/10 17:45 UTC.
--
-- Regra nova:
--   * enquanto a assinatura da org esta em atraso/bloqueada (org_cycle_frozen), nenhum reset por
--     tempo acontece: a cota fica exatamente como esta (extras comprados continuam valendo);
--   * o ciclo so renova e zera quando o PAGAMENTO e identificado: reset_org_cycle_after_payment(),
--     chamada pelo stripe-webhook em invoice.payment_succeeded de renovacao.
--
-- As funcoes abaixo foram reescritas a partir da definicao VIVA do banco (pg_get_functiondef em
-- 2026-10-04), nao da migration antiga (armadilha de "logica perdida em CREATE OR REPLACE"), com
-- UMA mudanca em cada: a condicao de reset por tempo ganha "AND NOT org_cycle_frozen(...)".
-- CREATE OR REPLACE com a mesma assinatura preserva os GRANTs (so service_role executa); conferido
-- no dry-run com has_function_privilege nas 4 roles.

-- 1) A org esta com a assinatura em atraso/bloqueada? Mesma selecao de assinatura que
--    check_subscription_active (subscriptions tem UNIQUE(org_id), migration 274: ha no maximo
--    uma linha por org; o LIMIT 1 e so por seguranca).
--    Sem assinatura (org nova/trial sem Stripe) NAO conta como congelada: nada muda para quem
--    nunca pagou e nao esta em atraso.
CREATE OR REPLACE FUNCTION public.org_cycle_frozen(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT s.status IN ('past_due', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'canceling', 'canceled')
       FROM public.subscriptions s
      WHERE s.org_id = p_org_id
      LIMIT 1),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.org_cycle_frozen(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_cycle_frozen(uuid) TO service_role;

-- 2) Zera TODO o ciclo depois do pagamento identificado (leads + campanhas de WhatsApp).
--    Extras comprados (extra_leads, extra_whatsapp_campaigns, extra_ai_qualifications) nao mudam.
CREATE OR REPLACE FUNCTION public.reset_org_cycle_after_payment(p_org_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  UPDATE public.organizations
     SET leads_used = 0,
         leads_cycle_start = now(),
         whatsapp_campaigns_used = 0,
         whatsapp_campaign_cycle_start = now(),
         wa_quota_notified_80 = false,
         wa_quota_notified_100 = false
   WHERE id = p_org_id;
$$;

REVOKE ALL ON FUNCTION public.reset_org_cycle_after_payment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_org_cycle_after_payment(uuid) TO service_role;

-- 3) reserve_leads: o reset por tempo respeita o congelamento.
CREATE OR REPLACE FUNCTION public.reserve_leads(p_org_id uuid, p_amount integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org           record;
  v_now           timestamptz := now();
  v_plan_avail    integer;
  v_from_plan     integer;
  v_from_extras   integer;
  v_total_avail   integer;
  v_reset_cycle   boolean := false;
  v_reservation_id uuid;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 500 then
    return jsonb_build_object('ok', false, 'error', 'amount fora do intervalo (1-500)');
  end if;

  select id, leads_used, leads_limit, extra_leads, leads_cycle_start
    into v_org
  from public.organizations
  where id = p_org_id
  for update;

  if v_org is null then
    return jsonb_build_object('ok', false, 'error', 'org nao encontrada');
  end if;

  if v_org.leads_cycle_start is null then
    update public.organizations
    set leads_cycle_start = v_now
    where id = p_org_id;
    v_org.leads_cycle_start := v_now;
  elsif v_org.leads_cycle_start + interval '30 days' <= v_now
        and not public.org_cycle_frozen(p_org_id) then
    update public.organizations
    set leads_used = 0, leads_cycle_start = v_now
    where id = p_org_id;
    v_org.leads_used := 0;
    v_org.leads_cycle_start := v_now;
    v_reset_cycle := true;
  end if;

  v_plan_avail := greatest(0, v_org.leads_limit - v_org.leads_used);
  v_total_avail := v_plan_avail + v_org.extra_leads;

  if p_amount > v_total_avail then
    return jsonb_build_object(
      'ok', false,
      'error', 'cota insuficiente',
      'requested', p_amount,
      'available', v_total_avail,
      'plan_remaining', v_plan_avail,
      'extras_remaining', v_org.extra_leads
    );
  end if;

  v_from_plan   := least(p_amount, v_plan_avail);
  v_from_extras := p_amount - v_from_plan;

  update public.organizations
  set
    leads_used  = leads_used + v_from_plan,
    extra_leads = extra_leads - v_from_extras
  where id = p_org_id;

  insert into public.lead_reservations (org_id, from_plan, from_extras)
  values (p_org_id, v_from_plan, v_from_extras)
  returning id into v_reservation_id;

  return jsonb_build_object(
    'ok', true,
    'from_plan', v_from_plan,
    'from_extras', v_from_extras,
    'leads_used', v_org.leads_used + v_from_plan,
    'extra_leads', v_org.extra_leads - v_from_extras,
    'reset_cycle', v_reset_cycle,
    'reservation_id', v_reservation_id
  );
end;
$function$;

-- 4) reset_lead_cycle_if_due (sem agendamento hoje): nunca zera org congelada.
CREATE OR REPLACE FUNCTION public.reset_lead_cycle_if_due()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org record;
begin
  for v_org in
    select id, leads_cycle_start
    from public.organizations
    where leads_cycle_start is not null
      and leads_cycle_start + interval '30 days' <= now()
      and not public.org_cycle_frozen(id)
  loop
    update public.organizations
    set
      leads_used = 0,
      leads_cycle_start = now()
      -- NOTA: extra_leads NAO e resetado, o saldo acumula entre ciclos
    where id = v_org.id;
  end loop;
end;
$function$;

-- 5) peek_whatsapp_campaign_quota: a previsao tambem respeita o congelamento.
CREATE OR REPLACE FUNCTION public.peek_whatsapp_campaign_quota(p_org_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE o record; v_used int; v_would_reset boolean := false;
BEGIN
  SELECT whatsapp_campaign_limit, whatsapp_campaigns_used, extra_whatsapp_campaigns,
         whatsapp_campaign_cycle_start
    INTO o FROM public.organizations WHERE id = p_org_id;
  IF o IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','org_not_found'); END IF;

  v_used := o.whatsapp_campaigns_used;
  IF o.whatsapp_campaign_cycle_start IS NULL
     OR (o.whatsapp_campaign_cycle_start + interval '30 days' <= now()
         AND NOT public.org_cycle_frozen(p_org_id)) THEN
    v_used := 0; v_would_reset := true;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'limit', o.whatsapp_campaign_limit,
    'used',  v_used,
    'extra', o.extra_whatsapp_campaigns,
    'remaining', GREATEST(0, o.whatsapp_campaign_limit - v_used) + o.extra_whatsapp_campaigns,
    'would_reset', v_would_reset);
END $function$;

-- 6) try_count_whatsapp_campaign_dispatch: o reset por tempo respeita o congelamento.
CREATE OR REPLACE FUNCTION public.try_count_whatsapp_campaign_dispatch(p_campaign_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_campaign_name  text;
  v_actor          uuid;
BEGIN
  SELECT c.org_id, c.whatsapp_quota_counted_at, c.campaign_type, c.channel,
         o.plan, o.whatsapp_campaign_limit, o.whatsapp_campaigns_used,
         o.extra_whatsapp_campaigns, o.whatsapp_campaign_cycle_start,
         o.wa_quota_notified_80, o.wa_quota_notified_100,
         c.name, COALESCE(c.started_by, c.created_by)
    INTO v_org_id, v_counted_at, v_campaign_type, v_channel,
         v_plan, v_limit, v_used, v_extra, v_cycle_start, v_was_80, v_was_100,
         v_campaign_name, v_actor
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

  IF v_cycle_start IS NULL
     OR (v_cycle_start + interval '30 days' <= v_now AND NOT public.org_cycle_frozen(v_org_id)) THEN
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

  -- Consome: plano primeiro, extras depois, e grava a origem em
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

  -- (581) rastro visivel no Historico de Atividades ("cota gasta" precisa constar). Se a
  -- campanha for apagada depois, o registro continua dizendo qual vaga ela usou. Falha de
  -- log NUNCA derruba a cobranca.
  BEGIN
    PERFORM public.log_org_event(
      v_org_id, v_actor, 'whatsapp_campaign_quota_consumed', v_campaign_name,
      jsonb_build_object('campaign_id', p_campaign_id, 'source', v_source,
                         'used', v_used, 'limit', v_limit, 'extra', v_extra)
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[try_count_whatsapp_campaign_dispatch] nao consegui registrar o consumo da campanha %: %', p_campaign_id, SQLERRM;
  END;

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
$function$;
