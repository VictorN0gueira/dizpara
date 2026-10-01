-- 542_campaign_schedule_occurrence_template_fields.sql
--
-- Fix: create_campaign_schedule_occurrence() (migration 451, nunca redefinida
-- depois -- confirmado via grep e via pg_get_functiondef ao vivo no banco,
-- byte-a-byte igual ao texto da 451) materializa campanhas/passos recorrentes
-- a partir de campaign_schedules.campaign_template/steps_template (JSONB),
-- mas os dois INSERTs (em public.campaigns e public.campaign_steps) nunca
-- selecionavam whatsapp_template_id/message_mode/template_bindings --
-- colunas que só passaram a existir DEPOIS da 451:
--   - whatsapp_template_id: migration 525_campaign_template_link.sql (ambas
--     as tabelas, uuid FK -> whatsapp_templates(id) ON DELETE SET NULL).
--   - message_mode/template_bindings: migration 531_campaign_message_mode_bindings.sql
--     (ambas as tabelas, com CHECK: message_mode IN ('template','free','combined')
--     e template_bindings exige jsonb_typeof='object' quando não-NULL).
--
-- Impacto real: toda campanha RECORRENTE (via campaign_schedules) com
-- template Meta (message_mode='template'/'combined') nunca materializa o
-- template vinculado na ocorrência que o cron cria -- a ocorrência nasce em
-- modo 'free'/sem template, perdendo a mensagem rica configurada, de forma
-- silenciosa (sem erro, sem log) a cada disparo.
--
-- O FRONTEND (CampaignCreateModal.tsx) já grava os 3 campos corretamente no
-- JSONB desde o Bloco 8a da Fase 3 (comentário no próprio arquivo, linhas
-- ~1883-1894, já documentava este gap como "fora de escopo frontend-only,
-- requer follow-up de backend") -- este fix é só do lado da função SQL.
--
-- Mesma classe de "lógica/coluna nova nunca propagada pra todo consumidor"
-- já documentada no CLAUDE.md (plan_resource_limit, get_ready_sequence_steps,
-- etc.) -- aqui a instância é "coluna nova em 2 tabelas, nunca propagada pro
-- INSERT que as materializa a partir de JSONB congelado".
--
-- Tratamento de NULL em jsonb (mesmo cuidado já documentado inline pra
-- `interactive` na migration 451): o operador `->>` (retorna text) já
-- converte JSON null em SQL NULL corretamente, então whatsapp_template_id/
-- message_mode usam `->>` direto (com NULLIF(...,'')::uuid pro uuid, mesmo
-- padrão já usado pra email_config_id/whatsapp_instance_id). Já o operador
-- `->` (retorna jsonb) preserva um JSON null como o literal jsonb 'null'
-- (não SQL NULL) -- se não tratado, template_bindings violaria sua própria
-- CHECK (template_bindings IS NULL OR jsonb_typeof(template_bindings)='object')
-- toda vez que o frontend gravar `template_bindings: null` (buildMetaMessagePayload
-- retorna isso sempre que a campanha não é modo Meta/template). Por isso
-- template_bindings usa NULLIF(..., 'null'::jsonb), igual ao padrão já usado
-- pra `interactive` logo abaixo no mesmo INSERT.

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
    send_optout_footer, mention_all_groups, ab_test_sample_pct, ab_test_eval_hours,
    whatsapp_template_id, message_mode, template_bindings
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
    COALESCE(NULLIF(s.campaign_template->>'ab_test_eval_hours','')::int, 24),
    -- Fix migration 542: faltavam aqui -- campos adicionados pelas migrations
    -- 525/531, depois da 451. Ver cabeçalho desta migration pro porquê do
    -- NULLIF(...,'null'::jsonb) em template_bindings (mesmo cuidado de
    -- `interactive` acima) e do NULLIF(...,'')::uuid em whatsapp_template_id
    -- (mesmo padrão de email_config_id/whatsapp_instance_id no INSERT de
    -- campaign_steps, logo abaixo).
    NULLIF(s.campaign_template->>'whatsapp_template_id','')::uuid,
    s.campaign_template->>'message_mode',
    NULLIF(s.campaign_template->'template_bindings', 'null'::jsonb)
  RETURNING id INTO v_campaign_id;

  -- campaign_steps (sequência)
  IF jsonb_array_length(s.steps_template) > 0 THEN
    FOR step IN SELECT * FROM jsonb_array_elements(s.steps_template)
    LOOP
      INSERT INTO public.campaign_steps (
        campaign_id, org_id, step_order, channel, subject, body_text,
        email_config_id, whatsapp_instance_id, delay_hours, delay_condition,
        status, media_url, media_type, interactive,
        whatsapp_template_id, message_mode, template_bindings
      ) VALUES (
        v_campaign_id, s.org_id,
        (step->>'step_order')::int, step->>'channel', step->>'subject', step->>'body_text',
        NULLIF(step->>'email_config_id','')::uuid, NULLIF(step->>'whatsapp_instance_id','')::uuid,
        (step->>'delay_hours')::int, step->>'delay_condition',
        -- Mesmo NULLIF de acima: campaign_steps tem o mesmo CHECK
        -- (campaign_steps_interactive_shape).
        'pending', step->>'media_url', step->>'media_type', NULLIF(step->'interactive', 'null'::jsonb),
        -- Fix migration 542: mesmos 3 campos do INSERT de campaigns acima,
        -- agora lidos do elemento do array steps_template (campo por passo,
        -- já gravado corretamente pelo frontend desde o Bloco 8a da Fase 3).
        NULLIF(step->>'whatsapp_template_id','')::uuid,
        step->>'message_mode',
        NULLIF(step->'template_bindings', 'null'::jsonb)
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
