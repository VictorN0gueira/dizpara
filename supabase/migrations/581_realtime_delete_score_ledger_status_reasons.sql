-- ════════════════════════════════════════════════════════════════════════════
-- 581: o que a API (e qualquer outro processo) faz precisa APARECER no sistema
-- ════════════════════════════════════════════════════════════════════════════
-- Achados da revisão de visibilidade (2026-10-02), cada um provado ou lido no código:
--
--  A. REALTIME de DELETE: o `DELETE` do Realtime só respeita `filter: org_id=eq...` se a
--     tabela publica a linha antiga inteira (REPLICA IDENTITY FULL). `leads`, `campaigns` e
--     `campaign_recipients` já eram FULL (apagar lead some da tela em ~0,3 s); `lead_groups`,
--     `lead_group_members`, `capture_forms`, `smart_lists`... eram DEFAULT (só a PK), então um
--     grupo/formulário apagado pela API -- ou por OUTRO usuário/aba na tela -- só sumia da tela
--     alheia depois de F5 (medido ao vivo: 45 s sem sumir). Também havia um listener de
--     `whatsapp_templates` numa tabela que nem estava na publicação (inerte).
--     Só entram as tabelas de configuração (baixa escrita): as quentes (triggers,
--     campaign_steps, campaign_instance_configs, whatsapp_groups, logs) ficam como estão.
--
--  B. SCORE da API desfeito: update_lead_score_atomic gravava só lead_score, mas o trigger
--     leads_score_on_change recalcula `lead_score = base_score + behavioral_score_delta` em
--     qualquer edição de nome/e-mail/telefone/tags/...; então `POST /leads/:id/score` (e a ação
--     "atualizar score" dos dois motores, que usam a mesma RPC) voltava ao valor calculado na
--     edição seguinte. Agora grava também o delta comportamental (novo - base), e o recálculo
--     reproduz o valor. Mesma expressão, dentro do mesmo UPDATE (atômico, sem lost-update).
--
--  C. COTA com rastro: a vaga de campanha WhatsApp era cobrada e devolvida sem registrar nada
--     (apagar a campanha deixa só "Campanha excluída"): cota gasta e nenhuma campanha na lista.
--     try_count_whatsapp_campaign_dispatch passa a registrar `whatsapp_campaign_quota_consumed`
--     (campanha, origem plano/extra, quem disparou) e release_..._quota o `..._released`, no
--     Histórico de Atividades. Falha ao registrar NUNCA derruba a cobrança (só WARNING).
--
--  D. WEBHOOK "ativo" que não entrega: o endpoint fica mudo (579/580) sem sinal. A listagem
--     ganha `delivery_blocked_reason` (creator_missing | export_permission | plan_limit).
--
--  E. TOKEN "ativo" que a API recusa: list_api_tokens só conhecia revogado/expirado; passa a
--     devolver `suspended` quando validate_api_token recusaria (dono saiu da org, perdeu a
--     permissão de gerenciar tokens, ficou sem nenhum escopo efetivo ou o plano permite menos
--     tokens).
--
-- Corpos colados INTEIROS das definições VIVAS; só os acréscimos "NOVO (581)" são novos.

-- ── A. Realtime ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                  WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'whatsapp_templates') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_templates;
  END IF;
END $$;

ALTER TABLE public.lead_groups          REPLICA IDENTITY FULL;
ALTER TABLE public.lead_group_members   REPLICA IDENTITY FULL;
ALTER TABLE public.capture_forms        REPLICA IDENTITY FULL;
ALTER TABLE public.smart_lists          REPLICA IDENTITY FULL;
ALTER TABLE public.whatsapp_instances   REPLICA IDENTITY FULL;
ALTER TABLE public.email_configs        REPLICA IDENTITY FULL;
ALTER TABLE public.radar_monitors       REPLICA IDENTITY FULL;
ALTER TABLE public.scheduled_searches   REPLICA IDENTITY FULL;
ALTER TABLE public.whatsapp_templates   REPLICA IDENTITY FULL;

