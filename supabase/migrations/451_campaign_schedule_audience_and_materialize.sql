-- 451_campaign_schedule_audience_and_materialize.sql

-- ═══════════════════════════════════════════════════════════════════════════
-- (a) Interpretador de regras de Smart List -- replica applyFilters()
--     (src/pages/SmartLists.tsx:89-149) e os filtros base de resolveSmartList()
--     (mesmo arquivo, linhas 151-193). Sem SQL dinâmico: cada field/op vira um
--     predicado fixo, evitando injeção e mantendo o plano cacheável.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.lead_matches_smart_list_rules(
  p_lead public.leads,
  p_rules jsonb,
  p_favorite_lead_ids uuid[]
) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  rule    jsonb;
  v_field text;
  v_op    text;
  v_value text;
BEGIN
  -- Regras vazias => zero leads (fail-closed, igual ao TS: resolveSmartList
  -- retorna [] quando filters.rules.length === 0).
  IF p_rules IS NULL OR jsonb_array_length(p_rules) = 0 THEN
    RETURN false;
  END IF;

  FOR rule IN SELECT * FROM jsonb_array_elements(p_rules)
  LOOP
    v_field := rule->>'field';
    v_op    := rule->>'op';
    v_value := rule->>'value';

    IF v_field = 'lead_score' THEN
      IF v_op = 'gte' AND NOT (p_lead.lead_score >= v_value::numeric) THEN RETURN false; END IF;
      IF v_op = 'lte' AND NOT (p_lead.lead_score <= v_value::numeric) THEN RETURN false; END IF;

    ELSIF v_field = 'status' THEN
      IF v_op = 'eq'  AND NOT (p_lead.status = v_value)             THEN RETURN false; END IF;
      IF v_op = 'neq' AND NOT (p_lead.status IS DISTINCT FROM v_value) THEN RETURN false; END IF;

    ELSIF v_field = 'source' THEN
      IF v_op = 'eq'  AND NOT (p_lead.source = v_value)             THEN RETURN false; END IF;
      IF v_op = 'neq' AND NOT (p_lead.source IS DISTINCT FROM v_value) THEN RETURN false; END IF;

    ELSIF v_field = 'tags' THEN
      IF v_op = 'contains'     AND NOT (p_lead.tags @> ARRAY[v_value]) THEN RETURN false; END IF;
      IF v_op = 'not_contains' AND (p_lead.tags @> ARRAY[v_value])     THEN RETURN false; END IF;

    ELSIF v_field = 'city' THEN
      IF v_op = 'contains' AND NOT (p_lead.city ILIKE '%'||v_value||'%') THEN RETURN false; END IF;
      IF v_op = 'eq'       AND NOT (p_lead.city ILIKE v_value)           THEN RETURN false; END IF;

    ELSIF v_field = 'state' THEN
      IF v_op = 'contains' AND NOT (p_lead.state ILIKE '%'||v_value||'%') THEN RETURN false; END IF;
      IF v_op = 'eq'       AND NOT (p_lead.state ILIKE v_value)           THEN RETURN false; END IF;

    ELSIF v_field = 'has_email' THEN
      IF v_value = 'true'  AND p_lead.email IS NULL     THEN RETURN false; END IF;
      IF v_value = 'false' AND p_lead.email IS NOT NULL THEN RETURN false; END IF;

    ELSIF v_field = 'has_phone' THEN
      IF v_value = 'true'  AND p_lead.phone IS NULL     THEN RETURN false; END IF;
      IF v_value = 'false' AND p_lead.phone IS NOT NULL THEN RETURN false; END IF;

    ELSIF v_field = 'is_favorite' THEN
      -- is_favorite é POR USUÁRIO (lead_favorites, migration 152) e o cron não
      -- tem usuário logado: resolvido usando favorites_user_id (gravado do
      -- created_by na criação do schedule). Ver parte (c) abaixo.
      IF v_value = 'true'  AND NOT (p_lead.id = ANY(COALESCE(p_favorite_lead_ids, ARRAY[]::uuid[]))) THEN RETURN false; END IF;
      IF v_value = 'false' AND (p_lead.id = ANY(COALESCE(p_favorite_lead_ids, ARRAY[]::uuid[])))     THEN RETURN false; END IF;

    ELSIF v_field = 'unsubscribed_email' THEN
      IF NOT (COALESCE(p_lead.unsubscribed_email,false) = (v_value = 'true')) THEN RETURN false; END IF;

    ELSIF v_field = 'unsubscribed_whatsapp' THEN
      IF NOT (COALESCE(p_lead.unsubscribed_whatsapp,false) = (v_value = 'true')) THEN RETURN false; END IF;
    END IF;
  END LOOP;

  RETURN true;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (b) Peek de cota de WhatsApp SEM consumir. try_count_whatsapp_campaign_dispatch
