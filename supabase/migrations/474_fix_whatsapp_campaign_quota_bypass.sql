-- Migration 474 — Fecha os achados CRÍTICOS da auditoria de campanhas
-- WhatsApp de 2026-09-04 (fila/pausa-retomada/cota), feita a pedido do
-- usuário com 3 agentes independentes (mapeamento de arquitetura +
-- ECC database-reviewer + ECC security-reviewer). Confirmados ao vivo via
-- has_function_privilege() e leitura das policies/funções realmente em
-- produção — não só do texto das migrations anteriores.
--
-- Contexto: a cota mensal de campanhas WhatsApp (organizations.
-- whatsapp_campaigns_used, migration 279) é debitada 1x por campanha, no
-- INÍCIO do disparo real (correto por desenho — ver migration 279/375).
-- Mas essa cobrança podia ser contornada por 3 caminhos independentes,
-- todos usando só uma conta comum, sem exploit sofisticado nenhum:
--
--   A) As RPCs que debitam/estornam a cota (try_count_whatsapp_campaign_
--      dispatch, release_whatsapp_campaign_quota, release_campaign_quota)
--      tinham `revoke all ... from public;` sem nomear anon/authenticated
--      -- exatamente o mesmo no-op silencioso da migration 470 de hoje
--      cedo (ALTER DEFAULT PRIVILEGES concede EXECUTE direto pra
--      anon/authenticated nesse projeto, não via o pseudo-role PUBLIC).
--      Confirmado ao vivo: has_function_privilege('anon', ...) = true.
--
--   B) campaigns.whatsapp_quota_counted_at (o marcador "já cobrei essa
--      campanha") é uma coluna comum, sem proteção nenhuma contra escrita
--      direta via PostgREST -- RLS de UPDATE em campaigns permite owner/
--      admin escrever QUALQUER coluna. Um PATCH direto marcando esse
--      campo como não-nulo faz a RPC de cobrança pular o débito, e a
--      campanha ainda assim dispara mensagens reais.
--
--   C) A policy de INSERT em campaign_steps (migration 145) só checava
--      org_id = my_org_id() -- qualquer MEMBRO comum (nem precisa ser
--      admin) podia inserir um step de WhatsApp numa campanha de E-MAIL
--      (ilimitado). Como a campanha-raiz nunca vira 'sequence', a RPC de
--      cota cai no ramo "not_whatsapp" e nunca cobra -- e de quebra
--      contorna a exigência de plano Pro/Business pra sequências, porque
--      get_ready_sequence_steps() (que processa o step via o cron
--      advance-sequence-steps) tinha perdido o filtro de plano que a
--      migration 126 adicionou -- removido silenciosamente na reescrita
--      da migration 135, nunca restaurado nas reescritas seguintes (164,
--      241). É o mesmo padrão de "lógica perdida em CREATE OR REPLACE"
--      que o CLAUDE.md deste repo já documenta pra plan_resource_limit()
--      (migrations 230/417).
--
-- Além disso, um achado de dano ao CLIENTE (não de fraude): restart_
-- campaign nunca resetava campaign_steps de volta pra 'pending' (esse
-- reset existia na migration 129 mas foi perdido quando 279 reescreveu a
-- função pra adicionar o reset de cota, e nunca foi restaurado na
-- reescrita mais recente, 386). Resultado: reiniciar uma campanha em
-- sequência cobra a cota de novo e trava a campanha em 'enviando' PRA
-- SEMPRE, sem nenhuma mensagem sair e sem nenhum erro visível -- o
-- cliente paga e não recebe nada.
--
-- E um achado MÉDIO: fire_campaign_schedule_now ("Disparar agora" numa
-- recorrência) pula a checagem de assinatura/cota que o cron create-
-- campaign-occurrences faz antes de materializar uma ocorrência --
-- materializa campanha+destinatários reais mesmo com cota esgotada, que
-- depois falha com uma mensagem enganosa ("verifique a conexão").

