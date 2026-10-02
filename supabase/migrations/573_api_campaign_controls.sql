-- Migration 573 (APLICADA em produção em 2026-10-02): controles de campanha da API pública.
--
-- POR QUE EXISTE: pause_campaign / resume_campaign / restart_campaign (UI) usam
-- my_org_role() / my_org_id() -> auth.uid(), que é NULL quando o gateway
-- `api-v1` chama com a service_role (confirmado ao vivo: respondem "Campanha não
-- encontrada" / "Sem organização ativa"). O gateway já conhece org e ator (dono
-- do token), então estas versões `api_campaign_*` recebem os dois EXPLÍCITOS --
-- mesmo desenho do núcleo `api_webhook_*` da 569. Só service_role executa.
--
-- FIDELIDADE: corpo copiado da definição VIVA (pg_get_functiondef em 2026-10-02,
-- não da última migration que as menciona -- CLAUDE.md: reescritas de
-- CREATE OR REPLACE perdem lógica). Diferenças deliberadas, TODAS listadas aqui:
--   1. gate de papel: my_org_role() -> _api_campaign_require_admin(org, ator).
--      Aplicado também em resume/restart: as RPCs vivas NÃO têm gate de papel
--      (só a pause tem), mas a UI esconde Retomar/Reiniciar de quem não é
--      owner/admin (CampaignDetail.tsx, `isAdmin`) e a RLS `campaigns_update_admin`
--      só deixa owner/admin escrever em campaigns. O escopo `campaigns:send` do
--      token é concedido também a `member` (api_profile_can_scope usa
--      can_manage_campaigns, que o member tem por padrão) -- sem este gate a API
--      seria mais permissiva que a UI.
--   2. FOR UPDATE em resume/restart (a viva só trava na pause): serializa dois
--      "retomar"/"reiniciar" concorrentes (retry de rede, 2 integrações).
--   3. campaign_events ganha metadata {via:'api', actor_id} (a UI não passa
--      metadata): a trilha de quem fez, já que estas funções não passam pelo
--      log_org_event (o gateway audita em org_activity_log via ctx.audit).
--   4. restart_campaign viva levanta com `errcode = 'no_data_found'` /
--      'check_violation'; aqui as exceções usam o SQLSTATE padrão (P0001) porque
--      é o único que o mapRpcError do gateway traduz com a mensagem (404 pra
--      "não encontrada", 400 pro resto) -- os outros viram 500 genérico. A rota
--      já checa o estado antes (409), a RPC é a segunda barreira contra corrida.
--   5. restart_campaign viva falha com "Sem organização ativa" se my_org_id() é
--      NULL; aqui a org vem explícita (p_org_id), então esse ramo não existe.
--
-- COTA (restart): a viva zera `whatsapp_quota_counted_at` -- intenção documentada
-- nas migrations 279/386/474 ("reiniciar COBRA A COTA DE NOVO"). ATENÇÃO (lido
-- nas definições VIVAS; não testado empiricamente, pois não se escreve em
-- produção): pela UI isso é um no-op silencioso, porque o trigger
-- protect_whatsapp_quota_fields (474) reverte a mudança quando
-- auth.role() <> 'service_role', e dentro de uma RPC SECURITY DEFINER o
-- auth.role() continua sendo o do chamador ('authenticated'). Aqui o chamador É
-- service_role, então o reset VALE: pela API, reiniciar + disparar de novo
-- debita uma vaga de campanha WhatsApp nova (seguindo a intenção), enquanto pela
-- UI não debita. Se o dono preferir a paridade com o comportamento EFETIVO da UI,
-- basta remover a linha `whatsapp_quota_counted_at = NULL` de api_campaign_restart.
--
-- SEGURANÇA: toda função nasce com EXECUTE aberto (ALTER DEFAULT PRIVILEGES do
-- schema public) -- cada uma tem REVOKE nomeando PUBLIC, anon, authenticated, e o
-- dry-run deve confirmar com has_function_privilege nas 4 roles (CLAUDE.md).
-- São funções NOVAS (nomes novos, sem sobrecarga de nenhuma existente).
--
-- Também traz `api_campaign_recipient_stats`: contagem de destinatários por
-- status em UMA consulta (GET /campaigns/:id) -- PostgREST sem agregação
-- habilitada exigiria 8+ requisições para o mesmo número.

