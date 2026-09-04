-- Migration 475 — Fecha achados da auditoria de campanhas multi-instância
-- (múltiplos chips WhatsApp na mesma campanha) de 2026-09-04, pedida pelo
-- usuário logo após a auditoria de cota (migration 474). Investigação via
-- agente independente (code-explorer), verificada por leitura direta do
-- código -- não é código de exploit/fraude como a migration 474, e sim
-- bugs reais de resiliência que podem travar uma campanha de um cliente
-- real silenciosamente.
--
-- A) CRÍTICO — destinatários órfãos permanentes. "Editar distribuição"
--    (update_campaign_instance_split) só zerava whatsapp_instance_id de
--    recipients 'pendente' no INSTANTE da edição -- um recipient que já
--    estava 'falhou' apontando pra um chip removido da distribuição ficava
--    órfão pra sempre: nenhum chip nunca mais o reivindica (claim_campaign_
--    recipients filtra por p_instance_id de um chip que ainda existe na
--    config atual), e como a contagem de "ainda tem pendente" não filtra
--    por instância, a campanha nunca chega a 'concluida' -- fica
--    reagendando o próximo lote pra sempre, sem nunca contatar esses leads
--    e sem nenhum erro visível. Gatilho realista: chip C falha um lote →
--    admin remove C da distribuição (ação normal de recuperação) → admin
--    clica "Reenviar falhas" (ação normal) → trava pra sempre.
--    Fix: o reset de whatsapp_instance_id na troca de distribuição agora
--    cobre 'falhou' também, não só 'pendente' -- na próxima invocação de
--    send-whatsapp, assign_recipients_to_instances (idempotente, só toca
--    NULL) redistribui certinho entre os chips que sobraram.
--
-- B) ALTO — resume_campaign/restart_campaign nunca tocavam
--    campaign_instance_configs. Um chip preso em 'paused_limit' (rate
--    limit) ou 'paused_error' (circuit-breaker/desconexão) continuava
--    parado por até ~24h depois de o usuário clicar "Retomar" -- a tela
--    mostra a campanha inteira como 'enviando' de novo, mas aquele chip
--    específico só reativa no próximo ciclo dos crons diários/de rate
--    limit (auto-resume-campaigns), não na retomada manual.
--    Fix: resume_campaign e restart_campaign agora também reativam
--    qualquer config da própria campanha presa nesses 2 estados,
--    espelhando o que os crons automáticos já fazem globalmente.
--    restart_campaign também passa a zerar whatsapp_instance_id de todos
--    os recipients resetados -- "reiniciar" é literalmente "começar do
--    zero", então força redistribuição fresca entre os chips atualmente
--    configurados em vez de manter referências a chips já removidos.

