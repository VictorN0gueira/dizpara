-- 597: endurece o resumo da org antes da exclusao (achados da revisao independente da Fase C, 2026-10-05).
--
-- 1) SEPARA o resumo do aviso. Na 595 o INSERT do resumo e o INSERT em platform_error_log estavam no MESMO bloco
--    BEGIN ... EXCEPTION: se o segundo falhasse, a subtransacao desfazia o resumo tambem (a evidencia se perdia por
--    uma falha no AVISO). Agora cada um tem o seu bloco.
-- 2) A falha do resumo deixa RASTRO: antes so havia um RAISE WARNING (que numa RPC vai para o log do Postgres e nao
--    persiste), e o plano prometia uma linha no painel. Agora uma linha `error` em platform_error_log, protegida
--    por um bloco proprio (a exclusao a pedido do titular continua sem poder ser barrada).
-- 3) MINIMIZA o que o aviso guarda. platform_error_log nao tem prazo de retencao; o aviso tinha o NOME da org, o
--    motivo e o dono, e ficaria para sempre — mais do que o resumo (que expira em 5 anos). Agora so org_id e o id
--    do resumo; o resto esta em org_deletion_snapshots (com retain_until e purga).
--
-- A funcao aqui e a VIVA da 595 (so a minha) + as mudancas acima; CREATE OR REPLACE preserva dono e grants, e o REVOKE
-- abaixo reafirma o fechamento (nomeando as 3 roles).

CREATE OR REPLACE FUNCTION public._snapshot_org_before_deletion(p_org_id uuid, p_deleted_by uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_org         record;
  v_email       text;
  v_snapshot_id uuid;
BEGIN
  SELECT id, name, plan, suspended_at, suspended_by, suspended_reason
    INTO v_org
    FROM public.organizations
   WHERE id = p_org_id;

  -- So suspensao MANUAL (de abuso). Falta de pagamento suspende com suspended_by NULL e nao retem nada.
  IF NOT FOUND OR v_org.suspended_at IS NULL OR v_org.suspended_by IS NULL THEN
    RETURN;
  END IF;

  -- (1) O resumo. Falhar aqui NAO barra a exclusao, mas deixa rastro (bloco de erro abaixo).
  BEGIN
    -- Quem exclui a org e o owner unico (e a unica pessoa que dispara este ramo).
    SELECT email INTO v_email FROM auth.users WHERE id = p_deleted_by;

    INSERT INTO public.org_deletion_snapshots (
      org_id, org_name, plan, owner_user_id, owner_email,
      suspended_at, suspended_by, suspended_reason, counts
    ) VALUES (
      p_org_id, v_org.name, v_org.plan, p_deleted_by, v_email,
      v_org.suspended_at, v_org.suspended_by, v_org.suspended_reason,
      jsonb_build_object(
        'leads',               (SELECT count(*) FROM public.leads WHERE org_id = p_org_id),
        'campaigns',           (SELECT count(*) FROM public.campaigns WHERE org_id = p_org_id),
        'members',             (SELECT count(*) FROM public.profiles WHERE org_id = p_org_id),
        'whatsapp_instances',  (SELECT count(*) FROM public.whatsapp_instances WHERE org_id = p_org_id),
        'activity_log_events', (SELECT count(*) FROM public.org_activity_log WHERE org_id = p_org_id)
      )
    )
    RETURNING id INTO v_snapshot_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[_snapshot_org_before_deletion] resumo falhou para org=%: %', p_org_id, SQLERRM;
    -- Rastro persistente da falha (protegido: nada aqui pode barrar a exclusao).
    BEGIN
      INSERT INTO public.platform_error_log (function_name, error_message, error_context, severity)
      VALUES (
        'delete_operator_account',
        format('FALHOU gravar o resumo de uma org suspensa manualmente por abuso que foi excluida (org %s): %s', p_org_id, SQLERRM),
        jsonb_build_object('org_id', p_org_id),
        'error'
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN;
  END;

  -- (2) O aviso no painel (/admin/sistema). Bloco proprio: se falhar, o resumo acima JA esta gravado. Guarda so
  -- ids (platform_error_log nao expira); nome, motivo e e-mail ficam no resumo, que tem retencao e purga.
  BEGIN
    INSERT INTO public.platform_error_log (function_name, error_message, error_context, severity)
    VALUES (
      'delete_operator_account',
      format('Org suspensa manualmente por abuso foi EXCLUIDA pelo proprio dono (org %s). Resumo em org_deletion_snapshots (id %s).', p_org_id, v_snapshot_id),
      jsonb_build_object('org_id', p_org_id, 'snapshot_id', v_snapshot_id),
      'warning'
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[_snapshot_org_before_deletion] aviso no painel falhou para org=%: %', p_org_id, SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public._snapshot_org_before_deletion(uuid, uuid) FROM PUBLIC, anon, authenticated;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('public', 'public._snapshot_org_before_deletion(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'resumo 597: _snapshot_org_before_deletion ainda executavel por anon/authenticated/public';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_snapshot_org_before_deletion'
       AND p.prosrc LIKE '%snapshot_id%' AND p.prosecdef
  ) THEN
    RAISE EXCEPTION 'resumo 597: funcao nao ficou na versao endurecida';
  END IF;
END
$verify$;