-- ─────────────────────────────────────────────────────────────────────────────
-- Gate de papel: o ator precisa ser owner/admin DESTA org.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._api_campaign_require_admin(
  p_org_id uuid, p_actor_id uuid, p_verb text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  SELECT pr.role INTO v_role
    FROM public.profiles pr
   WHERE pr.id = p_actor_id AND pr.org_id = p_org_id;

  IF v_role IS NULL OR v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem % campanhas', p_verb
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._api_campaign_require_admin(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._api_campaign_require_admin(uuid, uuid, text) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Pausar (cópia de pause_campaign(uuid), gate trocado).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_campaign_pause(
  p_org_id uuid, p_actor_id uuid, p_campaign_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  PERFORM public._api_campaign_require_admin(p_org_id, p_actor_id, 'pausar');

  SELECT status, org_id
    INTO v_status, v_org_id
    FROM public.campaigns
   WHERE id = p_campaign_id
     AND org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status NOT IN ('enviando', 'agendada') THEN
    RAISE EXCEPTION 'Só é possível pausar campanhas em envio ou agendadas (atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
     SET status       = 'pausada',
         pause_reason = 'user',
         updated_at   = now()
   WHERE id = p_campaign_id;

  INSERT INTO public.campaign_events (campaign_id, org_id, event_type, severity, message, metadata)
  VALUES (p_campaign_id, v_org_id, 'campaign_paused_by_user', 'info', 'Pausada manualmente pelo usuário',
          jsonb_build_object('via', 'api', 'actor_id', p_actor_id));

  RETURN 'pausada';
END;
$$;

REVOKE ALL ON FUNCTION public.api_campaign_pause(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_campaign_pause(uuid, uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Retomar (cópia de resume_campaign(uuid), incluindo o reset de steps 'running'
-- e a reativação de chips paused_limit/paused_error -- achado 2026-09-04).
-- A rota, como a UI, chama a Edge Function de envio DEPOIS desta função.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_campaign_resume(
  p_org_id uuid, p_actor_id uuid, p_campaign_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  PERFORM public._api_campaign_require_admin(p_org_id, p_actor_id, 'retomar');

  SELECT status, org_id INTO v_status, v_org_id
    FROM public.campaigns
   WHERE id = p_campaign_id AND org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaign_steps
     SET status = 'pending', started_at = NULL
   WHERE campaign_id = p_campaign_id AND status = 'running';

  UPDATE public.campaign_instance_configs
     SET status = 'active', next_batch_at = NULL
   WHERE campaign_id = p_campaign_id AND status IN ('paused_limit', 'paused_error');

  UPDATE public.campaigns
     SET status               = 'enviando',
         pause_reason         = NULL,
         next_batch_at        = NULL,
         next_batch_step_id   = NULL,
         consecutive_failures = 0
   WHERE id = p_campaign_id;

  INSERT INTO public.campaign_events (campaign_id, org_id, event_type, severity, message, metadata)
  VALUES (p_campaign_id, v_org_id, 'campaign_resumed', 'info', 'Retomada manualmente pelo usuário',
          jsonb_build_object('via', 'api', 'actor_id', p_actor_id));

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.api_campaign_resume(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_campaign_resume(uuid, uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Reiniciar (cópia de restart_campaign(uuid)): TODOS os destinatários voltam a
-- 'pendente' (inclusive os já enviados), contadores zerados, campanha vira
-- 'rascunho'. Irreversível. Ver o bloco COTA no topo sobre whatsapp_quota_counted_at.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_campaign_restart(
  p_org_id uuid, p_actor_id uuid, p_campaign_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status      text;
  v_reset_count int;
BEGIN
  PERFORM public._api_campaign_require_admin(p_org_id, p_actor_id, 'reiniciar');

  SELECT status INTO v_status
    FROM public.campaigns
   WHERE id = p_campaign_id AND org_id = p_org_id
  FOR UPDATE;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status = 'enviando' THEN
    RAISE EXCEPTION 'Pause a campanha antes de reiniciar';
  END IF;

  -- Zera whatsapp_instance_id também: um destinatário apontando pra um chip já
  -- removido da distribuição ficaria órfão (achado 2026-09-04, auditoria multi-chip).
  UPDATE public.campaign_recipients
     SET status = 'pendente',
         sent_at = NULL,
         error_msg = NULL,
         whatsapp_instance_id = NULL
   WHERE campaign_id = p_campaign_id;
  GET DIAGNOSTICS v_reset_count = ROW_COUNT;

  -- Sem este reset, uma sequência reiniciada trava pra sempre em 'enviando'
  -- (nenhum step volta a 'pending') -- achado 2026-09-04, migrations 129/474.
  UPDATE public.campaign_steps
     SET status       = 'pending',
         started_at   = NULL,
         completed_at = NULL,
         total_sent   = 0,
         total_failed = 0
   WHERE campaign_id = p_campaign_id;

  UPDATE public.campaign_instance_configs
     SET status = 'active', next_batch_at = NULL
   WHERE campaign_id = p_campaign_id AND status IN ('paused_limit', 'paused_error');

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
   WHERE id = p_campaign_id AND org_id = p_org_id;

  -- A viva NÃO grava campaign_events no restart, e um event_type novo cairia no
  -- rótulo genérico "Evento" da timeline (campaignEventMeta.tsx não conhece) --
  -- a trilha deste restart fica em org_activity_log ('api_campaign_restarted',
  -- gravada pelo gateway com o dono do token).
  RETURN v_reset_count;
END;
$$;

REVOKE ALL ON FUNCTION public.api_campaign_restart(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_campaign_restart(uuid, uuid, uuid) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Estatísticas de destinatários (GET /campaigns/:id). Uma varredura só, usando
-- o índice (campaign_id, status). `sent` = enviado + abriu + clicou, o MESMO
-- critério do trigger campaigns_update_counts (campaigns.sent_count). Cada linha
-- é uma ENTREGA (lead x passo), então numa sequência o mesmo lead conta uma vez
-- por passo.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_campaign_recipient_stats(
  p_org_id uuid, p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.campaigns WHERE id = p_campaign_id AND org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  SELECT jsonb_build_object(
    'pending',    count(*) FILTER (WHERE status = 'pendente'),
    'processing', count(*) FILTER (WHERE status = 'processando'),
    'sent',       count(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')),
    'failed',     count(*) FILTER (WHERE status = 'falhou'),
    'skipped',    count(*) FILTER (WHERE status = 'pulado'),
    'opened',     count(*) FILTER (WHERE status IN ('abriu', 'clicou')),
    'clicked',    count(*) FILTER (WHERE status = 'clicou'),
    'delivered',  count(*) FILTER (WHERE delivered_at IS NOT NULL),
    'read',       count(*) FILTER (WHERE read_at IS NOT NULL),
    'replied',    count(*) FILTER (WHERE replied_at IS NOT NULL)
  ) INTO v_result
  FROM public.campaign_recipients
  WHERE campaign_id = p_campaign_id AND org_id = p_org_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.api_campaign_recipient_stats(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_campaign_recipient_stats(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