-- ═══════════════════════════════════════════════════════════════════════
-- A) update_campaign_instance_split -- corpo completo colado da versão
--    viva (206_campaign_concurrency_fixes.sql), só troca
--    `status = 'pendente'` por `status IN ('pendente', 'falhou')` no
--    passo 6.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.update_campaign_instance_split(
  p_campaign_id uuid,
  p_entries jsonb,
  p_on_limit_action text,
  p_step_id uuid DEFAULT NULL::uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_entry      jsonb;
  v_sum        integer;
  v_count      integer;
  v_org_id     uuid;
  v_inst_id    uuid;
BEGIN
  -- 0. Advisory lock por campanha — serializa saves concorrentes sem deadlock.
  -- O lock é liberado automaticamente no fim da transação.
  PERFORM pg_advisory_xact_lock(hashtext(p_campaign_id::text));

  -- 1. Verificar pertencimento à org e obter org_id para validação de instâncias
  SELECT org_id INTO v_org_id
  FROM public.campaigns
  WHERE id = p_campaign_id AND org_id = public.my_org_id();

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- 2. Validar entries
  v_count := jsonb_array_length(p_entries);
  IF v_count < 2 THEN
    RAISE EXCEPTION 'São necessários pelo menos 2 chips para distribuição multi-instância';
  END IF;

  SELECT COALESCE(SUM((e->>'split_pct')::int), 0)
  INTO v_sum
  FROM jsonb_array_elements(p_entries) AS e;

  IF v_sum != 100 THEN
    RAISE EXCEPTION '%', FORMAT(
      'A soma dos percentuais deve ser 100%%. Atual: %s%% (%s instâncias)',
      v_sum, v_count
    );
  END IF;

  IF p_on_limit_action NOT IN ('wait', 'redistribute') THEN
    RAISE EXCEPTION 'on_limit_action inválido: %', p_on_limit_action;
  END IF;

  -- 3. Validar ownership de cada instance_id antes de qualquer mutação (IDOR guard)
  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    v_inst_id := (v_entry->>'instance_id')::uuid;
    IF NOT EXISTS (
      SELECT 1 FROM public.whatsapp_instances
      WHERE id = v_inst_id AND org_id = v_org_id
    ) THEN
      RAISE EXCEPTION 'Instância % não encontrada ou não pertence à sua organização', v_inst_id;
    END IF;
  END LOOP;

  -- 4. Deletar configurações antigas
  DELETE FROM public.campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  -- 5. Inserir novas configurações
  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    INSERT INTO public.campaign_instance_configs(
      campaign_id, step_id, instance_id, split_pct, sort_order, on_limit_action, status
    ) VALUES (
      p_campaign_id,
      p_step_id,
      (v_entry->>'instance_id')::uuid,
      (v_entry->>'split_pct')::int,
      (v_entry->>'sort_order')::int,
      p_on_limit_action,
      'active'
    );
  END LOOP;

  -- 6. Resetar whatsapp_instance_id dos leads pendentes E dos que já
  -- falharam (força redistribuição -- achado 2026-09-04: recipients em
  -- 'falhou' apontando pra um chip removido daqui ficavam órfãos pra
  -- sempre, já que "Reenviar falhas" não zera whatsapp_instance_id).
  UPDATE public.campaign_recipients
  SET whatsapp_instance_id = NULL
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status IN ('pendente', 'falhou');

  -- 7. Redistribuir leads pendentes com a nova distribuição
  PERFORM public.assign_recipients_to_instances(p_campaign_id, p_step_id);
END;
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- B) resume_campaign -- corpo completo colado da versão viva (324_log_
--    manual_pause_resume_events.sql), adiciona reset de
--    campaign_instance_configs presos em paused_limit/paused_error.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  SELECT status, org_id INTO v_status, v_org_id
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  -- Achado 2026-09-04 (auditoria multi-chip): retomada manual nunca
  -- reativava chips presos em paused_limit/paused_error -- ficavam
  -- parados até ~24h depois (só os crons diários/de rate-limit resetam
  -- isso), mesmo com a campanha inteira já mostrando 'enviando' de novo.
  UPDATE public.campaign_instance_configs
  SET status = 'active', next_batch_at = NULL
  WHERE campaign_id = p_id AND status IN ('paused_limit', 'paused_error');

  UPDATE public.campaigns
  SET status              = 'enviando',
      pause_reason        = NULL,
      next_batch_at       = NULL,
      next_batch_step_id  = NULL,
      consecutive_failures = 0
  WHERE id = p_id;

  INSERT INTO public.campaign_events (campaign_id, org_id, event_type, severity, message)
  VALUES (p_id, v_org_id, 'campaign_resumed', 'info', 'Retomada manualmente pelo usuário');

  RETURN 'ok';
END;
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- C) restart_campaign -- corpo completo colado da versão viva pós-
--    migration 474, adiciona: (i) zera whatsapp_instance_id no reset de
--    recipients (reiniciar = começar do zero, força redistribuição fresca
--    entre os chips atualmente configurados) e (ii) reativa
--    campaign_instance_configs presos, mesmo motivo do resume_campaign
--    acima.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.restart_campaign(p_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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

  -- Achado 2026-09-04 (auditoria multi-chip): zera whatsapp_instance_id
  -- também -- sem isso, um recipient que ficou apontando pra um chip já
  -- removido da distribuição continuava órfão mesmo depois de reiniciar.
  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL,
      whatsapp_instance_id = NULL
  WHERE campaign_id = p_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Reset de campaign_steps (achado 2026-09-04: perdido desde a migration
  -- 279 -- sem isso, uma sequência reiniciada trava pra sempre em
  -- 'enviando' porque nenhum step volta a 'pending').
  UPDATE public.campaign_steps
  SET status       = 'pending',
      started_at   = NULL,
      completed_at = NULL,
      total_sent   = 0,
      total_failed = 0
  WHERE campaign_id = p_id;

  -- Reativa chips presos, mesmo motivo do resume_campaign.
  UPDATE public.campaign_instance_configs
  SET status = 'active', next_batch_at = NULL
  WHERE campaign_id = p_id AND status IN ('paused_limit', 'paused_error');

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
      open_count = 0,
      click_count = 0,
      ab_winner_variant = NULL,
      ab_winner_selected_at = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN v_reset_count;
END;
$function$;