--     (migration 279/375) CONSOME; não pode ser chamada aqui. A cota é colunas
--     simples em organizations, então um peek read-only é trivial -- mas precisa
--     espelhar o reset de ciclo de 30 dias em modo leitura, senão reporta
--     "esgotado" no último dia de um ciclo que a função real faria rolar.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.peek_whatsapp_campaign_quota(p_org_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE o record; v_used int; v_would_reset boolean := false;
BEGIN
  SELECT whatsapp_campaign_limit, whatsapp_campaigns_used, extra_whatsapp_campaigns,
         whatsapp_campaign_cycle_start
    INTO o FROM public.organizations WHERE id = p_org_id;
  IF o IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','org_not_found'); END IF;

  v_used := o.whatsapp_campaigns_used;
  IF o.whatsapp_campaign_cycle_start IS NULL
     OR o.whatsapp_campaign_cycle_start + interval '30 days' <= now() THEN
    v_used := 0; v_would_reset := true;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'limit', o.whatsapp_campaign_limit,
    'used',  v_used,
    'extra', o.extra_whatsapp_campaigns,
    'remaining', GREATEST(0, o.whatsapp_campaign_limit - v_used) + o.extra_whatsapp_campaigns,
    'would_reset', v_would_reset);
END $$;

REVOKE ALL ON FUNCTION public.peek_whatsapp_campaign_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.peek_whatsapp_campaign_quota(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (c) RPC única de materialização: cria a ocorrência inteira numa transação.
--     Ordem interna: campaigns(rascunho) -> campaign_steps -> campaign_instance_configs
--     -> campaign_recipients (INSERT...SELECT) -> só então status='agendada'.
--     Sobreposição e público vazio são checados AQUI DENTRO, atomicamente,
--     pra não ter TOCTOU entre o check e a criação. Assinatura e cota (peek)
--     são checadas FORA, pela edge function, porque precisam chamar RPCs
--     próprias antes de decidir se materializa.
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.create_campaign_schedule_occurrence(
  p_schedule_id uuid,
  p_due_at      timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s                 public.campaign_schedules%ROWTYPE;
  v_overlap_id      uuid;
  v_overlap_status  text;
  v_campaign_id     uuid;
  v_occurrence_no   int;
  v_name            text;
  v_favorite_ids    uuid[];
  v_recipients_ct   int := 0;
  v_end_at          timestamptz;
  v_period_hours    numeric;
  step              jsonb;
  v_step_id         uuid;
  ic                jsonb;
BEGIN
  SELECT * INTO s FROM public.campaign_schedules WHERE id = p_schedule_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome','error','message','schedule not found');
  END IF;

  -- Guard de sobreposição: uma ocorrência anterior ainda ativa bloqueia a nova.
  -- 'pausada' está incluída de propósito -- uma campanha pausada por limite
  -- diário vai retomar sozinha, e empilhar outra dobraria o envio.
  SELECT id, status INTO v_overlap_id, v_overlap_status
    FROM public.campaigns
   WHERE schedule_id = p_schedule_id AND status IN ('agendada','enviando','pausada')
   ORDER BY occurrence_number DESC LIMIT 1;

  IF v_overlap_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'outcome','skipped_overlap',
      'message', format('Ocorrência anterior (%s) ainda está em "%s".', v_overlap_id, v_overlap_status));
  END IF;

  v_occurrence_no := s.run_count + 1;
  v_name := s.name || ' — ' || to_char(p_due_at AT TIME ZONE s.timezone, 'DD/MM/YYYY');

  -- Cria a campanha em rascunho primeiro (permite apagar sem deixar rastro
  -- se o público sair vazio).
  INSERT INTO public.campaigns (
    org_id, name, channel, campaign_type, status,
    email_config_id, whatsapp_instance_id, created_by,
    schedule_id, occurrence_number,
    subject, body_text, body_variants, media_url, media_type, interactive,
    send_speed, daily_limit, random_interval, work_hours_start, work_hours_end,
    send_optout_footer, mention_all_groups, ab_test_sample_pct, ab_test_eval_hours
  )
  SELECT
    s.org_id, v_name, s.channel, s.campaign_type, 'rascunho',
    s.email_config_id, s.whatsapp_instance_id, s.created_by,
    s.id, v_occurrence_no,
    s.campaign_template->>'subject',
    s.campaign_template->>'body_text',
    s.campaign_template->'body_variants',
    s.campaign_template->>'media_url',
    s.campaign_template->>'media_type',
    -- NULLIF(...,'null'::jsonb): quando o JS grava `interactive: null` no
    -- objeto, ->'interactive' extrai o literal JSON "null" (jsonb), não SQL
    -- NULL -- e "interactive IS NULL" na CHECK campaigns_interactive_shape
    -- só é true pra SQL NULL de verdade. Achado ao vivo na Tarefa 23: uma
    -- campanha de e-mail (sem interactive) violava a constraint porque
    -- jsonb_typeof(interactive)='null' <> 'object' cai no ramo errado do OR.
    NULLIF(s.campaign_template->'interactive', 'null'::jsonb),
    COALESCE(s.campaign_template->>'send_speed','medio'),
    NULLIF(s.campaign_template->>'daily_limit','')::int,
    COALESCE((s.campaign_template->>'random_interval')::boolean, true),
    s.campaign_template->>'work_hours_start',
    s.campaign_template->>'work_hours_end',
    COALESCE((s.campaign_template->>'send_optout_footer')::boolean, true),
    COALESCE((s.campaign_template->>'mention_all_groups')::boolean, false),
    -- ab_test_sample_pct/ab_test_eval_hours são NOT NULL em campaigns
    -- (migration 120, defaults 20/24) -- um INSERT com valor explícito NULL
    -- ignora o DEFAULT da coluna, então é preciso COALESCE pros mesmos
    -- defaults aqui.
    COALESCE(NULLIF(s.campaign_template->>'ab_test_sample_pct','')::int, 20),
    COALESCE(NULLIF(s.campaign_template->>'ab_test_eval_hours','')::int, 24)
  RETURNING id INTO v_campaign_id;

  -- campaign_steps (sequência)
  IF jsonb_array_length(s.steps_template) > 0 THEN
    FOR step IN SELECT * FROM jsonb_array_elements(s.steps_template)
    LOOP
      INSERT INTO public.campaign_steps (
        campaign_id, org_id, step_order, channel, subject, body_text,
        email_config_id, whatsapp_instance_id, delay_hours, delay_condition,
        status, media_url, media_type, interactive
      ) VALUES (
        v_campaign_id, s.org_id,
        (step->>'step_order')::int, step->>'channel', step->>'subject', step->>'body_text',
        NULLIF(step->>'email_config_id','')::uuid, NULLIF(step->>'whatsapp_instance_id','')::uuid,
        (step->>'delay_hours')::int, step->>'delay_condition',
        -- Mesmo NULLIF de acima: campaign_steps tem o mesmo CHECK
        -- (campaign_steps_interactive_shape).
        'pending', step->>'media_url', step->>'media_type', NULLIF(step->'interactive', 'null'::jsonb)
      ) RETURNING id INTO v_step_id;
    END LOOP;
  END IF;

  -- campaign_instance_configs (split multi-chip)
  IF jsonb_array_length(s.instance_configs_template) > 0 THEN
    FOR ic IN SELECT * FROM jsonb_array_elements(s.instance_configs_template)
    LOOP
      INSERT INTO public.campaign_instance_configs (
        campaign_id, step_id, instance_id, split_pct, sort_order, status, on_limit_action
      ) VALUES (
        v_campaign_id, NULL, (ic->>'instance_id')::uuid,
        (ic->>'split_pct')::int, (ic->>'sort_order')::int, 'active',
        COALESCE(ic->>'on_limit_action','wait')
      );
    END LOOP;
  END IF;

  -- ── PÚBLICO ────────────────────────────────────────────────────────────
  IF s.audience_kind = 'whatsapp_groups' THEN
    -- Um único INSERT...SELECT (não um loop de INSERTs individuais): GET
    -- DIAGNOSTICS ROW_COUNT depois de um loop só reflete a última statement,
    -- então um loop aqui subcontaria pra qualquer schedule com >1 grupo.
    INSERT INTO public.campaign_recipients (campaign_id, recipient_type, group_jid, group_name, lead_id, status)
    SELECT v_campaign_id, 'wa_group', grp->>'jid', grp->>'name', NULL, 'pendente'
    FROM jsonb_array_elements(s.audience_wa_groups) AS grp
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'manual' THEN
    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, lead_id, 'pendente'
    FROM unnest(s.audience_lead_ids) AS lead_id
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'lead_group' THEN
    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, lgm.lead_id, 'pendente'
    FROM public.lead_group_members lgm
    JOIN public.leads l ON l.id = lgm.lead_id
    WHERE lgm.group_id = s.audience_lead_group_id
      AND l.status <> 'descartado'
      AND (l.radar_status IS NULL OR l.radar_status = 'aceito')
      AND (s.channel = 'email' AND l.email IS NOT NULL OR s.channel = 'whatsapp' AND l.phone IS NOT NULL)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;

  ELSIF s.audience_kind = 'smart_list' THEN
    IF s.favorites_user_id IS NOT NULL THEN
      SELECT array_agg(lead_id) INTO v_favorite_ids
      FROM public.lead_favorites WHERE user_id = s.favorites_user_id;
    END IF;

    INSERT INTO public.campaign_recipients (campaign_id, lead_id, status)
    SELECT v_campaign_id, l.id, 'pendente'
    FROM public.leads l
    WHERE l.org_id = s.org_id
      AND l.status <> 'descartado'
      AND (l.radar_status IS NULL OR l.radar_status = 'aceito')
      AND (s.channel = 'email' AND l.email IS NOT NULL OR s.channel = 'whatsapp' AND l.phone IS NOT NULL)
      -- audience_filters guarda o SmartListDefinition inteiro ({operator,rules}),
      -- igual ao formato congelado no frontend -- a função só quer o array de regras.
      AND public.lead_matches_smart_list_rules(l, s.audience_filters->'rules', v_favorite_ids)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_recipients_ct = ROW_COUNT;
  END IF;

  -- Overflow de público (truncar não é feito aqui por simplicidade do v1 --
  -- on_audience_overflow='truncate' fica documentado pra v1.1; hoje sempre
  -- se comporta como 'skip' de fato, porque não truncamos rows já inseridas).
  IF s.audience_max_recipients IS NOT NULL AND v_recipients_ct > s.audience_max_recipients
     AND s.on_audience_overflow = 'skip' THEN
    DELETE FROM public.campaigns WHERE id = v_campaign_id;
    RETURN jsonb_build_object('outcome','skipped_audience_overflow', 'recipients_resolved', v_recipients_ct);
  END IF;

  IF v_recipients_ct = 0 THEN
    DELETE FROM public.campaigns WHERE id = v_campaign_id;
    RETURN jsonb_build_object('outcome','skipped_empty_audience', 'recipients_resolved', 0);
  END IF;

  UPDATE public.campaigns SET total_recipients = v_recipients_ct WHERE id = v_campaign_id;

  -- end_at por ocorrência: reusa o encerramento automático que já existe em
  -- send-whatsapp/index.ts:723-740 (send-email tem equivalente). Garante que
  -- a ocorrência nunca fique pendurada além do próprio período de recorrência.
  v_period_hours := CASE s.freq
    WHEN 'daily'   THEN s.interval_n * 24
    WHEN 'weekly'  THEN s.interval_n * 7 * 24
    WHEN 'monthly' THEN s.interval_n * 30 * 24
  END;
  v_end_at := p_due_at + (COALESCE(s.occurrence_end_after_hours, ROUND(v_period_hours * 0.8)) || ' hours')::interval;

  -- Arma por último: o dispatcher de 1 em 1 minuto nunca pega uma campanha
  -- meio-montada.
  UPDATE public.campaigns
     SET status = 'agendada', scheduled_at = p_due_at, end_at = v_end_at
   WHERE id = v_campaign_id;

  RETURN jsonb_build_object(
    'outcome', 'created',
    'campaign_id', v_campaign_id,
    'occurrence_number', v_occurrence_no,
    'recipients_resolved', v_recipients_ct);
END $$;

REVOKE ALL ON FUNCTION public.create_campaign_schedule_occurrence(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_campaign_schedule_occurrence(uuid, timestamptz) TO service_role;