-- ═══════════════════════════════════════════════════════════════════════
-- A) Endurece os GRANTs das 3 RPCs de cota -- nomeando anon/authenticated
--    explicitamente (REVOKE FROM PUBLIC sozinho é no-op neste projeto).
--    Confirmado que o ÚNICO caller real de cada uma é send-whatsapp/
--    index.ts, sempre com o client SERVICE_ROLE_KEY (nunca a sessão do
--    usuário) -- revogar authenticated/anon não quebra nenhum fluxo
--    legítimo (diferente da regressão de check_subscription_active de
--    hoje cedo, causada por não ter feito essa checagem antes).
-- ═══════════════════════════════════════════════════════════════════════
REVOKE ALL ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_count_whatsapp_campaign_dispatch(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.release_whatsapp_campaign_quota(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_campaign_quota(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.release_campaign_quota(uuid, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_campaign_quota(uuid, date, integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════
-- B) Protege whatsapp_quota_counted_at/whatsapp_quota_source contra
--    escrita direta via PostgREST. auth.role() reflete o papel do JWT da
--    requisição inteira (não muda com SECURITY DEFINER) -- chamadas
--    internas das RPCs de cota (sempre via client service_role em
--    send-whatsapp) continuam funcionando normalmente; um PATCH direto
--    do usuário (authenticated) tem esses 2 campos silenciosamente
--    revertidos pro valor anterior, sem quebrar o resto do UPDATE.
--    COALESCE(auth.role(), 'service_role') trata contexto sem PostgREST
--    (migrations via SSH, dry-run, crons via pg_cron) como confiável.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.protect_whatsapp_quota_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.whatsapp_quota_counted_at IS DISTINCT FROM OLD.whatsapp_quota_counted_at
      OR NEW.whatsapp_quota_source IS DISTINCT FROM OLD.whatsapp_quota_source)
     AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
    NEW.whatsapp_quota_counted_at := OLD.whatsapp_quota_counted_at;
    NEW.whatsapp_quota_source := OLD.whatsapp_quota_source;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_whatsapp_quota_fields ON public.campaigns;
CREATE TRIGGER trg_protect_whatsapp_quota_fields
  BEFORE UPDATE ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_whatsapp_quota_fields();

-- ═══════════════════════════════════════════════════════════════════════
-- C) campaign_steps: INSERT só por owner/admin (alinha com as policies
--    de UPDATE/DELETE já existentes -- a de INSERT era a única aberta
--    pra qualquer membro) E só quando a campanha-alvo já é do tipo
--    'sequence' -- fecha o vetor "injeta step de WhatsApp numa campanha
--    de e-mail" pela raiz, já que uma campanha só vira 'sequence' na
--    criação (campaign_type não é editável depois, ver enforce_
--    sequence_plan/campaigns_update_admin).
-- ═══════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS campaign_steps_insert_org ON public.campaign_steps;
CREATE POLICY campaign_steps_insert_org ON public.campaign_steps
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = ANY (ARRAY['owner'::text, 'admin'::text])
    AND EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_steps.campaign_id
        AND c.org_id = campaign_steps.org_id
        AND c.campaign_type = 'sequence'
    )
  );

-- ═══════════════════════════════════════════════════════════════════════
-- D) Restaura o filtro de plano Pro/Business em get_ready_sequence_steps()
--    -- existia desde a migration 126 (achado de segurança já documentado
--    lá: "bypass via INSERT direto em steps"), foi perdido na reescrita da
--    135 e nunca voltou nas reescritas seguintes (164, 241). Defesa em
--    profundidade pro achado C acima (mesmo que outro caminho consiga
--    criar um step de WhatsApp numa sequência de org sem o plano certo,
--    o cron que processa os steps não vai mais pegar).
--    Corpo completo colado da versão viva atual (241_fix_get_ready_
--    sequence_steps_skipped.sql) -- só adiciona o EXISTS de plano nos 2
--    ramos do UNION ALL, sem tocar em mais nada.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.get_ready_sequence_steps()
RETURNS TABLE(id uuid, campaign_id uuid, org_id uuid, step_order integer, channel text, delay_condition text)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  -- Step 1: no predecessor required
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order = 1
    AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida'))
    AND EXISTS (SELECT 1 FROM organizations o WHERE o.id = cs.org_id AND o.plan IN ('pro', 'business'))

  UNION ALL

  -- Steps 2+: require previous step completed OR skipped, and delay elapsed
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (prev_cs.campaign_id = cs.campaign_id AND prev_cs.step_order = cs.step_order - 1)
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order > 1
    AND prev_cs.status IN ('completed', 'skipped')
    AND prev_cs.completed_at IS NOT NULL
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida'))
    AND EXISTS (SELECT 1 FROM organizations o WHERE o.id = cs.org_id AND o.plan IN ('pro', 'business'));
