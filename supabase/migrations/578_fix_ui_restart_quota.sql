-- ════════════════════════════════════════════════════════════════════════════
-- 578: "Reiniciar campanha" pela TELA volta a cobrar a cota de campanhas WhatsApp
-- ════════════════════════════════════════════════════════════════════════════
-- CAUSA RAIZ (achada pela revisão adversarial da API pública, 2026-10-02, confirmada
-- lendo as definições VIVAS): restart_campaign (UI) já faz
-- `whatsapp_quota_counted_at = NULL` -- mas o trigger protect_whatsapp_quota_fields
-- DESFAZ essa escrita pra qualquer sessão que não seja service_role (a tela é
-- `authenticated`), então o contador nunca era zerado. Consequência encadeada:
--   1. campanha concluída (cobrou 1 vaga e ENVIOU as mensagens);
--   2. "Reiniciar" na tela: destinatários voltam a 'pendente', mas counted_at fica;
--   3. o próximo disparo cai em `already_counted` (não cobra) e, se a conexão não
--      está pronta, send-whatsapp chama release_whatsapp_campaign_quota -- que
--      estorna uma vaga porque "sent_count=0 e tudo pendente" (o estado pós-reinício).
-- Resultado: a vaga da 1ª execução (que enviou de verdade) era DEVOLVIDA -- campanha
-- WhatsApp de graça, repetível. A API já cobra de novo no reinício (migration 573,
-- service_role); esta migration alinha a tela com a mesma regra: reiniciar zera a
-- marca e o PRÓXIMO disparo consome uma nova vaga.
--
-- FIX: restart_campaign sinaliza por GUC local (`app.trusted_quota_reset`) -- mesmo
-- padrão de prevent_profile_sensitive_update -- e o trigger passa a aceitar SÓ o ato
-- de ZERAR whatsapp_quota_counted_at (nunca gravar um valor, nunca mexer na origem).
-- Mesmo que alguém forjasse o GUC, só conseguiria zerar o contador, ou seja, pagar
-- mais -- jamais fabricar uma campanha "já contada".
--
-- Corpos colados INTEIROS das definições VIVAS (CLAUDE.md: CREATE OR REPLACE perde
-- lógica); só os acréscimos marcados abaixo são novos.

CREATE OR REPLACE FUNCTION public.protect_whatsapp_quota_fields()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF (NEW.whatsapp_quota_counted_at IS DISTINCT FROM OLD.whatsapp_quota_counted_at
      OR NEW.whatsapp_quota_source IS DISTINCT FROM OLD.whatsapp_quota_source)
     AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
    -- NOVO: restart_campaign (SECURITY DEFINER, chamada pela tela) sinaliza que
    -- quer ZERAR a marca de "já contada" pra que o próximo disparo cobre de novo.
    -- Só o zeramento é honrado: valor não nulo ou mudança de origem continuam
    -- revertidos abaixo.
    IF current_setting('app.trusted_quota_reset', true) = 'true'
       AND NEW.whatsapp_quota_counted_at IS NULL
       AND NEW.whatsapp_quota_source IS NOT DISTINCT FROM OLD.whatsapp_quota_source THEN
      RETURN NEW;
    END IF;
    NEW.whatsapp_quota_counted_at := OLD.whatsapp_quota_counted_at;
    NEW.whatsapp_quota_source := OLD.whatsapp_quota_source;
  END IF;
  RETURN NEW;
END;
$function$;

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

  -- NOVO: autoriza o trigger protect_whatsapp_quota_fields a honrar o zeramento
  -- de whatsapp_quota_counted_at nesta transação (e só neste UPDATE).
  PERFORM set_config('app.trusted_quota_reset', 'true', true);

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

  PERFORM set_config('app.trusted_quota_reset', '', true);

  RETURN v_reset_count;
END;
$function$;

NOTIFY pgrst, 'reload schema';