-- ── B. update_lead_score_atomic: o delta comportamental acompanha ────────────
CREATE OR REPLACE FUNCTION public.update_lead_score_atomic(p_lead_id uuid, p_org_id uuid, p_operation text, p_delta integer)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.leads
  SET lead_score = CASE p_operation
    WHEN 'set' THEN GREATEST(0, LEAST(100, p_delta))
    WHEN 'increment' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) + ABS(p_delta)))
    WHEN 'decrement' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) - ABS(p_delta)))
    ELSE lead_score
  END,
  -- NOVO (581): calculate_lead_score() recalcula lead_score = base_score + behavioral_score_delta
  -- a cada edição relevante do lead; sem gravar o delta aqui o score definido pela API/automação
  -- era desfeito na edição seguinte. Mesma expressão do lead_score acima, no MESMO UPDATE.
  behavioral_score_delta = CASE p_operation
    WHEN 'set' THEN GREATEST(0, LEAST(100, p_delta)) - COALESCE(base_score, 50)
    WHEN 'increment' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) + ABS(p_delta))) - COALESCE(base_score, 50)
    WHEN 'decrement' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) - ABS(p_delta))) - COALESCE(base_score, 50)
    ELSE behavioral_score_delta
  END
  WHERE id = p_lead_id AND org_id = p_org_id;
$function$;