$function$;

REVOKE ALL ON FUNCTION public.get_ready_sequence_steps() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ready_sequence_steps() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════
-- E) restart_campaign volta a resetar campaign_steps (reset existia desde
--    a migration 129, foi perdido quando 279 reescreveu a função e nunca
--    voltou em 386). Sem isso, reiniciar uma sequência cobra cota de novo
--    (whatsapp_quota_counted_at = NULL força nova cobrança) e trava pra
--    sempre em 'enviando', porque get_ready_sequence_steps() só pega
--    status='pending' e nenhum step nunca volta a esse status.
--    Corpo completo colado da versão viva atual (386_fix_restart_
--    campaign_reset_ab_and_open_counts.sql) + o bloco de reset de
--    campaign_steps (texto idêntico ao da migration 129).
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

  UPDATE public.campaign_recipients
  SET status = 'pendente',
      sent_at = NULL,
      error_msg = NULL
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

-- ═══════════════════════════════════════════════════════════════════════
-- F) fire_campaign_schedule_now ("Disparar agora"): adiciona a mesma
--    checagem de assinatura/cota que create-campaign-occurrences já faz
--    antes de chamar create_campaign_schedule_occurrence -- hoje esse
--    wrapper manual pulava direto pra materialização, criando campanha +
--    destinatários reais mesmo com assinatura inativa ou cota esgotada,
--    que falhavam depois com uma mensagem enganosa ("verifique a conexão"
--    em vez de "cota esgotada"/"assinatura inativa"). Mesma lógica de
--    hasWhatsappLeg() do create-campaign-occurrences/index.ts, em SQL.
--    Corpo completo colado da versão viva (454_fire_campaign_schedule_
--    now.sql) + as 2 checagens nomeadas.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fire_campaign_schedule_now(p_schedule_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org_id uuid;
  v_caller_org_id uuid := public.my_org_id();
  v_role text := public.my_org_role();
  v_channel text;
  v_campaign_type text;
  v_has_wa_step boolean;
  v_sub_status text;
  v_quota jsonb;
BEGIN
  IF v_caller_org_id IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING ERRCODE = 'check_violation';
  END IF;

  SELECT org_id, channel, campaign_type INTO v_org_id, v_channel, v_campaign_type
    FROM public.campaign_schedules WHERE id = p_schedule_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Recorrência não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_org_id <> v_caller_org_id THEN
    RAISE EXCEPTION 'Sem permissão para esta recorrência' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas owner/admin podem disparar recorrências manualmente' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 1. Assinatura (mesma checagem do cron create-campaign-occurrences)
  v_sub_status := public.check_subscription_active(v_org_id);
  IF v_sub_status <> 'ok' THEN
    RETURN jsonb_build_object('outcome', 'skipped_subscription', 'message', 'Assinatura da organização não está ativa.');
  END IF;

  -- 2. Cota de WhatsApp (peek, sem consumir) -- só quando o canal envolve WhatsApp
  IF v_channel = 'whatsapp' THEN
    v_has_wa_step := true;
  ELSIF v_campaign_type = 'sequence' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.campaign_schedules s
      WHERE s.id = p_schedule_id
        AND jsonb_path_exists(s.steps_template, '$[*] ? (@.channel == "whatsapp")')
    ) INTO v_has_wa_step;
  ELSE
    v_has_wa_step := false;
  END IF;

  IF v_has_wa_step THEN
    v_quota := public.peek_whatsapp_campaign_quota(v_org_id);
    IF NOT COALESCE((v_quota->>'ok')::boolean, false) OR COALESCE((v_quota->>'remaining')::int, 0) < 1 THEN
      RETURN jsonb_build_object(
        'outcome', 'skipped_quota',
        'message', format('Cota de WhatsApp esgotada (%s/%s).', v_quota->>'used', v_quota->>'limit')
      );
    END IF;
  END IF;

  RETURN public.create_campaign_schedule_occurrence(p_schedule_id, now());
END $$;

REVOKE ALL ON FUNCTION public.fire_campaign_schedule_now(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fire_campaign_schedule_now(uuid) TO authenticated;