REVOKE ALL ON FUNCTION public.update_lead_score_atomic(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_lead_score_atomic(uuid, uuid, text, integer) TO service_role;

-- ── C. Cota de campanhas WhatsApp com rastro visível ─────────────────────────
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

  -- NOVO (581): rastro visível no Histórico de Atividades ("cota gasta" precisa constar). Se a
  -- campanha for apagada depois, o registro continua dizendo qual vaga ela usou. Falha de
  -- log NUNCA derruba a cobrança.
  BEGIN
    PERFORM public.log_org_event(
      v_org_id, v_actor, 'whatsapp_campaign_quota_consumed', v_campaign_name,
      jsonb_build_object('campaign_id', p_campaign_id, 'source', v_source,
                         'used', v_used, 'limit', v_limit, 'extra', v_extra)
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[try_count_whatsapp_campaign_dispatch] não consegui registrar o consumo da campanha %: %', p_campaign_id, SQLERRM;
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

REVOKE ALL ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.release_whatsapp_campaign_quota(p_campaign_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_org_id      uuid;
  v_counted_at  timestamptz;
  v_source      text;
  v_sent_count  int;
  v_has_progress boolean;
  v_campaign_name text;
  v_actor       uuid;
BEGIN
  SELECT org_id, whatsapp_quota_counted_at, whatsapp_quota_source, sent_count,
         name, COALESCE(started_by, created_by)
    INTO v_org_id, v_counted_at, v_source, v_sent_count, v_campaign_name, v_actor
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

  -- NOVO (581): o estorno também fica registrado (senão o histórico mostraria só a cobrança).
  BEGIN
    PERFORM public.log_org_event(
      v_org_id, v_actor, 'whatsapp_campaign_quota_released', v_campaign_name,
      jsonb_build_object('campaign_id', p_campaign_id, 'source', v_source)
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[release_whatsapp_campaign_quota] não consegui registrar o estorno da campanha %: %', p_campaign_id, SQLERRM;
  END;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.release_whatsapp_campaign_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_campaign_quota(uuid) TO service_role;

-- ── D. Webhook "ativo" que não entrega: dizer por quê ─────────────────────────
-- O tipo de retorno MUDA (coluna nova): DROP + CREATE (um CREATE OR REPLACE com assinatura de
-- retorno diferente falha). Grants conferidos ao vivo ANTES (dry-run) e refeitos aqui.
DROP FUNCTION IF EXISTS public.list_api_webhook_endpoints();
DROP FUNCTION IF EXISTS public.api_webhook_list(uuid);

CREATE FUNCTION public.api_webhook_list(p_org_id uuid)
 RETURNS TABLE(id uuid, name text, url text, events text[], status text, consecutive_failures integer, last_success_at timestamp with time zone, last_failure_at timestamp with time zone, disabled_at timestamp with time zone, disabled_reason text, created_at timestamp with time zone, created_by uuid, created_by_name text, open_deliveries bigint, delivery_blocked_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_limit integer := coalesce(public.get_org_resource_limit(p_org_id, 'api_webhook_endpoints'), 2147483647);
BEGIN
  RETURN QUERY
  SELECT e.id, e.name, e.url, e.events, e.status, e.consecutive_failures,
         e.last_success_at, e.last_failure_at, e.disabled_at, e.disabled_reason,
         e.created_at, e.created_by, p.name,
         (SELECT count(*) FROM (
            SELECT 1 FROM public.api_webhook_deliveries d
             WHERE d.endpoint_id = e.id AND d.status IN ('pending', 'delivering')
             LIMIT 1000) s),
         -- NOVO (581): mesmas regras do enqueue_webhook_event (um endpoint "ativo" que não recebe nada
         -- precisa dizer o motivo): acima do limite do plano, criador fora da org ou sem a permissão
         -- de exportar leads (eventos com dados de pessoas).
         CASE
           WHEN e.status <> 'active' THEN NULL
           WHEN e.rn > v_limit THEN 'plan_limit'
           WHEN p.id IS NULL OR p.org_id IS DISTINCT FROM e.org_id THEN 'creator_missing'
           WHEN EXISTS (SELECT 1 FROM unnest(e.events) AS ev WHERE ev <> 'campaign.completed')
                AND NOT public._api_can_export_leads(e.org_id, e.created_by) THEN 'export_permission'
           ELSE NULL
         END
    FROM (
      SELECT e0.*, row_number() OVER (ORDER BY e0.created_at, e0.id) AS rn
        FROM public.api_webhook_endpoints e0
       WHERE e0.org_id = p_org_id
    ) e
    LEFT JOIN public.profiles p ON p.id = e.created_by
   ORDER BY e.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.api_webhook_list(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_list(uuid) TO service_role;

CREATE FUNCTION public.list_api_webhook_endpoints()
 RETURNS TABLE(id uuid, name text, url text, events text[], status text, consecutive_failures integer, last_success_at timestamp with time zone, last_failure_at timestamp with time zone, disabled_at timestamp with time zone, disabled_reason text, created_at timestamp with time zone, created_by uuid, created_by_name text, open_deliveries bigint, delivery_blocked_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM public._api_webhook_ctx();
  RETURN QUERY SELECT * FROM public.api_webhook_list(v_ctx.o_org);
END;
$function$;

REVOKE ALL ON FUNCTION public.list_api_webhook_endpoints() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_api_webhook_endpoints() TO authenticated, service_role;

-- ── E. Token "ativo" que a API recusa: status suspended ───────────────────────
CREATE OR REPLACE FUNCTION public.list_api_tokens(p_include_revoked boolean DEFAULT false)
 RETURNS TABLE(id uuid, name text, token_prefix text, scopes text[], expires_at timestamp with time zone, last_used_at timestamp with time zone, created_at timestamp with time zone, created_by uuid, created_by_name text, revoked_at timestamp with time zone, revoked_by uuid, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
  v_limit integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar tokens de API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_limit := coalesce(public.get_org_resource_limit(v_org, 'api_tokens'), 2147483647);

  RETURN QUERY
  SELECT t.id, t.name, t.token_prefix, t.scopes, t.expires_at, t.last_used_at,
         t.created_at, t.created_by, p.name, t.revoked_at, t.revoked_by,
         CASE
           WHEN t.revoked_at IS NOT NULL THEN 'revoked'
           WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired'
           -- NOVO (581): os mesmos motivos pelos quais validate_api_token recusa um token que ainda
           -- não foi revogado nem expirou (a tela dizia "Ativo" e a API devolvia 401/402):
           -- dono saiu da org, perdeu a permissão de gerenciar tokens, ficou sem nenhum escopo
           -- efetivo, ou o plano atual permite menos tokens (só os mais antigos valem).
           WHEN p.id IS NULL OR p.org_id IS DISTINCT FROM t.org_id
                OR NOT public.api_profile_has_permission(p.role, p.permissions, 'can_manage_api_tokens')
                OR NOT EXISTS (SELECT 1 FROM unnest(t.scopes) AS s WHERE public.api_profile_can_scope(p.role, p.permissions, s))
                OR (SELECT count(*) FROM public.api_tokens t2
                     WHERE t2.org_id = t.org_id AND t2.revoked_at IS NULL
                       AND (t2.expires_at IS NULL OR t2.expires_at > now())
                       AND (t2.created_at, t2.id) < (t.created_at, t.id)) >= v_limit THEN 'suspended'
           ELSE 'active'
         END
    FROM public.api_tokens t
    LEFT JOIN public.profiles p ON p.id = t.created_by
   WHERE t.org_id = v_org
     AND (v_role IN ('owner', 'admin') OR t.created_by = v_uid)
     AND (p_include_revoked OR t.revoked_at IS NULL)
   ORDER BY t.created_at DESC;
END;
$function$;

NOTIFY pgrst, 'reload schema';
